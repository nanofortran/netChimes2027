import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { RadioReceiver, radioOptions } from '../radio.mjs';

class FakeDevice extends EventEmitter {
    calls=0;
    async init(opts){this.options=opts;}
    async startReceive(){this.calls++;if(this.fail)throw new Error('fake failure');}
}
const config={frequencyMhz:915, enableCrcChecking:false,radioDiagnostics:false};
const msg=text=>({payload:Buffer.from(text)});

test('receive-only legacy configuration and rearm after accepted/dropped packets',async()=>{
    const d=new FakeDevice(), sent=[];let fatal=0;
    const r=new RadioReceiver(d,{publish:text=>sent.push(text)},config,{onFatal:()=>fatal++});
    await r.start();assert.deepEqual(d.options,radioOptions(config));assert.equal(d.calls,1);
    await r.receive(msg('{"data":[1,3,1,9.2,79,97.22,0]}'));
    await r.receive(msg('bad JSON'));
    await r.receive(msg('{"s":1}'));
    assert.deepEqual(sent,['{"data":[1,3,1,9.2,79,97.22,0]}','{"s":1}']);
    assert.equal(d.calls,4);assert.equal(fatal,0);r.stop();
});
test('interference rate-limited without blocking receive rearm',async()=>{
    const d=new FakeDevice(), sent=[];let now=0;
    const r=new RadioReceiver(d,{publish:x=>sent.push(x)},config,{onFatal:()=>assert.fail(),now:()=>now});
    await r.start(); for(let i=0;i<10;i++)await r.receive(msg('!'));
    assert.equal(sent.length,4); assert.equal(r.stats.rateDrops,6);assert.equal(d.calls,11);
    now=1000;await r.receive(msg('!'));assert.equal(sent.length,5);r.stop();
});
test('rearming failure reports adapter fault, not serendipity',async()=>{
    const d=new FakeDevice(), sent=[];let fatal=0;
    const r=new RadioReceiver(d,{publish:x=>sent.push(x)},config,{onFatal:()=>fatal++});
    await r.start();d.fail=true;await r.receive(msg('{"data":[]}'));
    assert.deepEqual(sent,['{"data":[]}']);assert.equal(fatal,1);assert.equal(r.closed,true);
});

test('interleaved legacy and CRC-enabled sensor observations; corrupted frames become only serendipity',async()=>{
    const d=new FakeDevice(), sent=[];
    const r=new RadioReceiver(d,{publish:x=>sent.push(JSON.parse(x))},{...config,radioDiagnostics:true},{onFatal:()=>assert.fail()});
    await r.start();
    const idle=async()=>{while(r.busy)await new Promise(resolve=>setImmediate(resolve));};
    d.emit('receive',{...msg('{"data":[1,3,1,9.2,79,97.22,0]}'),crcPresent:false,crcValid:null});
    await idle();
    d.emit('receive',{...msg('{"w":["cba740f6dd6c41d8",2,5,1.49,83.75,0,3.51]}'),
        accepted:true,crcPresent:true,crcValid:true,rssiDb:-91,snrDb:7.5});
    await idle();
    // Even plausible JSON carrying the erroneous ID must never reach the server.
    d.emit('receiveError',{...msg('{"w":["cba740f6dd6b41d8",2,5,1.49,83.75,0,3.51]}'),
        accepted:false,reason:'crc_failure',crcPresent:true,crcValid:false,rssiDb:-110,snrDb:-8});
    await idle();
    d.emit('receive',{...msg('{"h":["cba740f6dd6c41d8",2,1.49,83.75,0,3.51]}'),crcPresent:true,crcValid:true});
    await idle();
    assert.deepEqual(sent,[
        {data:[1,3,1,9.2,79,97.22,0]},
        {w:['cba740f6dd6c41d8',2,5,1.49,83.75,0,3.51],r:[-91,7.5]},
        {s:1,r:[-110,-8]},
        {h:['cba740f6dd6c41d8',2,1.49,83.75,0,3.51]}
    ]);
    assert.equal(r.stats.crcVerified,2);assert.equal(r.stats.crcUnchecked,1);
    assert.equal(r.stats.crcFailures,1);assert.equal(r.stats.serendipity,1);
    assert.equal(d.calls,5);
    r.stop();assert.equal(d.listenerCount('receive'),0);assert.equal(d.listenerCount('receiveError'),0);
    assert.equal(d.listenerCount('adapterError'),0);
});

test('CRC failures share the serendipity rate limit and always rearm',async()=>{
    const d=new FakeDevice(),sent=[];let now=0;
    const r=new RadioReceiver(d,{publish:x=>sent.push(x)},config,{onFatal:()=>assert.fail(),now:()=>now});
    await r.start();
    for(let i=0;i<10;i++)await r.receive({reason:'crc_failure',crcValid:false},true);
    assert.equal(sent.length,4);assert(sent.every(s=>s==='{"s":1}'));
    assert.equal(r.stats.crcFailures,10);assert.equal(r.stats.rateDrops,6);assert.equal(d.calls,11);
    now=1000;await r.receive({reason:'crc_failure',crcValid:false},true);
    assert.equal(sent.length,5);r.stop();
});

test('adapter faults are fatal and cannot masquerade as musical interference',async()=>{
    const d=new FakeDevice(),sent=[];let fatal=0;
    const r=new RadioReceiver(d,{publish:x=>sent.push(x)},config,{onFatal:()=>fatal++});
    await r.start();d.emit('adapterError',new Error('SPI fault'));
    assert.equal(fatal,1);assert.equal(r.closed,true);assert.deepEqual(sent,[]);
    assert.equal(d.listenerCount('receiveError'),0);
});

test('failed or unverified CRC presented to receive handler is never parsed',async()=>{
    const d=new FakeDevice(),sent=[];
    const r=new RadioReceiver(d,{publish:x=>sent.push(x)},config,{onFatal:()=>assert.fail()});
    await r.start();
    const p=msg('{"w":["cba740f6dd6b41d8",2,5,1.49,83.75,0,3.51]}');
    await r.receive({...p,crcValid:false,crcPresent:true});
    await r.receive({...p,crcPresent:true});
    assert.deepEqual(sent,['{"s":1}','{"s":1}']);
    assert.equal(r.stats.crcFailures,1);assert.equal(r.stats.rxErrors,1);r.stop();
});
