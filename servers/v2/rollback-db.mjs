import fs from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync,backup} from 'node:sqlite';
import {createBackup} from './backup.mjs';

function privateFile(file){
    if(!file.startsWith('/')||fs.realpathSync(file)!==file)throw Error('Expected an absolute regular database path without symlinks.');
    const st=fs.lstatSync(file);
    if(!st.isFile()||(st.mode&0o077)!==0)throw Error('Unsafe database file.');
    return st;
}
function sync(path){const fd=fs.openSync(path,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function check(file){
    privateFile(file);
    const db=new DatabaseSync(file,{readOnly:true,timeout:5000});
    try{
        const [row,...rest]=db.prepare('PRAGMA quick_check').all();
        if(row?.quick_check!=='ok'||rest.length)throw Error('Database integrity check failed.');
        const version=db.prepare('PRAGMA user_version').get().user_version;
        if(![0,1,2].includes(version)||!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sensors'").get())
            throw Error('Unexpected netChimes database schema.');
        return version;
    }finally{db.close();}
}

// The caller must stop both application services before taking the snapshot.
// Each upgrade gets a unique private directory, outside the daily rotation.
export async function snapshotDatabase(db,root){
    check(db);
    const generation=await createBackup({db,root});
    const file=join(generation,'netchimes.sqlite');
    check(file);
    return file;
}

// Restore into a new file in the same directory; preserve the full database
// being displaced before changing the live path. Never delete WAL sidecars.
export async function restoreDatabase(db,snapshot,recoveryRoot){
    const old=privateFile(db);
    if(snapshot===db)throw Error('Snapshot and live database must differ.');
    const version=check(snapshot);
    const owner=fs.lstatSync(dirname(db));
    if(!owner.isDirectory()||owner.uid!==old.uid||(owner.mode&0o077)!==0)
        throw Error('Unsafe database directory.');
    check(db);
    const recovery=await snapshotDatabase(db,recoveryRoot);
    const stage=fs.mkdtempSync(join(dirname(db),'.rollback-'));
    const target=join(stage,'netchimes.sqlite');
    try{
        const source=new DatabaseSync(snapshot,{readOnly:true,timeout:5000});
        try{await backup(source,target,{rate:100});}finally{source.close();}
        fs.chmodSync(target,0o600);
        const staged=new DatabaseSync(target);
        try{staged.exec('PRAGMA journal_mode=DELETE;');}finally{staged.close();}
        if(check(target)!==version)throw Error('Restored schema version mismatch.');
        if(process.getuid()===0)fs.chownSync(target,old.uid,old.gid);
        else if(fs.statSync(target).uid!==old.uid||fs.statSync(target).gid!==old.gid)
            throw Error('Cannot preserve database ownership.');
        sync(target);
        // SQLite itself must checkpoint and close its journal. If another
        // process is connected or sidecars remain, fail instead of unlinking.
        const live=new DatabaseSync(db,{timeout:5000});
        try{
            const checkpoint=live.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
            if(checkpoint.busy!==0)throw Error('Database is busy; stop all writers.');
            if(live.prepare('PRAGMA journal_mode=DELETE').get().journal_mode!=='delete')
                throw Error('Cannot close live WAL; stop all writers.');
        }finally{live.close();}
        if(['-wal','-shm','-journal'].some(suffix=>fs.existsSync(db+suffix)))
            throw Error('SQLite sidecar remains; refusing to replace database.');
        fs.renameSync(target,db);sync(dirname(db));
        return {version,recovery};
    }finally{fs.rmSync(stage,{recursive:true,force:true});}
}
async function main(){
    if(process.getuid()!==0)throw Error('Run the rollback helper as root with both services stopped.');
    const [action,db,arg,root,...extra]=process.argv.slice(2);
    if(extra.length)throw Error('Unexpected rollback arguments.');
    if(action==='snapshot'&&db&&arg&&!root)console.log(await snapshotDatabase(db,arg));
    else if(action==='restore'&&db&&arg&&root){
        const r=await restoreDatabase(db,arg,root);console.log(JSON.stringify(r));
    }else throw Error('Expected snapshot DB ROOT or restore DB SNAPSHOT RECOVERY_ROOT.');
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))
    main().catch(e=>{console.error('Database rollback: '+e.message);process.exitCode=1;});
