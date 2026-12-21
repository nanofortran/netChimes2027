import { Worker } from 'node:worker_threads';

export class BackgroundWriter {
    constructor(file,{
        log=()=>{}, flushMs=250, maxItems=4096, maxBytes=8*1024*1024,
        batchItems=128, batchBytes=512*1024, faultMs=15000, restartMs=2000,
        workerFactory=()=>new Worker(new URL('./persistence-worker.mjs',import.meta.url),{workerData:{file}})
    }={}){
        this.log=log;this.flushMs=flushMs;this.maxItems=maxItems;this.maxBytes=maxBytes;
        this.batchItems=batchItems;this.batchBytes=batchBytes;this.faultMs=faultMs;
        this.restartMs=restartMs;this.workerFactory=workerFactory;
        this.queue=[];this.queueBytes=0;this.inflight=null;this.worker=null;
        this.ready=false;this.accepting=false;this.started=false;this.closing=false;
        this.seq=0;this.timer=null;this.restart=null;
        this.stats={queued:0,written:0,dropped:0,failed:0,workerFaults:0,observationDrops:0,observationFailures:0};
    }
    async start(){
        if(this.started)throw new Error('Writer already started.');
        await this.spawn(true);
        this.started=true;this.accepting=true;
        this.timer=setInterval(()=>{
            if(this.inflight&&performance.now()-this.inflight.started>this.faultMs){
                this.fault(this.worker);
                return;
            }
            this.flush();
        },this.flushMs);
    }
    spawn(initial=false){
        return new Promise((resolve,reject)=>{
            let worker, settled=false;
            const settle=err=>{
                if(settled)return;
                settled=true;clearTimeout(startupTimeout);
                if(err)reject(err);else resolve();
            };
            const startupTimeout=setTimeout(()=>{
                if(worker===this.worker)this.fault(worker);
                settle(new Error('Persistence startup timed out.'));
            },this.faultMs);
            try{worker=this.workerFactory();this.worker=worker;}
            catch{settle(new Error('Persistence startup failed.'));return;}
            worker.on('message',msg=>{
                if(this.worker!==worker)return;
                if(msg.type==='ready'){
                    this.ready=true;settle();
                    if(!initial)this.flush();
                }else if(msg.type==='done'&&this.inflight?.id===msg.id){
                    const batch=this.inflight;this.inflight=null;
                    if(!Number.isSafeInteger(msg.written)||!Number.isSafeInteger(msg.failed)||
                        msg.written<0||msg.failed<0||msg.written+msg.failed!==batch.items.length){
                        this.markFailed(batch.items);this.fault(worker);return;
                    }
                    this.stats.written+=msg.written;this.stats.failed+=msg.failed;
                    // The worker returns failed indices, so count lost readings
                    // independently of rejected diagnostic/status records.
                    if(Array.isArray(msg.failedIndices)){
                        for(const i of msg.failedIndices)if(batch.items[i]?.item.kind==='observation')this.stats.observationFailures++;
                    }else if(msg.failed===batch.items.length){
                        this.stats.observationFailures+=batch.items.filter(x=>x.item.kind==='observation').length;
                    }
                    if(msg.failed)this.log('persistence_batch_partial',{failed:msg.failed});
                    if(this.closing||this.queue.length>=this.batchItems)this.flush();
                }
            });
            const bad=()=>{
                if(this.worker===worker)this.fault(worker);
                settle(new Error('Persistence worker unavailable.'));
            };
            worker.on('error',bad);worker.on('exit',bad);
        });
    }
    markFailed(items){
        this.stats.failed+=items.length;
        this.stats.observationFailures+=items.filter(x=>x.item.kind==='observation').length;
    }
    fault(worker){
        if(!worker||this.worker!==worker)return;
        this.worker=null;this.ready=false;
        if(this.inflight){this.markFailed(this.inflight.items);this.inflight=null;}
        this.stats.workerFaults++;this.log('persistence_worker_fault');
        // Never wait on worker termination from the live path.
        void worker.terminate().catch(()=>{});
        if(this.started&&!this.closing)this.scheduleRestart();
    }
    scheduleRestart(){
        if(this.restart||this.closing)return;
        this.restart=setTimeout(()=>{
            this.restart=null;
            void this.spawn().catch(()=>this.scheduleRestart());
        },this.restartMs);
    }
    drop(entry){
        this.stats.dropped++;
        if(entry.item.kind==='observation')this.stats.observationDrops++;
    }
    enqueue(item){
        const bytes=Buffer.byteLength(item.raw??'')+512;
        const entry={item,bytes};
        if(!this.accepting||bytes>this.maxBytes||bytes>this.batchBytes){this.drop(entry);return false;}
        const count=()=>this.queue.length+(this.inflight?.items.length??0);
        const size=()=>this.queueBytes+(this.inflight?.bytes??0);
        // Prefer recent history: evict the oldest not-yet-sent diagnostic
        // or reading rather than delaying live circulation.
        while(this.queue.length&&(count()>=this.maxItems||size()+bytes>this.maxBytes)){
            const old=this.queue.shift();this.queueBytes-=old.bytes;this.drop(old);
        }
        if(count()>=this.maxItems||size()+bytes>this.maxBytes){this.drop(entry);return false;}
        this.queue.push(entry);this.queueBytes+=bytes;this.stats.queued++;
        // Dispatch on the periodic timer, not during the broadcast callback.
        return true;
    }
    flush(){
        if(!this.ready||!this.worker||this.inflight||!this.queue.length)return;
        const items=[];let bytes=0;
        while(this.queue.length&&items.length<this.batchItems&&bytes+this.queue[0].bytes<=this.batchBytes){
            const entry=this.queue.shift();items.push(entry);bytes+=entry.bytes;this.queueBytes-=entry.bytes;
        }
        if(!items.length)return;
        const id=++this.seq;
        this.inflight={id,items,bytes,started:performance.now()};
        try{this.worker.postMessage({type:'batch',id,items:items.map(x=>x.item)});}
        catch{this.fault(this.worker);}
    }
    snapshot(){
        return {...this.stats,pending:this.queue.length+(this.inflight?.items.length??0),
            pendingBytes:this.queueBytes+(this.inflight?.bytes??0),workerReady:this.ready};
    }
    async close({timeoutMs=5000}={}){
        this.accepting=false;this.closing=true;clearInterval(this.timer);clearTimeout(this.restart);
        const deadline=performance.now()+timeoutMs;
        while((this.queue.length||this.inflight)&&this.ready&&performance.now()<deadline){
            this.flush();
            await new Promise(resolve=>setTimeout(resolve,10));
        }
        if(this.inflight){this.markFailed(this.inflight.items);this.inflight=null;}
        for(const entry of this.queue)this.drop(entry);
        this.queue=[];this.queueBytes=0;
        const worker=this.worker;this.worker=null;this.ready=false;
        if(worker)await worker.terminate().catch(()=>{});
        return this.snapshot();
    }
}
