import fs from 'node:fs';
import {parseArgs} from 'node:util';
import {loadConfig,DEFAULT_PATH} from './config.mjs';
import {enrollGateway} from './enrollment.mjs';
try{
    const {values:v}=parseArgs({options:{file:{type:'string',default:DEFAULT_PATH},url:{type:'string'},'invitation-file':{type:'string'},name:{type:'string'},site:{type:'string'}}});
    const fd=fs.openSync(v['invitation-file'],fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    let invitation;
    try{const st=fs.fstatSync(fd);if(!st.isFile()||(st.mode&0o077)!==0||st.uid!==process.getuid()||st.size>256)throw Error();invitation=fs.readFileSync(fd,'utf8').trim();}finally{fs.closeSync(fd);}
    const r=await enrollGateway(loadConfig(v.file),{url:v.url,invitation,name:v.name,site:v.site});
    console.log(r.already_enrolled?'Gateway enrollment already confirmed.':'Gateway enrolled.');
}catch{console.error('Enrollment failed. Check invitation, configuration, endpoint and TLS trust.');process.exitCode=1;}
