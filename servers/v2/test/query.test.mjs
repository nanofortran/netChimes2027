import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {randomUUID,randomBytes} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {Store,hashBearer} from '../store.mjs';
import {parseQuery,parseControl,QUERY_SUBPROTOCOL,SUBPROTOCOL} from '../protocol.mjs';
import {createQueryNetwork,QueryHub,queryUpgrade,queryLimits} from '../query-network.mjs';
import {Hub} from '../hub.mjs';

const id='nrf52840:0123456789abcdef',empty='nrf52840:0123456789abcdf1';
const req=(over={})=>({type:'request',request:'history',sensors:[id],channels:['wind'],limit:100,request_id:'h1',...over});
function fixture(store){
    const gid=randomUUID(),key=randomBytes(32).toString('hex');
    store.registerGateway({gateway_id:gid,key_hash:hashBearer(key)});
    const session=store.authenticate(gid,key);
    store.registerSensor({id,name:'Fixture'});store.registerSensor({id:empty,name:'Empty'});
    const insert=store.db.prepare(`INSERT INTO sensor_readings
       (sensor_id,gateway_id,received_at,kind,chime_number,temperature,humidity,lux,voltage,raw_json,rssi,snr)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
    insert.run(id,gid,'2027-01-01T00:00:02.000Z','wind',2,9.2,79,97,3.3,'private raw',-88,2);
    insert.run(id,gid,'2027-01-01T00:00:01.000Z','heartbeat',null,9.2,79,97,3.3,'private raw',-88,2);
    insert.run(id,gid,'2027-01-01T00:00:02.000Z','wind',4,9.2,79,97,3.3,'private raw',-88,2);
    insert.run(id,gid,'2027-01-01T00:00:03.000Z','wind',4,9.2,79,97,3.3,'private raw',-88,2);
    return session;
}
test('query request validation, separation from live control and publishing',()=>{
    const known=x=>x===id||x===empty;
    assert.deepEqual(parseQuery(req(),known),{action:'history',id:'h1',sensors:[id],channels:['wind'],limit:100});
    assert.deepEqual(parseQuery({type:'history',sensors:[id,empty]},known),
        {action:'history',id:undefined,sensors:[id,empty],channels:['wind','heartbeat'],limit:100});
    assert.deepEqual(parseQuery({type:'request',request:'manifest'},known),{action:'manifest',id:undefined});
    assert.deepEqual(parseQuery({type:'request',request:'latest',sensors:[id]},known),
        {action:'latest',id:undefined,sensors:[id]});
    for(const over of [{limit:0},{limit:101},{limit:1.5},{limit:'2'},{channels:[]},
        {sensors:[]},{sensors:[id,id,id,id,id]},{unknown:true}])
        assert.throws(()=>parseQuery(req(over),known),{code:'invalid_message'});
    assert.throws(()=>parseQuery(req({channels:['serendipity']}),known),{code:'unknown_channel'});
    assert.throws(()=>parseQuery(req({sensors:['*']}),known),{code:'unknown_sensor'});
    assert.throws(()=>parseQuery(req({sensors:['legacy:missing']}),known),{code:'unknown_sensor'});
    assert.throws(()=>parseQuery({type:'subscribe',mode:'set',sensors:[id],channels:['wind']},known),{code:'forbidden'});
    assert.throws(()=>parseQuery({w:['0123456789abcdef',2,3,1,2,3,4]},known),{code:'forbidden'});
    assert.throws(()=>parseControl(req(),known),{code:'forbidden'});
    const upgrade={method:'GET',url:'/',rawHeaders:['Sec-WebSocket-Protocol',QUERY_SUBPROTOCOL]};
    assert.equal(queryUpgrade(upgrade),0);
    assert.equal(queryUpgrade({...upgrade,rawHeaders:['Sec-WebSocket-Protocol',SUBPROTOCOL]}),400);
    assert.equal(queryUpgrade({...upgrade,rawHeaders:[...upgrade.rawHeaders,'Authorization','Bearer x']}),401);
    assert.equal(queryUpgrade({...upgrade,url:'/?x=1'}),404);
    assert.throws(()=>queryLimits({NETCHIMES_QUERY_MAX_CONNECTIONS:4,NETCHIMES_QUERY_PER_IP:8}));
});
test('read-only public history is chronological, preserves duplicates and exposes public fields only',()=>{
    const store=new Store();try{
        fixture(store);
        const r=store.publicHistory([id,empty],['wind'],2);
        assert.deepEqual(r.map(x=>x.observations.map(v=>v.data[1])),[[4,4],[]]);
        const both=store.publicHistory([id],['wind','heartbeat'],100)[0].observations;
        assert.deepEqual(both.map(v=>v.data[1]),[null,2,4,4]);
        assert.equal(both[1].received_at,both[2].received_at);
        assert.ok(both.every(v=>Object.keys(v).sort().join(',')==='data,kind,received_at,type'));
        assert.ok(!JSON.stringify(both).includes('private raw'));
        assert.equal(store.history(id).length,4);
        assert.throws(()=>store.publicHistory([id],['wind'],101),{code:'invalid_message'});
        assert.throws(()=>store.publicHistory([id,'legacy:missing'],['wind'],100),{code:'unknown_sensor'});
        assert.equal(store.publicHistory([id],['wind'],1)[0].observations.length,1);
    }finally{store.close();}
});
class Socket extends EventEmitter{
    readyState=1;bufferedAmount=0;sent=[];
    constructor(protocol){super();this.protocol=protocol;}
    send(s,_opt,cb){this.sent.push(JSON.parse(s));cb();}
    terminate(){this.readyState=3;this.emit('close');}
    ping(){}
    message(v){this.emit('message',Buffer.from(JSON.stringify(v)),false);}
}
test('query rate limits are independent of live circulation, with no subscription or publishing',()=>{
    const store=new Store();const session=fixture(store);
    let now=0;
    const query=new QueryHub(store,{now:()=>now}),live=new Hub(store,{writer:{enqueue:()=>{}},now:()=>now});
    try{
        const q=new Socket(QUERY_SUBPROTOCOL),p=new Socket(SUBPROTOCOL),l=new Socket(SUBPROTOCOL);
        query.attach(q,'local');live.attach(p,{role:'gateway',session});live.attach(l,{role:'listener'});
        l.message({type:'subscribe',mode:'set',sensors:[id],channels:['wind']});
        q.message(req());q.message(req());q.message(req());
        assert.equal(q.sent[0].type,'history');assert.equal(q.sent[0].request_id,'h1');
        assert.equal(q.sent.at(-1).code,'rate_limited');
        p.message({w:['0123456789abcdef',2,3,1,2,3,4]});
        assert.equal(l.sent.at(-1).type,'event');assert.equal(q.sent.at(-1).code,'rate_limited');
        now+=1000;q.message(req());assert.equal(q.sent.at(-1).type,'history');
        q.message({w:['0123456789abcdef',2,3,1,2,3,4]});
        assert.equal(q.sent.at(-1).code,'forbidden');
        l.message(req());assert.equal(l.sent.at(-1).code,'forbidden');
        assert.equal(store.history(id).length,4);
    }finally{query.close();live.shutdown();store.close();}
});
let ws;try{ws=await import('ws');}catch(e){if(e.code!=='ERR_MODULE_NOT_FOUND')throw e;}
const openssl=spawnSync('openssl',['version'],{encoding:'utf8'}).status===0;
test('real WSS query socket, TLS, independent read-only DB, public metadata/history, credential refusal',
    {skip:!ws?'ws missing':!openssl?'openssl missing':false,timeout:15000},async t=>{
    const dir=fs.mkdtempSync(join(os.tmpdir(),'nc-query-'));const file=join(dir,'data.sqlite');
    const certPath=join(dir,'cert.pem'),keyPath=join(dir,'key.pem');
    assert.equal(spawnSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost',
        '-addext','subjectAltName=IP:127.0.0.1','-keyout',keyPath,'-out',certPath],{stdio:'ignore'}).status,0);
    const cert=fs.readFileSync(certPath),key=fs.readFileSync(keyPath);
    const writer=new Store(file);fixture(writer);
    const reader=new Store(file,{readOnly:true});
    assert.throws(()=>reader.db.exec('DELETE FROM sensor_readings'));
    const net=createQueryNetwork(reader,{WebSocketServer:ws.WebSocketServer,tls:{cert,key}});
    const sockets=[];t.after(async()=>{for(const s of sockets)s.terminate();await net.close();
        reader.close();writer.close();fs.rmSync(dir,{recursive:true,force:true});});
    net.server.listen(0,'127.0.0.1');await once(net.server,'listening');
    const url='wss://127.0.0.1:'+net.server.address().port+'/';
    const connect=(protocol=QUERY_SUBPROTOCOL,options={ca:cert})=>{
        const s=new ws.WebSocket(url,protocol,options);sockets.push(s);s.on('error',()=>{});return s;
    };
    const wrong=connect(SUBPROTOCOL);
    assert.match((await once(wrong,'error'))[0].message,/400/);
    const auth=connect(QUERY_SUBPROTOCOL,{ca:cert,headers:{Authorization:'Bearer not-used'}});
    assert.match((await once(auth,'error'))[0].message,/401/);
    const client=connect();await once(client,'open');assert.equal(client.protocol,QUERY_SUBPROTOCOL);
    async function send(v){const next=once(client,'message');client.send(JSON.stringify(v));return JSON.parse((await next)[0]);}
    const hist=await send(req({sensors:[id,empty]}));
    assert.equal(hist.type,'history');assert.equal(hist.request_id,'h1');
    assert.deepEqual(hist.readings.map(x=>x.observations.map(o=>o.data[1])),[[2,4,4],[]]);
    assert.equal((await send({type:'request',request:'manifest'})).type,'manifest');
    assert.equal((await send({type:'request',request:'latest',sensors:[id]})).readings[0].observation.data[1],4);
    assert.equal((await send({type:'subscribe',mode:'set',sensors:[id],channels:['wind']})).code,'forbidden');
});
