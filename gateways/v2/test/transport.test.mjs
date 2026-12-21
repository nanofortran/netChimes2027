import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { randomUUID, randomBytes } from 'node:crypto';
import { Publisher, SUBPROTOCOL } from '../transport.mjs';

function harness() {
    const sockets=[], logs=[], timers=new Map();
    let now=0, next=0;
    class Socket extends EventEmitter {
        constructor(url,protocols,options) {
            super(); Object.assign(this,{url,protocols,options,readyState:0,
                bufferedAmount:0,sent:[],protocol:''});
            sockets.push(this);
        }
        open(protocol=SUBPROTOCOL) { this.readyState=1;this.protocol=protocol;this.emit('open'); }
        terminate() { if(this.readyState!==3) {this.readyState=3;this.emit('close');} }
        send(text,opts,cb) { this.sent.push({text,opts}); cb(this.sendError); }
    }
    const config={serverUrl:'wss://gateway.example.invalid/',
        gatewayId:randomUUID(),gatewayKey:randomBytes(32).toString('hex')};
    const publisher=new Publisher(config,{
        WebSocket:Socket,log:(...args)=>logs.push(args),random:()=>0.5,now:()=>now,
        setTimer:(fn,ms)=>{ const id=++next; timers.set(id,{fn,ms}); return id; },
        clearTimer:id=>timers.delete(id)
    });
    const fire=(delay)=>{
        const entry=[...timers.entries()].find(([,t])=>t.ms===delay);
        assert.ok(entry,'expected timer '+delay);
        timers.delete(entry[0]);now+=delay;entry[1].fn();
    };
    const delays=()=>[...timers.values()].map(t=>t.ms);
    return {publisher,config,sockets,logs,delays,fire};
}
test('authenticated upgrade, strict TLS and no redirect; no data before selected subprotocol',()=>{
    const h=harness();h.publisher.start(); const s=h.sockets[0];
    assert.deepEqual(s.protocols,[SUBPROTOCOL]);
    assert.equal(s.options.headers.Authorization,'Bearer '+h.config.gatewayKey);
    assert.equal(s.options.headers['X-Gateway-ID'],h.config.gatewayId);
    assert.equal(s.options.rejectUnauthorized,true);
    assert.equal(s.options.followRedirects,false);
    assert.equal(s.options.perMessageDeflate,false);
    assert.equal(s.options.autoPong,true);
    assert.equal(h.publisher.publish('{"s":1}'),false);
    s.open();assert.equal(s.sent.length,0);
    assert.equal(h.publisher.publish('{"s":1}'),true);
    assert.deepEqual(s.sent,[{text:'{"s":1}',opts:{binary:false}}]);
    assert.ok(!JSON.stringify(h.logs).includes(h.config.gatewayKey));
    h.publisher.stop();assert.equal(h.delays().length,0);
});
test('missing or wrong subprotocol rejected; reconnect preserves identity',()=>{
    const h=harness();h.publisher.start();h.sockets[0].open('');
    assert.equal(h.publisher.ready,false);assert.deepEqual(h.delays(),[5000]);
    h.fire(5000);
    assert.deepEqual(h.sockets[0].options.headers,h.sockets[1].options.headers);
    h.sockets[1].open('other');
    assert.deepEqual(h.delays(),[10000]);
    h.publisher.stop();
});
test('offline events are discarded; one backoff timer, bounded backlog',()=>{
    const h=harness();h.publisher.start();let s=h.sockets[0];s.open();
    s.bufferedAmount=65536;assert.equal(h.publisher.publish('{"s":1}'),false);
    assert.equal(h.publisher.stats.backpressureDrops,1);
    s.terminate();assert.equal(h.publisher.publish('{"w":[]}'),false);
    assert.deepEqual(h.delays(),[5000]);h.fire(5000);s=h.sockets[1];s.open();
    assert.equal(s.sent.length,0);h.publisher.stop();
});
test('ping watchdog resets on ping, times out and reconnects',()=>{
    const h=harness();h.publisher.start();const s=h.sockets[0];s.open();
    assert.deepEqual(h.delays(),[75000]);s.emit('ping');
    assert.deepEqual(h.delays(),[75000]);h.fire(75000);
    assert.equal(h.publisher.ready,false);assert.deepEqual(h.delays(),[5000]);h.publisher.stop();
});
test('socket errors and failed sends never generate serendipity or double-retry',()=>{
    const h=harness();h.publisher.start();const s=h.sockets[0];s.open();
    s.emit('error',new Error('sensitive')); s.terminate();
    assert.deepEqual(h.delays(),[5000]);assert.equal(s.sent.length,0);
    h.fire(5000);const s2=h.sockets[1];s2.open();s2.sendError=new Error('sensitive');
    h.publisher.publish('{"data":[]}');
    assert.equal(h.publisher.stats.sendErrors,1);
    assert.equal(s2.sent.length,1);assert.deepEqual(h.delays(),[10000]);
    assert.ok(!JSON.stringify(h.logs).includes('sensitive'));h.publisher.stop();
});
test('prolonged failures back off to a fixed ceiling',()=>{
    const h=harness();h.publisher.start();
    for(const delay of [5000,10000,20000,40000,60000,60000]){
        h.sockets.at(-1).terminate();assert.deepEqual(h.delays(),[delay]);h.fire(delay);
    }
    h.publisher.stop();assert.deepEqual(h.delays(),[]);
});
