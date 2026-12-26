import fs from 'node:fs';
import { Store } from './store.mjs';
import { BackgroundWriter } from './persistence.mjs';
import { createNetwork, networkLimits } from './network.mjs';

process.umask(0o077);
let net, store, writer, reporting, closing=false;
function log(event,details={}){console.log(JSON.stringify({time:new Date().toISOString(),event,...details}));}
async function stop(code) {
    if(closing)return;
    closing=true;
    clearInterval(reporting);
    try{await net?.close();}catch{}
    try{if(writer)log('persistence_shutdown',await writer.close());}catch{}
    try{store?.close();}catch{}
    process.exit(code);
}
process.once('SIGINT',()=>void stop(0));
process.once('SIGTERM',()=>void stop(0));
async function main(){
    const {NETCHIMES_DB,NETCHIMES_TLS_CERT,NETCHIMES_TLS_KEY}=process.env;
    const limits=networkLimits(process.env);
    const host=process.env.NETCHIMES_HOST??'127.0.0.1';
    const port=Number(process.env.NETCHIMES_PORT??'7777');
    if(!NETCHIMES_DB||NETCHIMES_DB===':memory:'||!NETCHIMES_TLS_CERT||!NETCHIMES_TLS_KEY||
        !Number.isInteger(port)||port<1||port>65535)throw new Error('Missing or invalid server settings.');
    const secret=fs.lstatSync(NETCHIMES_TLS_KEY);
    if(!secret.isFile()||(secret.mode&0o077)!==0||secret.uid!==process.getuid())
        throw new Error('TLS private key must be a private regular file.');
    const tls={cert:fs.readFileSync(NETCHIMES_TLS_CERT),key:fs.readFileSync(NETCHIMES_TLS_KEY)};
    const {WebSocketServer}=await import('ws');
    writer=new BackgroundWriter(NETCHIMES_DB,{log});
    await writer.start();
    store=new Store(NETCHIMES_DB,{readOnly:true});
    net=createNetwork(store,{WebSocketServer,tls,writer,log,limits});
    reporting=setInterval(()=>{
        log('persistence_status',writer.snapshot());
        const mem=process.memoryUsage();
        log('network_status',{...net.snapshot(),rssBytes:mem.rss,heapUsedBytes:mem.heapUsed});
    },60000);
    net.server.on('error',()=>{log('server_error');void stop(1);});
    net.server.listen(port,host,()=>log('server_started',{limits}));
}
main().catch(()=>{log('server_start_failed');void stop(1);});
