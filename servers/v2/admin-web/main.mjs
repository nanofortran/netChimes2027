import fs from 'node:fs';
import {AdminStore} from './admin-store.mjs';
import {loadAuth} from './auth.mjs';
import {createAdminHandler,createEnrollmentHandler,createHttps} from './http.mjs';
process.umask(0o077);
let store,servers=[];
const log=event=>console.log(JSON.stringify({time:new Date().toISOString(),event}));
function tls(certPath,keyPath){
    if(!certPath||!keyPath)throw Error();
    const st=fs.lstatSync(keyPath);
    if(!st.isFile()||(st.mode&0o077)!==0||st.uid!==process.getuid())throw Error();
    return {cert:fs.readFileSync(certPath),key:fs.readFileSync(keyPath)};
}
function port(v,def){const n=Number(v??def);if(!Number.isInteger(n)||n<1||n>65535)throw Error();return n;}
async function stop(code){
    for(const s of servers){s.closeAllConnections();s.close();}
    try{store?.close();}catch{}
    process.exit(code);
}
process.once('SIGINT',()=>void stop(0));process.once('SIGTERM',()=>void stop(0));
try{
    const env=process.env;
    const adminHost=env.NETCHIMES_ADMIN_HOST??'127.0.0.1';
    // A public admin bind is never permitted; use an SSH tunnel.
    if(!['127.0.0.1','::1'].includes(adminHost)){log('unsafe_admin_bind');throw Error();}
    if(!env.NETCHIMES_DB||env.NETCHIMES_DB===':memory:'||!env.NETCHIMES_ADMIN_AUTH||!env.NETCHIMES_ADMIN_ORIGIN)throw Error();
    const auth=loadAuth(env.NETCHIMES_ADMIN_AUTH);
    const adminTls=tls(env.NETCHIMES_ADMIN_TLS_CERT,env.NETCHIMES_ADMIN_TLS_KEY);
    store=new AdminStore(env.NETCHIMES_DB);
    const admin=createHttps(adminTls,createAdminHandler(store,{auth,origin:env.NETCHIMES_ADMIN_ORIGIN}));
    servers.push(admin);
    admin.on('error',()=>{log('admin_listener_failed');void stop(1);});
    admin.listen(port(env.NETCHIMES_ADMIN_PORT,8443),adminHost,()=>log('admin_listener_started'));
    if(env.NETCHIMES_ENROLL_PORT){
        const enrollTls=tls(env.NETCHIMES_ENROLL_TLS_CERT,env.NETCHIMES_ENROLL_TLS_KEY);
        const enrollment=createHttps(enrollTls,createEnrollmentHandler(store));
        servers.push(enrollment);
        enrollment.on('error',()=>{log('enrollment_listener_failed');void stop(1);});
        enrollment.listen(port(env.NETCHIMES_ENROLL_PORT,8444),env.NETCHIMES_ENROLL_HOST??'127.0.0.1',()=>log('enrollment_listener_started'));
    }
}catch{log('admin_start_failed');void stop(1);}
