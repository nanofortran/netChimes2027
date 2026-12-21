import fs from 'node:fs';
import {dirname} from 'node:path';
import {randomBytes,createHash,scrypt as scryptCb,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
const scrypt=promisify(scryptCb);
const params={N:32768,r:8,p:1,maxmem:64*1024*1024};
const hex64=/^[0-9a-f]{64}$/;
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const token=()=>randomBytes(32).toString('base64url');
const digest=v=>createHash('sha256').update(v,'utf8').digest('hex');
export const COOKIE='__Host-netchimes_admin';

// Passwords chosen locally must be at least 15 Unicode code points.
// The upper bound matches the existing login verifier; do not trim input.
export function validatePassword(password){
    if(typeof password!=='string'||[...password].length<15||password.length>256||
        /[\x00-\x1f\x7f-\x9f]/u.test(password))
        throw Error('Use a unique password of at least 15 characters (at most 256 UTF-16 code units); no control characters.');
}
function privateParent(file){
    const parent=dirname(file),st=fs.lstatSync(parent);
    if(!st.isDirectory()||(st.mode&0o077)!==0||st.uid!==process.getuid())
        throw Error('Authentication directory must be private and service-owned.');
    return parent;
}
async function passwordRecord(password){
    validatePassword(password);
    const salt=randomBytes(16).toString('hex');
    const hash=(await scrypt(password,salt,32,params)).toString('hex');
    return JSON.stringify({salt,hash},null,2)+'\n';
}
function publishRecord(file,parent,record,prior=null){
    const temp=file+'.tmp-'+randomBytes(16).toString('hex');
    const fd=fs.openSync(temp,'wx',0o600);
    try{
        try{fs.writeFileSync(fd,record);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        if(prior){
            // Refuse if another operation replaced the original while deriving
            // the new password. The private parent is owned by this account.
            const current=fs.lstatSync(file);
            if(!current.isFile()||current.dev!==prior.dev||current.ino!==prior.ino||
                current.uid!==process.getuid()||(current.mode&0o077)!==0)
                throw Error('Authentication file changed during reset.');
            fs.renameSync(temp,file);
        }else{
            // Exclusive initial creation: link fails if the target exists.
            fs.linkSync(temp,file);
        }
    }finally{fs.rmSync(temp,{force:true});}
    const dir=fs.openSync(parent,'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
}
export async function createAuth(file,password=token()){
    const parent=privateParent(file);
    const record=await passwordRecord(password);
    publishRecord(file,parent,record);
    return password;
}
export async function resetAuth(file,password){
    const parent=privateParent(file);
    // Reset is deliberately limited to an existing, valid, private hash file.
    const prior=fs.lstatSync(file);
    loadAuth(file);
    const record=await passwordRecord(password);
    publishRecord(file,parent,record,prior);
}
export function loadAuth(file){
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try{
        const st=fs.fstatSync(fd);
        if(!st.isFile()||(st.mode&0o077)!==0||st.uid!==process.getuid()||st.size>4096)throw Error('Unsafe auth file.');
        const v=JSON.parse(fs.readFileSync(fd,'utf8'));
        if(!v||typeof v.salt!=='string'||!/^[0-9a-f]{32}$/.test(v.salt)||typeof v.hash!=='string'||!hex64.test(v.hash))throw Error('Invalid auth file.');
        return v;
    }finally{fs.closeSync(fd);}
}
export async function verifyPassword(auth,password){
    if(typeof password!=='string'||password.length>256||password.length===0)return false;
    const actual=await scrypt(password,auth.salt,32,params);
    return timingSafeEqual(actual,Buffer.from(auth.hash,'hex'));
}
export function cookieHeader(value,maxAge=28800){
    return COOKIE+'='+value+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age='+maxAge;
}
export class Sessions {
    constructor({clock=()=>Date.now(),max=32,idle=1800000,lifetime=28800000}={}){
        this.clock=clock;this.max=max;this.idle=idle;this.lifetime=lifetime;this.sessions=new Map();
    }
    prune(){
        const now=this.clock();
        for(const [key,s] of this.sessions)if(now>=s.expiry||now-s.last>=this.idle)this.sessions.delete(key);
    }
    issue(){
        this.prune();
        if(this.sessions.size>=this.max)this.sessions.delete(this.sessions.keys().next().value);
        const value=token(),csrf=token(),now=this.clock();
        this.sessions.set(digest(value),{csrf,last:now,expiry:now+this.lifetime});
        return {value,csrf};
    }
    identify(header){
        if(typeof header!=='string'||header.length>8192)return null;
        const matches=header.split(';').map(v=>v.trim()).filter(v=>v.startsWith(COOKIE+'='));
        if(matches.length!==1)return null;
        const value=matches[0].slice(COOKIE.length+1);
        if(!tokenPattern.test(value))return null;
        this.prune();
        const id=digest(value),s=this.sessions.get(id);
        if(!s)return null;
        s.last=this.clock();return {id,csrf:s.csrf};
    }
    csrfValid(session,header){
        return typeof header==='string'&&tokenPattern.test(header)&&timingSafeEqual(Buffer.from(header),Buffer.from(session.csrf));
    }
    revoke(session){if(session)this.sessions.delete(session.id);}
}
