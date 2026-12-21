import {parseArgs} from 'node:util';
import {createInterface} from 'node:readline';
import {spawnSync} from 'node:child_process';
import {createAuth,resetAuth,validatePassword} from './auth.mjs';

process.umask(0o077);
const usage='Usage: node setup.mjs --file PATH [--choose | --generate | --reset]\n'+
    'Default/--generate: create a random password; --choose: prompt for a new password;\n'+
    '--reset: replace an existing password hash using a hidden prompt. Run as the file owner.';

function stty(args){
    const r=spawnSync('stty',args,{stdio:['inherit','pipe','ignore'],encoding:'utf8'});
    if(r.status!==0)throw Error('Cannot configure a private interactive terminal.');
    return r.stdout.trim();
}
async function choosePassword(){
    if(!process.stdin.isTTY||!process.stderr.isTTY)
        throw Error('An interactive terminal is required; passwords are not accepted through pipes or arguments.');
    const original=stty(['-g']);
    if(!original)throw Error('Cannot read terminal settings.');
    let restored=false,rl;
    const restore=()=>{
        if(restored)return;
        restored=true;
        try{stty([original]);}
        catch{process.stderr.write('Could not restore terminal settings; run stty sane.\n');}
    };
    const signals={SIGINT:130,SIGTERM:143,SIGHUP:129,SIGTSTP:148};
    const handlers=new Map(Object.entries(signals).map(([sig,code])=>[sig,()=>{
        restore();process.stderr.write('\nCancelled.\n');process.exit(code);
    }]));
    for(const [sig,handler] of handlers)process.on(sig,handler);
    process.on('exit',restore);
    try{
        // Kernel line editing without echo; readline does not display input.
        stty(['-echo','-echonl','icanon','isig']);
        rl=createInterface({input:process.stdin,terminal:false,crlfDelay:Infinity});
        const lines=rl[Symbol.asyncIterator]();
        const ask=async prompt=>{
            process.stderr.write(prompt);
            const line=await lines.next();
            process.stderr.write('\n');
            if(line.done)throw Error('Password entry cancelled.');
            return line.value;
        };
        const password=await ask('Enter administrator password: ');
        validatePassword(password);
        const confirmation=await ask('Confirm administrator password: ');
        if(password!==confirmation)throw Error('Passwords do not match.');
        return password;
    }finally{
        rl?.close();
        restore();
        for(const [sig,handler] of handlers)process.off(sig,handler);
        process.off('exit',restore);
    }
}
try{
    const {values}=parseArgs({options:{
        file:{type:'string'},choose:{type:'boolean'},generate:{type:'boolean'},
        reset:{type:'boolean'},help:{type:'boolean'}
    }});
    if(values.help){console.log(usage);}
    else{
        if(!values.file||[values.choose,values.generate,values.reset].filter(Boolean).length>1)
            throw Error('Invalid setup options.');
        if(values.choose||values.reset){
            const password=await choosePassword();
            if(values.reset){
                await resetAuth(values.file,password);
                console.log('Administrator password reset. Restart the admin service to invalidate existing sessions.');
            }else{
                await createAuth(values.file,password);
                console.log('Administrator credentials saved.');
            }
        }else{
            const password=await createAuth(values.file);
            console.log('Save this generated administrator password securely; it is displayed only once:');
            console.log(password);
        }
    }
}catch{
    console.error('Setup failed. Check options, terminal, password length/confirmation, and private authentication file permissions. Initial setup never overwrites a file; --reset requires an existing valid hash.');
    process.exitCode=1;
}
