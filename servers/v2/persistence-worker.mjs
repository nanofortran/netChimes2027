import { parentPort, workerData } from 'node:worker_threads';
import { Store } from './store.mjs';

const store=new Store(workerData.file);
parentPort.on('message',message=>{
    if(message.type!=='batch')return;
    try{
        const result=store.persistBatch(message.items);
        parentPort.postMessage({type:'done',id:message.id,...result});
    }catch{
        // Commit outcome can be uncertain on a storage failure. Do not
        // replay a batch and risk duplicating accepted observations.
        parentPort.postMessage({type:'done',id:message.id,written:0,failed:message.items.length});
    }
});
parentPort.postMessage({type:'ready'});
