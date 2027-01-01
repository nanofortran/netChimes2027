// Serialize all receive-side register transactions. GPIO remains the fast
// path; a latched RxDone is independently checked by the periodic watchdog.
import {readCompletedReception} from './rx-status.js';

const RX_DONE=0x40, VERSION=0x42, OP_MODE=0x01, IRQ_FLAGS=0x12;
const STANDBY=1, RXCONT=5;
function fault(code,message){const error=new Error(message);error.radioFault=code;return error;}

export class ReceiveLoop {
    constructor(io,frequencyMhz,{now=()=>performance.now(),maxBusyMs=3000}={}){
        this.io=io;this.frequencyMhz=frequencyMhz;this.now=now;this.maxBusyMs=maxBusyMs;
        this.operation=null;this.pending=false;this.armed=false;this.failed=false;
        this.missedInterruptStreak=0;
        this.edge=edge=>{if(edge==='rising'){this.pending=true;this.drain();}};
    }
    begin(phase){
        if(this.failed||this.operation)throw Error('Radio operation overlap');
        this.operation={phase,since:this.now()};
    }
    end(){this.operation=null;}
    fault(error){
        if(this.failed)return;
        this.failed=true;this.armed=false;this.pending=false;
        this.io.emit('adapterError',error);
    }
    async arm(){
        this.armed=false;this.pending=false;
        await this.io.setMode(STANDBY);
        this.io.monitorStop();
        await this.io.writeByte(0x0d,0);
        await this.io.mapRxDone();
        await this.io.writeByte(IRQ_FLAGS,0xff);
        this.io.monitorStart(this.edge);
        await this.io.setMode(RXCONT);
        this.armed=true;
    }
    async start(){
        this.begin('rearm');
        try{await this.arm();}finally{this.end();}
        setImmediate(()=>this.drain());
    }
    drain(){
        if(!this.pending||this.operation||!this.armed||this.failed)return;
        this.pending=false;
        void this.onEdge();
    }
    async consume(){
        // Only freeze the modem when RxDone actually exists. A stale GPIO
        // edge must not interrupt a packet that is still arriving.
        await this.io.setMode(STANDBY);
        const result=await readCompletedReception(this.io,this.frequencyMhz);
        await this.io.writeByte(IRQ_FLAGS,0xff);
        if(result.event===null){await this.io.setMode(RXCONT);return null;}
        this.armed=false;this.pending=false;
        return result;
    }
    deliver(result){
        // The application re-arms synchronously on the event. Release the
        // operation lock first and do not launch a second FIFO read.
        if(result)this.io.emit(result.event,result.packet);
        else this.drain();
    }
    async onEdge(){
        this.begin('interrupt');
        let result;
        try{
            if((await this.io.readByte(IRQ_FLAGS))&RX_DONE){
                result=await this.consume();
                if(result)this.missedInterruptStreak=0;
            }
        }catch(error){this.fault(error);return;}
        finally{this.end();}
        this.deliver(result);
    }
    async check(){
        if(this.failed)throw Error('Radio has failed');
        if(this.operation){
            if(this.now()-this.operation.since>=this.maxBusyMs)throw fault('stalled_operation','Radio operation stalled');
            return 'busy';
        }
        this.begin('health');
        let result,status='healthy';
        try{
            if(await this.io.readByte(VERSION)!==0x12)throw fault('version_readback','Radio version readback failed');
            const mode=await this.io.readByte(OP_MODE);
            // Losing LoRa mode means configuration cannot be trusted:
            // process restart performs the radio reset and full init.
            if(!(mode&0x80))throw fault('lost_lora_mode','Radio lost LoRa mode');
            const flags=await this.io.readByte(IRQ_FLAGS);
            if(flags&RX_DONE){
                const hadEdge=this.pending;
                result=await this.consume();
                if(result){
                    if(hadEdge)this.missedInterruptStreak=0;
                    else status=++this.missedInterruptStreak>=3?'interrupt_fault':'missed_interrupt';
                }
            }else if(!this.armed||(mode&7)!==RXCONT){
                await this.arm();
                if(((await this.io.readByte(OP_MODE))&0x87)!==0x85)throw fault('rearm_readback','Radio receive recovery failed');
                status='rearmed';
            }
        }finally{this.end();}
        this.deliver(result);
        return status;
    }
}
