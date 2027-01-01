import {createServer} from 'node:https';
import {Bucket} from './hub.mjs';
import {QUERY_SUBPROTOCOL,ProtocolError,parseMessage,requestId,parseQuery,errorReply} from './protocol.mjs';

const MAX_IN=16384,MAX_OUT=512*1024;
const integer=(v,name,min,max)=>{
    if((typeof v!=='number'&&typeof v!=='string')||!/^\d+$/.test(String(v))||
        !Number.isSafeInteger(Number(v))||Number(v)<min||Number(v)>max)
        throw new Error('Invalid query limit: '+name);
    return Number(v);
};
export function queryLimits(env={}){
    const maxConnections=integer(env.NETCHIMES_QUERY_MAX_CONNECTIONS??128,'connections',1,512);
    const perIP=integer(env.NETCHIMES_QUERY_PER_IP??8,'per IP',1,maxConnections);
    return {maxConnections,perIP};
}
const reasons={400:'Bad Request',401:'Unauthorized',404:'Not Found',429:'Too Many Requests',503:'Service Unavailable'};
function refuse(socket,status){
    try{socket.end('HTTP/1.1 '+status+' '+reasons[status]+'\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');}
    catch{socket.destroy();}
}
export function queryUpgrade(req){
    if(req.method!=='GET'||req.url!=='/')return 404;
    const headers=req.rawHeaders??[];
    const protocol=[];
    for(let i=0;i<headers.length;i+=2){
        const k=headers[i].toLowerCase();
        if(k==='authorization'||k==='x-gateway-id')return 401;
        if(k==='sec-websocket-protocol')protocol.push(...headers[i+1].split(',').map(x=>x.trim()));
    }
    return protocol.includes(QUERY_SUBPROTOCOL)?0:400;
}
export class QueryHub {
    constructor(store,{now=()=>performance.now(),log=()=>{}}={}){
        this.store=store;this.now=now;this.log=log;this.clients=new Map();
        this.requests=new Bucket(32,32,now);
        this.history=new Bucket(8,8,now);
        this.stats={requests:0,histories:0,rateLimited:0,rejected:0,slow:0};
    }
    attach(ws,ip){
        if(ws.protocol!==QUERY_SUBPROTOCOL){ws.on('error',()=>{});ws.terminate();return false;}
        const state={ip,rate:new Bucket(5,10,this.now),history:new Bucket(1,2,this.now),alive:true,violations:0};
        this.clients.set(ws,state);
        ws.on('error',()=>this.kill(ws));ws.on('close',()=>this.clients.delete(ws));
        ws.on('pong',()=>{if(this.clients.has(ws))state.alive=true;});
        ws.on('message',(data,binary)=>this.message(ws,data,binary));
        return true;
    }
    kill(ws){this.clients.delete(ws);try{ws.terminate();}catch{}}
    send(ws,obj){
        if(!this.clients.has(ws)||ws.readyState!==1)return false;
        const data=JSON.stringify(obj),size=Buffer.byteLength(data);
        if(size>MAX_OUT||ws.bufferedAmount+size>MAX_OUT){this.stats.slow++;this.kill(ws);return false;}
        try{ws.send(data,{binary:false},err=>{if(err)this.kill(ws);});return true;}
        catch{this.kill(ws);return false;}
    }
    limited(ws,id){this.stats.rateLimited++;this.send(ws,errorReply('rate_limited',id));}
    message(ws,data,binary){
        const state=this.clients.get(ws);if(!state)return;
        let id;
        try{
            if(Buffer.byteLength(data)>MAX_IN)throw new ProtocolError('invalid_message');
            const v=parseMessage(data,binary);id=requestId(v);
            if(!state.rate.take()||!this.requests.take()){this.limited(ws,id);return;}
            const cmd=parseQuery(v,s=>this.store.knownSensor(s));
            let out;
            if(cmd.action==='history'){
                if(!state.history.take()||!this.history.take()){this.limited(ws,id);return;}
                this.stats.histories++;
                out={type:'history',limit:cmd.limit,channels:cmd.channels,
                    readings:this.store.publicHistory(cmd.sensors,cmd.channels,cmd.limit)};
            }else if(cmd.action==='latest'){
                out={type:'latest',readings:this.store.latestObservations(cmd.sensors)};
            }else if(cmd.action==='manifest')out=this.store.manifest();
            else throw new ProtocolError('forbidden');
            if(id!==undefined)out.request_id=id;
            this.stats.requests++;state.violations=0;
            this.send(ws,out);
        }catch(e){
            this.stats.rejected++;
            const code=e instanceof ProtocolError?e.code:'history_unavailable';
            if(!(e instanceof ProtocolError))this.log('query_database_failure');
            this.send(ws,errorReply(code,id));
            // A transient SQLite problem is not client misconduct.
            if(e instanceof ProtocolError&&++state.violations>=8)this.kill(ws);
        }
    }
    heartbeat(){
        for(const [ws,state] of this.clients){
            if(!state.alive){this.kill(ws);continue;}
            state.alive=false;try{ws.ping();}catch{this.kill(ws);}
        }
    }
    close(){for(const ws of this.clients.keys())this.kill(ws);}
}
export function createQueryNetwork(store,{WebSocketServer,tls,limits=queryLimits(),log=()=>{}}){
    const hub=new QueryHub(store,{log});
    const admission=new Map();
    const server=createServer({...tls,minVersion:'TLSv1.2',maxHeaderSize:8192,handshakeTimeout:10000},(_req,res)=>{
        res.writeHead(404,{'Cache-Control':'no-store','Content-Length':'0'});res.end();
    });
    server.headersTimeout=10000;server.requestTimeout=10000;server.keepAliveTimeout=5000;
    server.maxConnections=limits.maxConnections+32;
    server.setTimeout(15000,s=>s.destroy());
    const wss=new WebSocketServer({noServer:true,maxPayload:MAX_IN,perMessageDeflate:false,
        handleProtocols:p=>p.has(QUERY_SUBPROTOCOL)?QUERY_SUBPROTOCOL:false});
    server.on('upgrade',(req,socket,head)=>{
        const onErr=()=>socket.destroy();socket.on('error',onErr);
        const ip=socket.remoteAddress??'',now=performance.now();
        let state=admission.get(ip);
        if(!state){
            if(admission.size>=4096){refuse(socket,429);return;}
            state={rate:new Bucket(2,10),seen:now};admission.set(ip,state);
        }
        state.seen=now;
        if(!state.rate.take()){refuse(socket,429);return;}
        const status=queryUpgrade(req);
        if(status){refuse(socket,status);return;}
        if(hub.clients.size>=limits.maxConnections){refuse(socket,503);return;}
        if([...hub.clients.values()].filter(s=>s.ip===ip).length>=limits.perIP){refuse(socket,429);return;}
        try{
            wss.handleUpgrade(req,socket,head,ws=>{
                socket.removeListener('error',onErr);socket.setTimeout(0);hub.attach(ws,ip);
            });
        }catch{socket.destroy();}
    });
    server.on('clientError',(_e,s)=>s.destroy());server.on('tlsClientError',(_e,s)=>s.destroy());
    wss.on('error',()=>log('query_websocket_error'));
    const heart=setInterval(()=>hub.heartbeat(),30000);
    const sweep=setInterval(()=>{
        const now=performance.now();
        for(const [ip,s] of admission)if(now-s.seen>120000)admission.delete(ip);
    },2000);
    return {server,hub,snapshot:()=>({...hub.stats,connections:hub.clients.size,limits}),async close(){
        clearInterval(heart);clearInterval(sweep);hub.close();
        await new Promise(resolve=>wss.close(()=>resolve()));
        server.closeAllConnections();
        await new Promise(resolve=>server.close(()=>resolve()));
    }};
}
