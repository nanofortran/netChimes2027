import test from 'node:test';
import assert from 'node:assert/strict';
import '../v2/assets/js/netchimes-client.js';
import {decodeIngress,publicEvent} from '../../../servers/v2/protocol.mjs';
const {NetChimesClient,decode,URL,PROTOCOL}=globalThis.NetChimesV2;
const at='2026-12-25T20:00:00.000Z';
const id='0123456789abcdef';
const actualWind=n=>publicEvent(decodeIngress({w:[id,2,n,9.2,79,97.22,3.84]}),at);
const actualHeartbeat=()=>publicEvent(decodeIngress({h:[id,2,9.2,79,97.22,3.84]}),at);
const manifest={type:'manifest',protocol:'2.0',version:1,sensors:[],collections:[]};
const ack={type:'subscriptions',sensors:['*'],channels:['wind','heartbeat','serendipity'],manifest_version:1};

class FakeSocket {
    static sockets=[];
    constructor(url,protocol) {
        Object.assign(this,{url,requestedProtocol:protocol,readyState:0,sent:[]});
        FakeSocket.sockets.push(this);
    }
    open(protocol=PROTOCOL) { this.protocol=protocol; this.readyState=1; this.onopen(); }
    send(s) { this.sent.push(JSON.parse(s)); }
    emit(m) { this.onmessage({data:JSON.stringify(m)}); }
    close() { this.readyState=3; this.onclose?.(); }
}
function fakeTimers() {
    let next=0;const pending=new Map();
    return {pending,setTimeout(fn,ms){pending.set(++next,{fn,ms});return next;},
        clearTimeout(id){pending.delete(id);},
        run(ms){for(const [id,t] of pending)if(t.ms===ms){pending.delete(id);t.fn();return;}}};
}
test('decodes actual server wind/heartbeat/serendipity and rejects invalid or legacy frames',()=>{
    for(let n=1;n<=6;n++)assert.equal(decode(JSON.stringify(actualWind(n))).data[1],n);
    assert.equal(decode(JSON.stringify(actualHeartbeat())).kind,'heartbeat');
    assert.equal(decode(JSON.stringify(publicEvent(decodeIngress({s:1}),at))).type,'serendipity');
    for (const input of ['x','[]','null','{"data":[1,2,3,4,5,6,7]}',
        JSON.stringify({...actualWind(1),data:['nrf52840:'+id,0,1,2,3,4]}),
        JSON.stringify({...actualHeartbeat(),data:['nrf52840:'+id,1,1,2,3,4]})])
        assert.equal(decode(input),null);
});
test('negotiates protocol, requests discovery, subscribes, routes types and reconnects',()=>{
    FakeSocket.sockets=[];
    const status=[],wind=[],heart=[],ser=[],manifests=[],timers=fakeTimers();
    const c=new NetChimesClient({WebSocketImpl:FakeSocket,timers,onStatus:x=>status.push(x),
        onManifest:x=>manifests.push(x),onWind:x=>wind.push(x),onHeartbeat:x=>heart.push(x),
        onSerendipity:x=>ser.push(x)});
    c.start();c.start();
    assert.equal(FakeSocket.sockets.length,1);
    const ws=FakeSocket.sockets[0];
    assert.equal(ws.url,URL);
    assert.equal(ws.requestedProtocol,PROTOCOL);
    ws.open();
    assert.deepEqual(ws.sent,[
        {type:'request',request:'manifest',request_id:'web-manifest'},
        {type:'subscribe',mode:'set',sensors:['*'],channels:['wind','heartbeat','serendipity'],request_id:'web-subscribe'}
    ]);
    ws.emit(actualWind(1));assert.equal(wind.length,0);
    ws.emit(manifest);ws.emit(ack);
    assert.equal(status.at(-1),'live');
    for(let n=1;n<=6;n++)ws.emit(actualWind(n));
    ws.emit(actualHeartbeat());ws.emit({type:'serendipity',received_at:at});
    assert.deepEqual(wind.map(e=>e.data[1]),[1,2,3,4,5,6]);
    assert.equal(heart.length,1);assert.equal(ser.length,1);
    ws.emit({type:'manifest_updated',version:2});
    assert.equal(ws.sent.at(-1).request,'manifest');
    ws.emit({...manifest,version:2});
    assert.equal(manifests.at(-1).version,2);
    ws.onerror();ws.onclose();
    assert.equal(timers.pending.size,1);assert.equal(status.at(-1),'retrying');
    timers.run(5000);
    const ws2=FakeSocket.sockets[1];ws2.open();ws2.emit(ack);
    assert.equal(ws2.sent[1].type,'subscribe');
    ws.emit(actualWind(1));assert.equal(wind.length,6);
    c.stop();assert.equal(timers.pending.size,0);
    assert.equal(status.at(-1),'disconnected');
});
test('rejects incorrect subprotocol and times out missing subscription',()=>{
    FakeSocket.sockets=[];const timers=fakeTimers();
    const c=new NetChimesClient({WebSocketImpl:FakeSocket,timers});
    c.start();FakeSocket.sockets[0].open('legacy');
    assert.equal(FakeSocket.sockets[0].sent.length,0);
    timers.run(5000);FakeSocket.sockets[1].open();
    timers.run(15000);assert.equal(FakeSocket.sockets[1].readyState,3);
    c.stop();assert.equal(timers.pending.size,0);
});
