import { createServer } from 'node:https';
import { Hub, Bucket, authorizeUpgrade } from './hub.mjs';
import { SUBPROTOCOL } from './protocol.mjs';

const MAX_CONNECTIONS=512;
const HTTP_REASONS={400:'Bad Request',401:'Unauthorized',404:'Not Found',429:'Too Many Requests',503:'Service Unavailable'};
function refuse(socket,status) {
    const line=HTTP_REASONS[status]??'Bad Request';
    try {socket.end('HTTP/1.1 '+status+' '+line+'\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');}
    catch{socket.destroy();}
}
export function createNetwork(store,{WebSocketServer,tls,writer,log=()=>{}}) {
    const hub=new Hub(store,{writer,log});
    const server=createServer({...tls,minVersion:'TLSv1.2',maxHeaderSize:8192},(_req,res)=>{
        res.writeHead(404,{'Cache-Control':'no-store','Content-Length':'0'});res.end();
    });
    server.headersTimeout=10000;server.requestTimeout=10000;server.keepAliveTimeout=5000;
    server.maxConnections=MAX_CONNECTIONS+64;
    const wss=new WebSocketServer({
        noServer:true,maxPayload:65536,perMessageDeflate:false,
        handleProtocols:protocols=>protocols.has(SUBPROTOCOL)?SUBPROTOCOL:false
    });
    // Bounded IP throttle for unauthenticated upgrade attempts. No proxy
    // trust, no unbounded cache, and no address logging.
    const ips=new Map();
    function allow(ip) {
        const now=performance.now();
        let state=ips.get(ip);
        if(!state){
            if(ips.size>=4096)return false;
            state={bucket:new Bucket(2,20),seen:now};ips.set(ip,state);
        }
        state.seen=now;return state.bucket.take();
    }
    server.on('upgrade',(req,socket,head)=>{
        const onErr=()=>socket.destroy();
        socket.on('error',onErr);
        if(hub.clients.size>=MAX_CONNECTIONS){refuse(socket,503);return;}
        if(!allow(socket.remoteAddress??'')){refuse(socket,429);return;}
        let role;
        try{role=authorizeUpgrade(store,req);}
        catch{log('upgrade_database_failure');refuse(socket,503);return;}
        if(role.status){refuse(socket,role.status);return;}
        try{
            wss.handleUpgrade(req,socket,head,ws=>{
                socket.removeListener('error',onErr);
                try{hub.attach(ws,role);}catch{log('connection_failure');hub.kill(ws);}
            });
        }catch{socket.destroy();}
    });
    server.on('clientError',(_err,socket)=>socket.destroy());
    server.on('tlsClientError',(_err,socket)=>socket.destroy());
    wss.on('error',()=>log('websocket_server_error'));
    const heart=setInterval(()=>{try{hub.heartbeat();}catch{log('heartbeat_failure');hub.shutdown();}},30000);
    const sweep=setInterval(()=>{
        try{hub.sweep();}catch{log('sweep_failure');hub.shutdown();}
        const now=performance.now();
        for(const [ip,state] of ips)if(now-state.seen>120000)ips.delete(ip);
    },2000);
    return {server,hub,async close(){
        clearInterval(heart);clearInterval(sweep);hub.shutdown();
        await new Promise(resolve=>wss.close(()=>resolve()));
        server.closeAllConnections();
        await new Promise(resolve=>server.close(()=>resolve()));
    }};
}
