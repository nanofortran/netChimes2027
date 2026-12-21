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
