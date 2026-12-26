import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {randomUUID,randomBytes} from 'node:crypto';
import {Store,hashBearer} from '../store.mjs';
import {Hub,authorizeUpgrade} from '../hub.mjs';
import {SUBPROTOCOL} from '../protocol.mjs';

class Socket extends EventEmitter {
    protocol=SUBPROTOCOL;readyState=1;bufferedAmount=0;sent=[];pings=0;
    send(data,opts,cb){this.sent.push(JSON.parse(data));cb();}
    terminate(){if(this.readyState!==3){this.readyState=3;this.emit('close');}}
    ping(){this.pings++;}
    message(v){this.emit('message',Buffer.from(JSON.stringify(v)),false);}
}
const id='nrf52840:0123456789abcdef';
const wind={w:['0123456789abcdef',2,3,9.2,79,97.22,0]};
const heart={h:['0123456789abcdef',2,9.2,79,97.22,0]};
const sub=(sensors,channels)=>({type:'subscribe',mode:'set',sensors,channels,request_id:'s1'});
function gateway(store){
    const gid=randomUUID(),key=randomBytes(32).toString('hex');
    store.registerGateway({gateway_id:gid,key_hash:hashBearer(key)});
    return {gid,key,role:{role:'gateway',session:store.authenticate(gid,key)}};
}
function setup(t){
    const store=new Store();t.after(()=>store.close());let monotonic=0,stamp=0;
    const hub=new Hub(store,{writer:{enqueue:item=>store.persistBatch([item])},now:()=>monotonic,wall:()=>new Date(Date.UTC(2026,11,21,0,0,stamp++)).toISOString()});
    t.after(()=>hub.shutdown());
    const g=gateway(store);const pub=new Socket();hub.attach(pub,g.role);
    const listener=()=>{const s=new Socket();hub.attach(s,{role:'listener'});return s;};
    return {store,hub,g,pub,listener,advance:ms=>monotonic+=ms};
}
function req(headers=[],url='/'){return {method:'GET',url,rawHeaders:['Sec-WebSocket-Protocol',SUBPROTOCOL,...headers]};}
test('upgrade requires subprotocol and rejects incomplete, duplicate, invalid and revoked credentials',t=>{
    const s=new Store();t.after(()=>s.close());const g=gateway(s);
    const auth=['Authorization','Bearer '+g.key,'X-Gateway-ID',g.gid];
    assert.deepEqual(authorizeUpgrade(s,req()),{role:'listener'});
    assert.deepEqual(authorizeUpgrade(s,req(auth)),g.role);
    for(const hdr of [
        ['X-Gateway-ID',g.gid],['Authorization','Bearer '+g.key],
        [...auth,'authorization','Bearer '+g.key],['Authorization','Bearer invalid','X-Gateway-ID',g.gid],
        ['Authorization','Bearer '+randomBytes(32).toString('hex'),'X-Gateway-ID',g.gid]]) {
        assert.equal(authorizeUpgrade(s,req(hdr)).status,401);
    }
    assert.equal(authorizeUpgrade(s,{...req(),rawHeaders:[]}).status,400);
    assert.equal(authorizeUpgrade(s,req(auth,'/?key=placeholder')).status,404);
    s.setGatewayStatus(g.gid,'revoked');assert.equal(authorizeUpgrade(s,req(auth)).status,401);
});
test('publisher routing, subscription, new sensor manifest notification, no gateway attribution',t=>{
    const {store,pub,listener,hub}=setup(t),all=listener(),silent=listener(),onlyS=listener();
    all.message(sub(['*'],['wind','heartbeat','serendipity']));
    onlyS.message(sub([],['serendipity']));
    assert.equal(all.sent[0].type,'subscriptions');
    pub.message({...wind,r:[-91,7.5]});pub.message(heart);pub.message({s:1});
    // The manifest update follows asynchronous registration, not the first event.
    hub.sweep();
    assert.deepEqual(all.sent.slice(1).map(x=>x.type),['event','event','serendipity','manifest_updated']);
    assert.deepEqual(all.sent[1].data,[id,3,9.2,79,97.22,0]);
    assert.equal(all.sent[2].data[1],null);
    assert.equal(silent.sent.length,1);assert.equal(silent.sent[0].type,'manifest_updated');
    assert.equal(onlyS.sent.at(-2).type,'serendipity');
    assert.equal(pub.sent.length,0);
    assert.equal(store.history(id).length,2);
    assert.equal(store.history(id).at(-1).rssi,-91);
    assert.equal(all.sent[1].rssi,undefined);
    assert.equal(all.sent[1].gateway_id,undefined);
    all.message({type:'request',request:'manifest',request_id:'m1'});
    assert.equal(all.sent.at(-1).request_id,'m1');
    assert.equal(all.sent.at(-1).sensors[0].id,id);
});
test('public publishing forbidden and invalid subscribe keeps previous state',t=>{
    const {store,pub,listener}=setup(t),c=listener();
    c.message(wind); assert.equal(c.sent.at(-1).code,'forbidden'); assert.equal(store.sensorList().length,0);
    pub.message(wind);
    c.message(sub([id],['wind']));
    c.message(sub([id,'*'],['heartbeat']));assert.equal(c.sent.at(-1).code,'invalid_message');
    c.message(sub(['legacy:unknown'],['wind']));assert.equal(c.sent.at(-1).code,'unknown_sensor');
    c.message({type:'request',request:'subscriptions',request_id:'s2'});
    assert.deepEqual(c.sent.at(-1).sensors,[id]);assert.deepEqual(c.sent.at(-1).channels,['wind']);
    pub.message(heart);assert.equal(c.sent.at(-1).type,'subscriptions');
    pub.message(wind);assert.equal(c.sent.at(-1).type,'event');
    c.terminate();const next=listener();pub.message(wind);assert.equal(next.sent.length,0);
});
test('invalid packet and unresolved legacy diagnostics are private, not serendipity',t=>{
    const {store,pub,listener,g}=setup(t),c=listener();c.message(sub(['*'],['serendipity','wind']));
    pub.message({data:[1,3,1,9.2,79,97.22,0]});assert.equal(pub.sent.at(-1).code,'unresolved_legacy');
    pub.message({w:['0123456789abcdef',9,3,0,0,0,0]});assert.equal(pub.sent.at(-1).code,'unsupported_version');
    pub.emit('message',Buffer.from('{bad'),false);assert.equal(pub.sent.at(-1).code,'bad_json');
    assert.equal(c.sent.length,1);assert.equal(store.sensorList().length,0);
    assert.deepEqual(store.diagnostics(g.gid).rejections.map(x=>x.code),['bad_json','unsupported_version','unresolved_legacy']);
});
test('revocation/rotation of an active publisher prevents further acceptance immediately',t=>{
    const {store,hub,g,pub,listener}=setup(t),c=listener();c.message(sub(['*'],['wind']));
    pub.message(wind);assert.equal(store.history(id).length,1);
    store.setGatewayStatus(g.gid,'revoked');pub.message(wind);
    assert.equal(pub.readyState,3);assert.equal(store.history(id).length,1);
    const next=gateway(store),p2=new Socket();hub.attach(p2,next.role);
    store.rotateGateway(next.gid,hashBearer(randomBytes(32).toString('hex')));
    hub.sweep();assert.equal(p2.readyState,3);
});
test('pong is gateway liveness only, missed heartbeat closes connection',t=>{
    const {store,hub,g,pub,listener}=setup(t),c=listener();
    pub.message(wind);const last=store.sensorList()[0].last_seen;
    hub.heartbeat();assert.equal(pub.pings,1);assert.equal(c.pings,1);
    pub.emit('pong');hub.heartbeat();
    assert.equal(c.readyState,3);assert.equal(pub.readyState,1);
    assert.equal(store.sensorList()[0].last_seen,last);
    assert.notEqual(store.diagnostics(g.gid).gateway.last_seen,last);
    hub.heartbeat();assert.equal(pub.readyState,3);
});
test('serendipity and total message rate bounds; slow listener is terminated',t=>{
    const {store,g,pub,listener}=setup(t),c=listener();
    c.message(sub(['*'],['serendipity']));
    for(let i=0;i<9;i++)pub.message({s:1});
    assert.equal(store.diagnostics(g.gid).serendipity.length,8);
    assert.equal(pub.sent.at(-1).code,'rate_limited');
    c.bufferedAmount=512*1024;
    c.message({type:'request',request:'manifest'});assert.equal(c.readyState,3);
});
test('collection edits notify without changing explicit sensor subscription',t=>{
    const {store,hub,pub,listener}=setup(t);pub.message(wind);
    const c=listener();c.message(sub([id],['wind']));
    store.setCollection({id:'a',name:'A',category:'place',members:[id]});hub.sweep();
    store.setCollection({id:'a',name:'B',category:'place',members:[]});hub.sweep();
    pub.message(wind);assert.equal(c.sent.at(-1).type,'event');
    assert.equal(c.sent.filter(e=>e.type==='manifest_updated').length,2);
});
test('reconnect replaces an older connection for the same gateway identity',t=>{
    const {hub,g,pub,store}=setup(t),replacement=new Socket();
    assert.equal(hub.attach(replacement,g.role),true);
    assert.equal(pub.readyState,3);
    replacement.message(wind);assert.equal(store.history(id).length,1);
});

test('location changes announce a new manifest, without altering the live event format',t=>{
    const {store,pub,listener,hub}=setup(t),c=listener();
    c.message(sub(['*'],['wind']));
    pub.message(wind);hub.sweep();
    const v=store.version();
    store.registerSensor({id,name:'Buffalo chime',latitude:42.8864,longitude:-78.8784});
    hub.sweep();
    assert.deepEqual(c.sent.at(-1),{type:'manifest_updated',version:v+1});
    c.message({type:'request',request:'manifest'});
    assert.deepEqual(c.sent.at(-1).sensors,[{id,name:'Buffalo chime',latitude:42.8864,longitude:-78.8784}]);
    pub.message(wind);
    assert.deepEqual(c.sent.at(-1).data,[id,3,9.2,79,97.22,0]);
});

test('latest observations expose only the most recent persisted public event, no side effects',t=>{
    const {store,pub,listener}=setup(t),c=listener();
    const empty='nrf52840:0123456789abcdf0';
    store.registerSensor({id:empty,name:'No readings'});
    pub.message({...wind,r:[-91,7]});pub.message(heart);
    const before=store.history(id).length;
    const request={type:'request',request:'latest',sensors:[id,empty],request_id:'last'};
    c.message(request);
    const response=c.sent.at(-1);
    assert.equal(response.type,'latest');assert.equal(response.request_id,'last');
    assert.deepEqual(response.readings,[{sensor_id:id,observation:{type:'event',kind:'heartbeat',
        received_at:store.history(id)[0].received_at,data:[id,null,9.2,79,97.22,0]}},
        {sensor_id:empty,observation:null}]);
    assert.equal(store.history(id).length,before);
    for(const sensors of [['*'],['nrf52840:ffffffffffffffff'],[],Array(17).fill(id)]){
        c.message({...request,sensors});assert.equal(c.sent.at(-1).type,'error');
    }
    c.message({...request,gateway_id:'private'});assert.equal(c.sent.at(-1).code,'invalid_message');
    pub.message(request);assert.equal(pub.sent.at(-1).code,'forbidden');
});

test('historical lookup rate limiting does not interrupt live subscriptions',t=>{
    const {pub,listener,advance}=setup(t),c=listener();pub.message(wind);
    c.message(sub(['*'],['wind']));
    const request={type:'request',request:'latest',sensors:[id]};
    for(let i=0;i<6;i++){c.message(request);assert.equal(c.sent.at(-1).type,'latest');}
    c.message(request);assert.equal(c.sent.at(-1).code,'rate_limited');
    pub.message(wind);assert.equal(c.sent.at(-1).type,'event');
    advance(500);c.message(request);assert.equal(c.sent.at(-1).type,'latest');
});
