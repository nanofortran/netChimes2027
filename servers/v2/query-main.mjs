import fs from 'node:fs';
import {Store} from './store.mjs';
import {createQueryNetwork,queryLimits} from './query-network.mjs';

process.umask(0o077);
let store,net,reporting,closing=false;
function log(event,details={}){console.log(JSON.stringify({time:new Date().toISOString(),event,...details}));}
async function stop(code){
    if(closing)return;closing=true;clearInterval(reporting);
    try{await net?.close();}catch{}
    try{store?.close();}catch{}
    process.exit(code);
}
process.once('SIGINT',()=>void stop(0));process.once('SIGTERM',()=>void stop(0));
async function main(){
    const {NETCHIMES_DB,NETCHIMES_TLS_CERT,NETCHIMES_TLS_KEY}=process.env;
    const host=process.env.NETCHIMES_QUERY_HOST??'127.0.0.1';
    const port=Number(process.env.NETCHIMES_QUERY_PORT??'7779');
    const limits=queryLimits(process.env);
    if(!NETCHIMES_DB||NETCHIMES_DB===':memory:'||!NETCHIMES_TLS_CERT||!NETCHIMES_TLS_KEY||
        !Number.isInteger(port)||port<1||port>65535||port===Number(process.env.NETCHIMES_PORT??7778))
        throw new Error('Missing or conflicting query settings.');
    const key=fs.lstatSync(NETCHIMES_TLS_KEY);
    if(!key.isFile()||(key.mode&0o077)!==0||key.uid!==process.getuid())throw new Error('Unsafe TLS key.');
    const tls={cert:fs.readFileSync(NETCHIMES_TLS_CERT),key:fs.readFileSync(NETCHIMES_TLS_KEY)};
    const {WebSocketServer}=await import('ws');
    // This process never constructs a writable Store and never starts a writer.
    store=new Store(NETCHIMES_DB,{readOnly:true});
    net=createQueryNetwork(store,{WebSocketServer,tls,limits,log});
    net.server.on('error',()=>{log('query_server_error');void stop(1);});
    net.server.listen(port,host,()=>log('query_server_started',{host,port,limits}));
    reporting=setInterval(()=>log('query_network_status',net.snapshot()),60000);
}
main().catch(()=>{log('query_start_failed');void stop(1);});
