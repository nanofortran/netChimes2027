import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {ReceiveLoop} from '../vendor/rfm9x/rx-loop.js';
import {RadioReceiver} from '../radio.mjs';

const turn=()=>new Promise(resolve=>setImmediate(resolve));
function harness(){
    let edge,now=0,emit,blocked,active=0,maxActive=0;
    const regs=new Map([[0x42,0x12],[0x01,0x85],[0x12,0],[0x1c,0x40],[0x19,20],[0x1a,60],[0x13,3],[0x10,90]]);
    const events=[],writes=[];
    const io={
        async readByte(a){
            active++;maxActive=Math.max(active,maxActive);
            try {
                if(blocked?.address===a)await blocked.promise;
                return regs.get(a);
            }finally{active--;}
        },
        async writeByte(a,v){writes.push([a,v]);if(a===0x12)regs.set(a,regs.get(a)&~v);else regs.set(a,v);},
        async readBuffer(){return Buffer.from('abc');},
        async setMode(m){regs.set(0x01,(regs.get(0x01)&0xf8)|m);},
        async mapRxDone(){},
        monitorStop(){edge=null;},monitorStart(fn){edge=fn;},
        emit(name,packet){events.push({name,packet});emit?.(name,packet);}
    };
    const loop=new ReceiveLoop(io,915,{now:()=>now,maxBusyMs:3000});
    return {loop,regs,events,writes,irq:()=>edge?.('rising'),advance:n=>now+=n,
        onEmit:fn=>emit=fn,maxActive:()=>maxActive,
        block(address){let resolve;const promise=new Promise(r=>resolve=r);blocked={address,promise};
            return ()=>{blocked=null;resolve();};}};
}

test('idle health reads are non-destructive; standby recovery rearms, without RF events',async()=>{
    const h=harness();await h.loop.start();h.writes.length=0;
    assert.equal(await h.loop.check(),'healthy');assert.deepEqual(h.writes,[]);
    h.regs.set(0x01,0x81);
    assert.equal(await h.loop.check(),'rearmed');assert.equal(h.regs.get(0x01),0x85);
    assert.equal(h.events.length,0);
    h.regs.set(0x42,0);
    await assert.rejects(h.loop.check(),/version/);
    h.regs.set(0x42,0x12);h.regs.set(0x01,0x05);
    await assert.rejects(h.loop.check(),/LoRa/);
});

test('latched RxDone without GPIO edge uses mixed CRC decoder; never forwards damaged payload',async()=>{
    const h=harness();await h.loop.start();
    h.regs.set(0x12,0x50);
    assert.equal(await h.loop.check(),'missed_interrupt');
    assert.equal(h.events[0].name,'receive');assert.equal(h.events[0].packet.crcValid,true);
    assert.equal(h.events[0].packet.payload.toString(),'abc');
    await h.loop.start();h.regs.set(0x12,0x70);
    assert.equal(await h.loop.check(),'missed_interrupt');
    assert.equal(h.events[1].name,'receiveError');assert.equal(h.events[1].packet.reason,'crc_failure');
    assert.equal(h.events[1].packet.payload,undefined);
    await h.loop.start();h.regs.set(0x1c,0);h.regs.set(0x12,0x50);
    assert.equal(await h.loop.check(),'interrupt_fault');
    assert.equal(h.events[2].packet.crcPresent,false);
    assert.equal(h.events.length,3);
});

test('GPIO arriving during a register probe is serviced once and never overlaps SPI',async()=>{
    const h=harness();await h.loop.start();
    const unblock=h.block(0x42),checking=h.loop.check();
    h.regs.set(0x12,0x50);h.irq();h.irq();
    assert.equal(h.events.length,0);unblock();
    assert.equal(await checking,'healthy');await turn();
    assert.equal(h.events.length,1);assert.equal(h.maxActive(),1);
    assert.equal(h.events[0].name,'receive');
    await h.loop.start();await turn();
    assert.equal(h.events.length,1);
});

test('stuck IRQ read is identified without starting a concurrent register operation',async()=>{
    const h=harness();await h.loop.start();
    const unblock=h.block(0x12);h.regs.set(0x12,0x50);h.irq();
    assert.equal(await h.loop.check(),'busy');
    h.advance(3000);
    await assert.rejects(h.loop.check(),/stalled/);assert.equal(h.maxActive(),1);
    unblock();await turn();assert.equal(h.events.length,1);
});

class Device extends EventEmitter{
    async init(){}
    async startReceive(){if(this.hangRearm)return new Promise(()=>{});}
    async checkReceiveHealth(){if(this.hangHealth)return new Promise(()=>{});return this.result??'healthy';}
}
const config={frequencyMhz:915,enableCrcChecking:false,radioDiagnostics:false};
function receiver(device,opts={}){
    const sent=[],logs=[];let faults=0;
    const r=new RadioReceiver(device,{publish:x=>sent.push(x)},config,
        {onFatal:()=>faults++,log:(event,details)=>logs.push({event,details}),healthIntervalMs:60000,timeoutMs:15,...opts});
    return {r,sent,logs,faults:()=>faults};
}
test('watchdog records liveness, local recovery, and missed IRQ separately from sensor activity',async()=>{
    const d=new Device(),h=receiver(d);await h.r.start();
    // Manually drive probes using fake timers rather than leaving queued probes.
    h.r.clearTimer(h.r.healthTimer);h.r.healthTimer=null;
    await h.r.checkHealth();h.r.clearTimer(h.r.healthTimer);h.r.healthTimer=null;
    d.result='rearmed';await h.r.checkHealth();h.r.clearTimer(h.r.healthTimer);h.r.healthTimer=null;
    d.result='missed_interrupt';await h.r.checkHealth();
    assert.equal(h.r.stats.healthChecks,3);assert.equal(h.r.stats.radioRearms,1);
    assert.equal(h.r.stats.missedInterrupts,1);assert.ok(h.r.stats.lastHealthyAt);
    assert.equal(h.r.stats.lastReceivedAt,null);assert.equal(h.sent.length,0);assert.equal(h.faults(),0);
    h.r.stop();
});
test('never-resolving SPI probe requests one supervised restart and no RF serendipity',async()=>{
    const d=new Device(),h=receiver(d);await h.r.start();
    h.r.clearTimer(h.r.healthTimer);h.r.healthTimer=null;
    d.hangHealth=true;await h.r.checkHealth();
    assert.equal(h.faults(),1);assert.equal(h.r.closed,true);assert.equal(h.r.stats.radioTimeouts,1);
    await h.r.checkHealth();assert.equal(h.faults(),1);assert.deepEqual(h.sent,[]);
    assert.equal(h.r.healthTimer,null);assert.equal(d.listenerCount('receive'),0);
});
test('stuck packet rearm is bounded; no second attempt on unresolved SPI and no fault RF event',async()=>{
    const d=new Device(),h=receiver(d);await h.r.start();d.hangRearm=true;
    await h.r.receive({payload:Buffer.from('{"data":[]}')});
    assert.deepEqual(h.sent,['{"data":[]}']);assert.equal(h.faults(),1);
    assert.equal(h.r.stats.radioTimeouts,1);assert.equal(h.r.closed,true);
});
test('stuck initialization fails without opening receive loop',async()=>{
    const d=new Device();d.init=()=>new Promise(()=>{});
    const h=receiver(d,{initTimeoutMs:15});await assert.rejects(h.r.start(),/timed out/);
    assert.equal(h.faults(),1);assert.equal(h.r.closed,true);assert.equal(d.listenerCount('receive'),0);
});


test('regular IRQ resets the consecutive missed-interrupt streak',async()=>{
    const h=harness();await h.loop.start();
    for(let i=0;i<2;i++){
        h.regs.set(0x12,0x50);assert.equal(await h.loop.check(),'missed_interrupt');await h.loop.start();
    }
    h.regs.set(0x12,0x50);h.irq();await turn();
    await h.loop.start();h.regs.set(0x12,0x50);
    assert.equal(await h.loop.check(),'missed_interrupt');
});

test('persistent missed GPIO interrupts escalate to radio reset via service restart',async()=>{
    const d=new Device(),h=receiver(d);await h.r.start();
    h.r.clearTimer(h.r.healthTimer);h.r.healthTimer=null;
    d.result='interrupt_fault';await h.r.checkHealth();
    assert.equal(h.faults(),1);assert.equal(h.r.stats.missedInterrupts,1);
    assert.equal(h.logs[0].event,'radio_repeated_missed_interrupts');assert.deepEqual(h.sent,[]);
});


test('radio failures log fixed reason codes, not external error details',async()=>{
    const d=new Device(),h=receiver(d);await h.r.start();
    h.r.clearTimer(h.r.healthTimer);h.r.healthTimer=null;
    d.checkReceiveHealth=async()=>{const e=new Error('private native error text');e.radioFault='version_readback';throw e;};
    await h.r.checkHealth();
    assert.deepEqual(h.logs,[{event:'radio_health_failure',details:{reason:'version_readback',timeout:false}}]);
    assert.equal(h.faults(),1);
});
