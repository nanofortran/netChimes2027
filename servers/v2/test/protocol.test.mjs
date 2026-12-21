import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeIngress, parseMessage, parseControl, publicEvent, matches } from '../protocol.mjs';
const wind={w:['0123456789abcdef',2,3,9.2,79,97.22,0]};
const heartbeat={h:['0123456789abcdef',2,9.2,79,97.22,0]};
const instant='2026-12-21T15:30:00.000Z';
test('compact events normalize exactly, preserving identity strings and null heartbeat switch',()=>{
    assert.equal(Buffer.byteLength(JSON.stringify(wind)),45);
    assert.equal(Buffer.byteLength(JSON.stringify(heartbeat)),43);
    assert.deepEqual(publicEvent(decodeIngress(wind),instant),
        {type:'event',kind:'wind',received_at:instant,data:['nrf52840:0123456789abcdef',3,9.2,79,97.22,0]});
    assert.deepEqual(publicEvent(decodeIngress(heartbeat),instant),
        {type:'event',kind:'heartbeat',received_at:instant,data:['nrf52840:0123456789abcdef',null,9.2,79,97.22,0]});
    assert.equal(decodeIngress({w:['ffffffffffffffff',2,6,-123,123,-1,0]}).sensorId,'nrf52840:ffffffffffffffff');
});
test('malformed, ambiguous, unknown and unsupported packet formats rejected',()=>{
    const invalid=[{w:['0123456789ABCDEF',2,3,9,79,97,0]},
        {w:['0123456789abcdef',2,0,9,79,97,0]},{w:['0123456789abcdef',2,7,9,79,97,0]},
        {h:['0123456789abcdef',2,9,79,97]},{h:['0123456789abcdef',2,9,79,97,Infinity]},
        {...wind,h:heartbeat.h},{...wind,id:'forged'},{s:0},{s:1,r:[null,null]},
        {...wind,r:['-91',7]},{data:[1,3,1,9,79,97,null]}];
    for(const v of invalid)assert.throws(()=>decodeIngress(v),{code:'invalid_packet'});
    assert.throws(()=>decodeIngress({w:['0123456789abcdef',3,3,9,79,97,0]}),{code:'unsupported_version'});
    assert.throws(()=>decodeIngress({future:[]}),{code:'unsupported_version'});
    assert.throws(()=>decodeIngress({type:'subscribe'}),{code:'forbidden'});
    assert.throws(()=>parseMessage(Buffer.from([0xff])),{code:'bad_json'});
    assert.throws(()=>parseMessage('{}',true),{code:'bad_json'});
    assert.throws(()=>parseMessage('null'),{code:'invalid_message'});
});
test('radio metrics stay private and serendipity has no fictitious sensor',()=>{
    const e=decodeIngress({...wind,r:[-91,7.5]});
    assert.equal(e.rssi,-91);assert.equal(e.snr,7.5);
    assert.ok(!('rssi' in publicEvent(e,instant)));
    assert.deepEqual(publicEvent(decodeIngress({s:1,r:[null,7.5]}),instant),
        {type:'serendipity',received_at:instant});
});
test('control validation is atomic and independent of collections',()=>{
    const id='nrf52840:0123456789abcdef',known=v=>v===id;
    const base={type:'subscribe',mode:'set',sensors:[id],channels:['wind','serendipity'],request_id:'s1'};
    assert.deepEqual(parseControl(base,known),{action:'subscribe',id:'s1',sensors:[id],channels:['wind','serendipity']});
    assert.throws(()=>parseControl({...base,sensors:['*',id]},known),{code:'invalid_message'});
    assert.throws(()=>parseControl({...base,sensors:['legacy:unknown']},known),{code:'unknown_sensor'});
    assert.throws(()=>parseControl({...base,channels:['all']},known),{code:'unknown_channel'});
    assert.throws(()=>parseControl({...wind},known),{code:'forbidden'});
    assert.deepEqual(parseControl({...base,sensors:[],channels:['serendipity']},known).sensors,[]);
    assert.equal(matches({sensors:new Set(),channels:new Set(['serendipity'])},{type:'serendipity'}),true);
});
test('duplicate top-level keys are rejected even with escaped spellings',()=>{
    assert.throws(()=>parseMessage('{"w":[],"w":[]}'),{code:'invalid_message'});
    assert.throws(()=>parseMessage('{"w":[],"\\u0077":[]}'),{code:'invalid_message'});
    assert.deepEqual(parseMessage('{"w":["a,b","{abc}",1],"r":[0,1]}'),{w:['a,b','{abc}',1],r:[0,1]});
});
