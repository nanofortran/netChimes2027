import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyReception, TokenBucket } from '../packets.mjs';

const packet = (text, extras = {}) => ({ payload: Buffer.from(text), ...extras });
const classify = (text, extras, config) => classifyReception(packet(text, extras), config);

test('wire examples remain compact and preserve full hardware IDs', () => {
    const w = '{"w":["0123456789abcdef",2,3,9.2,79,97.22,0]}';
    const h = '{"h":["0123456789abcdef",2,9.2,79,97.22,0]}';
    for (const [s, bytes] of [[w,45],[h,43]]) {
        const msg = classify(s);
        assert.equal(msg.kind, 'sensor');
        assert.equal(msg.text, s);
        assert.equal(Buffer.byteLength(msg.text), bytes);
    }
});
test('legacy and unsupported formats are forwarded without interpretation', () => {
    for (const json of ['{"data":[1,3,1,9.2,79,97.22,0]}',
        '{"w":["ffffffffffffffff",3,9,100,-3,0,0]}',
        '{"future":[1,2]}', '{"h":["invalid",2,19]}']) {
        assert.deepEqual(classify(json), {kind: 'sensor', text: json});
    }
});
test('bad radio JSON and invalid UTF-8 generate a minimal impulse', () => {
    for (const payload of [Buffer.from('{bad'), Buffer.from([0xff]), Buffer.alloc(0)]) {
        const msg = classifyReception({payload});
        assert.deepEqual(msg,{kind:'serendipity', text:'{"s":1}'});
        assert.equal(Buffer.byteLength(msg.text), 7);
    }
});
test('spoofed gateway impulses, control messages and ambiguous keys are dropped', () => {
    for (const json of ['{"s":1}', '{"w":[],"s":1}', '{"type":"subscribe"}',
        '{"request":"manifest"}','{"w":[],"h":[]}', '{"data":[],"w":[]}', '[]','null','42']) {
        assert.equal(classify(json).kind, 'drop');
    }
});
test('only trusted radio metadata can supply diagnostics', () => {
    const s = '{"data":[1,3,1,9.2,79,97.22,0],"r":[999,999]}';
    assert.equal(classify(s).text, '{"data":[1,3,1,9.2,79,97.22,0]}');
    assert.deepEqual(JSON.parse(classify(s,{rssi:-91,snr:7.5},{radioDiagnostics:true}).text),
        {data:[1,3,1,9.2,79,97.22,0],r:[-91,7.5]});
    assert.deepEqual(JSON.parse(classify('{bad',{rssi:-80,snr:Infinity},{radioDiagnostics:true}).text),
        {s:1,r:[-80,null]});
    assert.equal(classify('{}',{rssi:'-91',snr:NaN},{radioDiagnostics:true}).text,'{}');
});
test('missing payload and overlong reception are not amplified', () => {
    assert.equal(classifyReception({}).kind, 'drop');
    assert.equal(classify('a'.repeat(256)).reason, 'oversize');
});
test('token bucket bounds burst and replenishes over time', () => {
    let now=0;
    const b = new TokenBucket(1,4,()=>now);
    assert.deepEqual(Array.from({length:5},()=>b.take()),[true,true,true,true,false]);
    now=500; assert.equal(b.take(),false);
    now=1000; assert.equal(b.take(),true); assert.equal(b.take(),false);
    now=100000; assert.deepEqual(Array.from({length:5},()=>b.take()),[true,true,true,true,false]);
});
