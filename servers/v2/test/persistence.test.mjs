import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {randomUUID,randomBytes} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {Store,hashBearer} from '../store.mjs';
import {BackgroundWriter} from '../persistence.mjs';
import {Hub} from '../hub.mjs';
import {SUBPROTOCOL,decodeIngress} from '../protocol.mjs';

const sensor='nrf52840:0123456789abcdef';
const wind={w:['0123456789abcdef',2,3,9.2,79,97.22,0]};
const heart={h:['0123456789abcdef',2,9.2,79,97.22,0]};
const stamp='2026-12-21T00:00:00.000Z';
class Socket extends EventEmitter {
    protocol=SUBPROTOCOL;readyState=1;bufferedAmount=0;sent=[];
    send(data,opts,cb){this.sent.push(JSON.parse(data));cb();}
    terminate(){this.readyState=3;this.emit('close');}
    message(v){this.emit('message',Buffer.from(JSON.stringify(v)),false);}
}
async function until(fn,timeout=4000){
    const deadline=performance.now()+timeout;
    while(!fn()){
        if(performance.now()>=deadline)assert.fail('Timed out waiting for persistence.');
        await new Promise(r=>setTimeout(r,10));
    }
}
async function setup(t,options={}){
    const dir=fs.mkdtempSync(join(os.tmpdir(),'netchimes-persist-')),file=join(dir,'data.sqlite');
    const admin=new Store(file);
    const gid=randomUUID(),key=randomBytes(32).toString('hex');
    admin.registerGateway({gateway_id:gid,key_hash:hashBearer(key)});
    const writer=new BackgroundWriter(file,{flushMs:60000,restartMs:50,...options});
    await writer.start();
    const reader=new Store(file,{readOnly:true});
    const session=reader.authenticate(gid,key);
    const hub=new Hub(reader,{writer,wall:()=>stamp});
    const pub=new Socket(),listener=new Socket();
    hub.attach(pub,{role:'gateway',session});hub.attach(listener,{role:'listener'});
    listener.message({type:'subscribe',mode:'set',sensors:['*'],channels:['wind','heartbeat','serendipity']});
    t.after(async()=>{
        hub.shutdown();await writer.close();reader.close();admin.close();
        fs.rmSync(dir,{recursive:true,force:true});
    });
    return {admin,reader,writer,hub,pub,listener,session,gid};
}
test('live broadcast occurs before any write, including a newly discovered sensor',async t=>{
    const {reader,writer,hub,pub,listener}=await setup(t);
    pub.message(wind);
    assert.equal(listener.sent.at(-1).type,'event');
    assert.equal(listener.sent.at(-1).data[0],sensor);
    assert.equal(reader.history(sensor).length,0);
    assert.equal(reader.knownSensor(sensor),false);
    assert.equal(writer.snapshot().pending,2); // connection + observation
    writer.flush();await until(()=>writer.snapshot().pending===0);
    assert.equal(reader.history(sensor).length,1);
    assert.equal(reader.knownSensor(sensor),true);
    hub.sweep();assert.equal(listener.sent.at(-1).type,'manifest_updated');
});
test('blocked writer cannot delay live broadcast or wait for disk lock',async t=>{
    const {admin,reader,writer,pub,listener}=await setup(t);
    admin.db.exec('BEGIN IMMEDIATE');
    try{
        pub.message(wind);writer.flush();
        // Leave worker blocked on the write transaction. A live event must
        // reach its listener before we release the lock, not after.
        await new Promise(r=>setTimeout(r,100));
        assert.ok(writer.inflight);
        pub.message(heart);
        assert.equal(listener.sent.at(-1).kind,'heartbeat');
        assert.equal(reader.history(sensor).length,0);
    }finally{admin.db.exec('ROLLBACK');}
    await until(()=>!writer.inflight);
    writer.flush();await until(()=>writer.snapshot().pending===0);
    assert.deepEqual(reader.history(sensor).map(x=>x.kind),['heartbeat','wind']);
});
test('revocation blocks new live messages but preserves already accepted queued events',async t=>{
    const {admin,reader,writer,pub,listener,gid}=await setup(t);
    pub.message(wind);const messages=listener.sent.length;
    admin.setGatewayStatus(gid,'revoked');
    pub.message(heart);assert.equal(pub.readyState,3);assert.equal(listener.sent.length,messages);
    writer.flush();await until(()=>writer.snapshot().pending===0);
    assert.equal(reader.history(sensor).length,1);
    assert.equal(reader.history(sensor)[0].kind,'wind');
});
test('queue overflow sheds oldest diagnostics/readings without suppressing live events',async t=>{
    const {reader,writer,pub,listener}=await setup(t,{maxItems:3});
    for(let i=0;i<6;i++)pub.message({w:[...wind.w.slice(0,3),i,79,97,0]});
    assert.equal(listener.sent.filter(e=>e.type==='event').length,6);
    assert.equal(writer.snapshot().pending,3);
    assert.equal(writer.snapshot().observationDrops,3);
    assert.equal(reader.history(sensor).length,0);
    writer.flush();await until(()=>writer.snapshot().pending===0);
    assert.deepEqual(reader.history(sensor).map(r=>r.temperature),[5,4,3]);
});
test('failed database item is counted without preventing other accepted history or live events',async t=>{
    const {admin,reader,writer,pub,listener}=await setup(t);
    admin.db.exec("CREATE TRIGGER test_failure BEFORE INSERT ON sensor_readings WHEN NEW.kind='wind' BEGIN SELECT RAISE(ABORT,'test'); END");
    pub.message(wind);pub.message(heart);
    assert.equal(listener.sent.filter(e=>e.type==='event').length,2);
    writer.flush();await until(()=>writer.snapshot().pending===0);
    assert.equal(writer.snapshot().observationFailures,1);
    assert.deepEqual(reader.history(sensor).map(x=>x.kind),['heartbeat']);
});
test('worker interruption leaves live path functional and restarts persistence',async t=>{
    const {reader,writer,pub,listener}=await setup(t);
    await writer.worker.terminate();
    assert.equal(writer.snapshot().workerReady,false);
    pub.message(wind);
    assert.equal(listener.sent.at(-1).type,'event');
    assert.equal(reader.history(sensor).length,0);
    await until(()=>writer.snapshot().workerReady&&writer.snapshot().pending===0);
    assert.equal(reader.history(sensor).length,1);
    assert.ok(writer.snapshot().workerFaults>=1);
});
test('background ordered batches retain latest 100 readings on graceful close',async t=>{
    const {reader,writer,session}=await setup(t,{batchItems:32});
    for(let i=0;i<105;i++){
        const v=i%2?heart:wind;
        writer.enqueue({kind:'observation',session,event:reader.resolveIngress(session,decodeIngress(v)),
            raw:JSON.stringify(v),at:new Date(Date.UTC(2026,11,21,0,0,i)).toISOString()});
    }
    const result=await writer.close();
    assert.equal(result.failed,0);assert.equal(result.pending,0);
    assert.equal(reader.history(sensor).length,100);
    assert.equal(reader.sensorList()[0].total_readings,105);
    assert.equal(reader.history(sensor).at(-1).received_at,new Date(Date.UTC(2026,11,21,0,0,5)).toISOString());
});

test('two simultaneous background writers discover a native sensor once and preserve a subsequent rename',async t=>{
    const dir=fs.mkdtempSync(join(os.tmpdir(),'netchimes-concurrent-')),file=join(dir,'data.sqlite');
    const admin=new Store(file);
    const a=new BackgroundWriter(file,{flushMs:60000}),b=new BackgroundWriter(file,{flushMs:60000});
    t.after(async()=>{await Promise.all([a.close(),b.close()]);admin.close();fs.rmSync(dir,{recursive:true,force:true});});
    const sessions=Array.from({length:2},()=>{
        const id=randomUUID(),key=randomBytes(32).toString('hex');
        admin.registerGateway({gateway_id:id,key_hash:hashBearer(key)});
        return admin.authenticate(id,key);
    });
    await Promise.all([a.start(),b.start()]);
    const version=admin.version();
    const enqueueBoth=()=>{
        for(const [i,writer] of [a,b].entries()){
            const packet=i===0?wind:heart,session=sessions[i];
            assert(writer.enqueue({kind:'observation',session,
                event:admin.resolveIngress(session,decodeIngress(packet)),raw:JSON.stringify(packet),at:stamp}));
        }
    };
    enqueueBoth();assert.equal(admin.sensorList().length,0);
    a.flush();b.flush();
    await until(()=>a.snapshot().pending===0&&b.snapshot().pending===0);
    assert.equal(a.snapshot().failed+b.snapshot().failed,0);
    assert.equal(admin.sensorList().length,1);assert.equal(admin.version(),version+1);
    assert.equal(admin.history(sensor).length,2);
    admin.registerSensor({id:sensor,name:'Prototype sensor',latitude:42,longitude:-78});
    enqueueBoth();a.flush();b.flush();
    await until(()=>a.snapshot().pending===0&&b.snapshot().pending===0);
    assert.equal(a.snapshot().failed+b.snapshot().failed,0);
    assert.equal(admin.sensorList().length,1);
    assert.equal(admin.sensorMetadata(sensor).name,'Prototype sensor');
    assert.equal(admin.sensorMetadata(sensor).latitude,42);
    assert.equal(admin.sensorMetadata(sensor).total_readings,4);
    assert.equal(admin.version(),version+2);
});
