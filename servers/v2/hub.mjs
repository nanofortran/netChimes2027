import { SUBPROTOCOL, ProtocolError, errorReply, parseMessage, requestId, parseControl, decodeIngress, publicEvent, matches } from './protocol.mjs';

const OPEN=1;
const MAX_OUT=512*1024;
export class Bucket {
    constructor(rate,burst,now=()=>performance.now()) {
        this.rate=rate;this.burst=burst;this.tokens=burst;this.now=now;this.last=now();
    }
    take() {
        const t=this.now();
        this.tokens=Math.min(this.burst,this.tokens+Math.max(0,t-this.last)*this.rate/1000);
        this.last=t;
        if(this.tokens<1)return false;
        this.tokens--;return true;
    }
}
// HTTP upgrade uses raw headers to reject duplicates rather than silently
// accepting a folded/ambiguous authentication header.
export function authorizeUpgrade(store, req) {
    if(req.method!=='GET'||req.url!=='/')return {status:404};
    const raw=req.rawHeaders??[];
    const values=name=>{
        const result=[];
        for(let i=0;i<raw.length;i+=2)if(raw[i].toLowerCase()===name)result.push(raw[i+1]);
        return result;
    };
    const p=values('sec-websocket-protocol');
    if(!p.flatMap(v=>v.split(',').map(s=>s.trim())).includes(SUBPROTOCOL))return {status:400};
    const auth=values('authorization'), id=values('x-gateway-id');
    if(!auth.length&&!id.length)return {role:'listener'};
    if(auth.length!==1||id.length!==1)return {status:401};
    const m=/^Bearer ([0-9a-f]{64})$/.exec(auth[0]);
    if(!m)return {status:401};
    const session=store.authenticate(id[0],m[1]);
    return session?{role:'gateway',session}:{status:401};
}
export class Hub {
    constructor(store,{writer,log=()=>{},now=()=>performance.now(),wall=()=>new Date().toISOString()}={}) {
        if(!writer||typeof writer.enqueue!=='function')throw new Error('Background persistence writer required.');
        this.store=store;this.writer=writer;this.log=log;this.now=now;this.wall=wall;
        this.clients=new Map();this.lastVersion=store.version();
        this.latestRate=new Bucket(64,128,this.now);
        this.stats={acceptedObservations:0,rejectedMessages:0,listenerCommands:0,slowConnections:0,deliveries:0};
    }
    attach(socket,role) {
        const state={role:role.role,session:role.session,peerIP:role.peerIP,
            subscription:{sensors:new Set(),channels:new Set()},
            rate:new Bucket(role.role==='gateway'?40:10,role.role==='gateway'?80:20,this.now),
            latestRate:new Bucket(2,6,this.now),
            serendipity:new Bucket(2,8,this.now),alive:true,violations:0};
        // Install error listener before any termination path.
        socket.on('error',()=>{this.detach(socket);this.kill(socket);});
        socket.on('close',()=>this.detach(socket));
        if(socket.protocol!==SUBPROTOCOL|| (state.session&&!this.store.active(state.session))) {
            this.kill(socket);return false;
        }
        if(state.session){
            // One current connection per installation; a reconnect replaces the old socket.
            for(const [other,existing] of this.clients)if(existing.session?.gatewayId===state.session.gatewayId)this.kill(other);
        }
        this.clients.set(socket,state);
        if(state.session)this.queueForStorage({kind:'connected',session:state.session,at:this.wall()});
        socket.on('message',(data,binary)=>this.message(socket,data,binary));
        socket.on('pong',()=>{
            if(!this.clients.has(socket))return;
            try {
                if(state.session&&!this.store.active(state.session)){this.kill(socket);return;}
                state.alive=true;
                if(state.session)this.queueForStorage({kind:'pong',session:state.session,at:this.wall()});
            }catch{this.log('database_failure');this.kill(socket);}
        });
        return true;
    }
    queueForStorage(item){
        try{this.writer.enqueue(item);}catch{this.log('persistence_enqueue_fault');}
    }
    detach(socket){this.clients.delete(socket);}
    kill(socket) {
        this.detach(socket);
        try{socket.terminate();}catch{}
    }
    send(socket,obj) {
        if(!this.clients.has(socket)||socket.readyState!==OPEN)return false;
        const text=JSON.stringify(obj), bytes=Buffer.byteLength(text);
        if(bytes>MAX_OUT||socket.bufferedAmount+bytes>MAX_OUT){this.stats.slowConnections++;this.kill(socket);return false;}
        try {socket.send(text,{binary:false},err=>{if(err)this.kill(socket);});return true;}
        catch{this.kill(socket);return false;}
    }
    subscriptionReply(socket,state,id) {
        const out={type:'subscriptions',sensors:[...state.subscription.sensors],
            channels:[...state.subscription.channels],manifest_version:this.store.version()};
        if(id!==undefined)out.request_id=id;
        this.send(socket,out);
    }
    broadcast(event) {
        for(const [socket,state] of this.clients) {
            if(state.role==='listener'&&matches(state.subscription,event)&&this.send(socket,event))this.stats.deliveries++;
        }
    }
    flushManifest() {
        const version=this.store.version();
        if(version===this.lastVersion)return;
        this.lastVersion=version;
        for(const [socket,state] of this.clients)if(state.role==='listener')
            this.send(socket,{type:'manifest_updated',version});
    }
    sweep() {
        // CLI changes are visible immediately to on-message authorization,
        // and this sweep also closes idle revoked or rotated connections.
        for(const [socket,state] of this.clients) {
            if(state.session&&!this.store.active(state.session))this.kill(socket);
        }
        this.flushManifest();
    }
    heartbeat() {
        for(const [socket,state] of this.clients) {
            if(!state.alive||(state.session&&!this.store.active(state.session))){this.kill(socket);continue;}
            state.alive=false;
            try{socket.ping();}catch{this.kill(socket);}
        }
    }
    shutdown(){for(const socket of this.clients.keys())this.kill(socket);}
    message(socket,data,binary) {
        const state=this.clients.get(socket);
        if(!state)return;
        let rid;
        try {
            if(state.session&&!this.store.active(state.session)) {
                this.kill(socket);return;
            }
            if(!state.rate.take())throw new ProtocolError('rate_limited');
            if((typeof data==='string'?Buffer.byteLength(data):data.byteLength)>65536)
                throw new ProtocolError('invalid_message');
            const value=parseMessage(data,binary);
            if(state.role==='gateway'){
                const decoded=decodeIngress(value);
                if(decoded.kind==='serendipity'&&!state.serendipity.take())throw new ProtocolError('rate_limited');
                const receivedAt=this.wall();
                const normalized=this.store.resolveIngress(state.session,decoded);
                // Live distribution is independent of storage. Authorization
                // and normalization precede routing; disk writes never do.
                this.stats.acceptedObservations++;
                this.broadcast(publicEvent(normalized,receivedAt));
                this.queueForStorage({kind:'observation',session:state.session,event:normalized,
                    raw:typeof data==='string'?data:Buffer.from(data).toString('utf8'),at:receivedAt});
            }else{
                rid=requestId(value);
                const cmd=parseControl(value,id=>this.store.knownSensor(id));
                this.stats.listenerCommands++;
                if(cmd.action==='manifest') {
                    const out=this.store.manifest();
                    if(cmd.id!==undefined)out.request_id=cmd.id;
                    this.send(socket,out);
                }else if(cmd.action==='latest'){
                    // Throttle optional historical lookups separately from live subscriptions.
                    if(!state.latestRate.take()||!this.latestRate.take()){
                        this.send(socket,errorReply('rate_limited',cmd.id));return;
                    }
                    const out={type:'latest',readings:this.store.latestObservations(cmd.sensors)};
                    if(cmd.id!==undefined)out.request_id=cmd.id;
                    this.send(socket,out);
                }else{
                    if(cmd.action==='subscribe')
                        state.subscription={sensors:new Set(cmd.sensors),channels:new Set(cmd.channels)};
                    this.subscriptionReply(socket,state,cmd.id);
                }
            }
            state.violations=0;
        }catch(e){
            this.stats.rejectedMessages++;
            const code=e instanceof ProtocolError?e.code:'internal_error';
            if(code==='internal_error')this.log('database_or_protocol_failure');
            if(state.session){
                try{
                    if(!this.store.active(state.session)){this.kill(socket);return;}
                    this.queueForStorage({kind:'reject',session:state.session,code,at:this.wall()});
                }catch{this.log('database_failure');this.kill(socket);return;}
            }
            this.send(socket,errorReply(code,rid));
            if(++state.violations>=8)this.kill(socket);
        }
    }
}
