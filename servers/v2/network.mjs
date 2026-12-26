import { createServer } from 'node:https';
import { Hub, Bucket, authorizeUpgrade } from './hub.mjs';
import { SUBPROTOCOL } from './protocol.mjs';

const HTTP_REASONS={400:'Bad Request',401:'Unauthorized',404:'Not Found',429:'Too Many Requests',503:'Service Unavailable'};
const defaults={maxConnections:512,gatewayReserve:64,listenersPerIP:32};
function integer(value,name,min,max){
    if((typeof value!=='number'&&typeof value!=='string')||!/^\d+$/.test(String(value))||
        !Number.isSafeInteger(Number(value))||Number(value)<min||Number(value)>max)
        throw new Error('Invalid network limit: '+name);
    return Number(value);
}
export function networkLimits(env={}){
    const maxConnections=integer(env.NETCHIMES_MAX_CONNECTIONS??defaults.maxConnections,'max connections',2,4096);
    const gatewayReserve=integer(env.NETCHIMES_GATEWAY_RESERVE??defaults.gatewayReserve,'gateway reserve',1,maxConnections-1);
    const listenersPerIP=integer(env.NETCHIMES_LISTENERS_PER_IP??defaults.listenersPerIP,'listeners per IP',1,maxConnections-gatewayReserve);
    return {maxConnections,gatewayReserve,listenersPerIP};
}
function refuse(socket,status) {
    const line=HTTP_REASONS[status]??'Bad Request';
    try {socket.end('HTTP/1.1 '+status+' '+line+'\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');}
    catch{socket.destroy();}
}
const hasGatewayHeaders=req=>{
    const raw=req.rawHeaders??[];
    for(let i=0;i<raw.length;i+=2)if(['authorization','x-gateway-id'].includes(raw[i].toLowerCase()))return true;
    return false;
};
// Admission is synchronous with upgrade/attach. Only validated gateways
// can consume the reserve. Listener quotas count active sockets, not attempts.
export class Admission {
    constructor(limits=defaults,{now=()=>performance.now()}={}){
        this.limits=limits;this.now=now;
        // Separate bounded per-IP buckets: anonymous requests cannot
        // consume the attempt quota of a gateway sharing their NAT address.
        this.listenerIPs=new Map();this.gatewayIPs=new Map();
        this.stats={listenerAccepted:0,gatewayAccepted:0,gatewayReplaced:0,
            rateLimited:0,invalidUpgrade:0,listenerCapacity:0,ipCapacity:0,totalCapacity:0,
            upgradeFailure:0};
    }
    allowAttempt(req,ip){
        const candidate=hasGatewayHeaders(req);
        const ips=candidate?this.gatewayIPs:this.listenerIPs;
        const now=this.now();let state=ips.get(ip);
        if(!state){
            if(ips.size>=4096){this.stats.rateLimited++;return false;}
            state={bucket:new Bucket(2,20,this.now),seen:now};ips.set(ip,state);
        }
        state.seen=now;
        if(!state.bucket.take()){this.stats.rateLimited++;return false;}
        return true;
    }
    count(clients,ip){
        let listeners=0,gateways=0,local=0;
        for(const state of clients.values()){
            if(state.role==='listener'){listeners++;if(state.peerIP===ip)local++;}
            else if(state.role==='gateway')gateways++;
        }
        return {listeners,gateways,local,total:listeners+gateways};
    }
    decide(role,ip,clients){
        const counts=this.count(clients,ip);
        const {maxConnections,gatewayReserve,listenersPerIP}=this.limits;
        if(role.role==='listener'){
            if(counts.local>=listenersPerIP){this.stats.ipCapacity++;return {status:429};}
            if(counts.listeners>=maxConnections-gatewayReserve){this.stats.listenerCapacity++;return {status:503};}
            if(counts.total>=maxConnections){this.stats.totalCapacity++;return {status:503};}
            return {replace:false};
        }
        if(role.role!=='gateway'||!role.session)return {status:401};
        // A valid reconnect replaces its own previous connection, even
        // when every slot is occupied; Hub.attach performs the eviction.
        const replace=[...clients.values()].some(s=>s.session?.gatewayId===role.session.gatewayId);
        if(!replace&&counts.total>=maxConnections){this.stats.totalCapacity++;return {status:503};}
        return {replace};
    }
    accepted(role,replace){
        if(role.role==='listener')this.stats.listenerAccepted++;
        else{this.stats.gatewayAccepted++;if(replace)this.stats.gatewayReplaced++;}
    }
    sweep(){
        const now=this.now();
        for(const ips of [this.listenerIPs,this.gatewayIPs])
            for(const [ip,state] of ips)if(now-state.seen>120000)ips.delete(ip);
    }
    snapshot(clients){
        const {listeners,gateways,total}=this.count(clients);
        return {listeners,gateways,total,limits:this.limits,...this.stats};
    }
}
export function createNetwork(store,{WebSocketServer,tls,writer,log=()=>{},limits=defaults}) {
    const hub=new Hub(store,{writer,log});
    const admission=new Admission(limits);
    const server=createServer({...tls,minVersion:'TLSv1.2',maxHeaderSize:8192,handshakeTimeout:10000},(_req,res)=>{
        res.writeHead(404,{'Cache-Control':'no-store','Content-Length':'0'});res.end();
    });
    server.headersTimeout=10000;server.requestTimeout=10000;server.keepAliveTimeout=5000;
    // Leave bounded transport headroom for TLS upgrades and reconnects.
    // This is not a guarantee against a network-level connection flood.
    server.maxConnections=limits.maxConnections+64;
    server.setTimeout(15000,socket=>socket.destroy());
    const wss=new WebSocketServer({
        noServer:true,maxPayload:65536,perMessageDeflate:false,
        handleProtocols:protocols=>protocols.has(SUBPROTOCOL)?SUBPROTOCOL:false
    });
    server.on('upgrade',(req,socket,head)=>{
        const onErr=()=>socket.destroy();
        socket.on('error',onErr);
        const peerIP=socket.remoteAddress??'';
        if(!admission.allowAttempt(req,peerIP)){refuse(socket,429);return;}
        let role;
        try{role=authorizeUpgrade(store,req);}
        catch{admission.stats.upgradeFailure++;log('upgrade_database_failure');refuse(socket,503);return;}
        if(role.status){admission.stats.invalidUpgrade++;refuse(socket,role.status);return;}
        const decision=admission.decide(role,peerIP,hub.clients);
        if(decision.status){refuse(socket,decision.status);return;}
        try{
            wss.handleUpgrade(req,socket,head,ws=>{
                socket.removeListener('error',onErr);
                // ws normally clears the HTTP idle timeout; explicitly do so
                // because quiet netChimes listeners must remain connected.
                socket.setTimeout(0);
                try{
                    if(hub.attach(ws,{...role,peerIP}))admission.accepted(role,decision.replace);
                }catch{admission.stats.upgradeFailure++;log('connection_failure');hub.kill(ws);}
            });
        }catch{admission.stats.upgradeFailure++;socket.destroy();}
    });
    server.on('clientError',(_err,socket)=>socket.destroy());
    server.on('tlsClientError',(_err,socket)=>socket.destroy());
    wss.on('error',()=>log('websocket_server_error'));
    const heart=setInterval(()=>{try{hub.heartbeat();}catch{log('heartbeat_failure');hub.shutdown();}},30000);
    const sweep=setInterval(()=>{
        try{hub.sweep();}catch{log('sweep_failure');hub.shutdown();}
        admission.sweep();
    },2000);
    return {server,hub,admission,snapshot:()=>({...admission.snapshot(hub.clients),...hub.stats}),async close(){
        clearInterval(heart);clearInterval(sweep);hub.shutdown();
        await new Promise(resolve=>wss.close(()=>resolve()));
        server.closeAllConnections();
        await new Promise(resolve=>server.close(()=>resolve()));
    }};
}
