import fs from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync,backup} from 'node:sqlite';

const privateRoot=(dir)=>{
    try{fs.mkdirSync(dir,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
    const info=fs.lstatSync(dir);
    if(!info.isDirectory()||info.uid!==process.getuid()||(info.mode&0o777)!==0o700)
        throw Error('Backup directory must be private and owned by the backup user.');
};
const regular=file=>{
    if(typeof file!=='string'||!file.startsWith('/')||!fs.lstatSync(file).isFile())
        throw Error('Expected a regular absolute source file.');
};
const nameOK=name=>/^[a-zA-Z0-9._-]+$/.test(name)&&name!=='.'&&name!=='..';
function syncFile(path){const fd=fs.openSync(path,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
const generation=/^backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[A-Za-z0-9]{6}$/;

export async function createBackup({db,root,files={},keep=14}){
    if(!Number.isInteger(keep)||keep<1||keep>365)throw Error('Invalid retention.');
    privateRoot(root);regular(db);
    const stage=fs.mkdtempSync(join(root,'.pending-'));
    let published=false;
    try{
        const target=join(stage,'netchimes.sqlite');
        const source=new DatabaseSync(db,{readOnly:true,timeout:5000});
        try{await backup(source,target,{rate:100});}finally{source.close();}
        fs.chmodSync(target,0o600);
        const checked=new DatabaseSync(target);
        try{
            // Make the snapshot a standalone file, not dependent on WAL sidecars.
            checked.exec('PRAGMA journal_mode=DELETE');
            const rows=checked.prepare('PRAGMA quick_check').all();
            if(rows.length!==1||rows[0].quick_check!=='ok')throw Error('Backup integrity check failed.');
        }finally{checked.close();}
        syncFile(target);
        for(const [name,path] of Object.entries(files)){
            if(!nameOK(name)||name==='netchimes.sqlite')throw Error('Invalid backup name.');
            regular(path);
            const dest=join(stage,name);
            fs.copyFileSync(path,dest,fs.constants.COPYFILE_EXCL);
            fs.chmodSync(dest,0o600);syncFile(dest);
        }
        const stamp=new Date().toISOString().replace(/[:.]/g,'-');
        const destination=join(root,'backup-'+stamp+'-'+stage.slice(-6));
        syncFile(stage);
        fs.renameSync(stage,destination);published=true;
        // Flush the published directory entry before pruning older generations.
        syncFile(root);
        const prior=fs.readdirSync(root,{withFileTypes:true}).filter(e=>e.isDirectory()&&generation.test(e.name))
            .map(e=>e.name).sort().reverse();
        for(const name of prior.filter(name=>join(root,name)!==destination).slice(keep-1))
            fs.rmSync(join(root,name),{recursive:true});
        return destination;
    }finally{if(!published)fs.rmSync(stage,{recursive:true,force:true});}
}

async function main(){
    if(process.getuid()!==0)throw Error('Run the backup service as root.');
    const env=process.env;
    const files={
        'server.env':'/etc/netchimes-server-v2/server.env',
        'admin.env':'/etc/netchimes-server-v2/admin.env',
        'admin-auth.json':env.NETCHIMES_ADMIN_AUTH,
        'server-cert.pem':env.NETCHIMES_TLS_CERT,
        'server-key.pem':env.NETCHIMES_TLS_KEY,
        'admin-cert.pem':env.NETCHIMES_ADMIN_TLS_CERT,
        'admin-key.pem':env.NETCHIMES_ADMIN_TLS_KEY
    };
    if(env.NETCHIMES_ENROLL_PORT){
        files['enroll-cert.pem']=env.NETCHIMES_ENROLL_TLS_CERT;
        files['enroll-key.pem']=env.NETCHIMES_ENROLL_TLS_KEY;
    }
    await createBackup({db:env.NETCHIMES_DB,root:'/var/backups/netchimes-server-v2',files});
    console.log(JSON.stringify({event:'backup_completed',time:new Date().toISOString()}));
}
if(process.argv[1]&&fs.realpathSync(resolve(process.argv[1]))===fileURLToPath(import.meta.url))
    main().catch(e=>{console.error(JSON.stringify({event:'backup_failed',code:e.code??'backup_error'}));process.exitCode=1;});
