import {request} from 'node:https';
import {enrollmentRecord} from './config.mjs';

export async function enrollGateway(config,{url,invitation,name,site},transport=request){
    const u=new URL(url);
    if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||u.pathname!=='/enroll')throw Error('Invalid enrollment endpoint.');
    if(typeof invitation!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(invitation))throw Error('Invalid invitation.');
    const body=JSON.stringify({...enrollmentRecord(config),invitation,...(name?{name}:{}),...(site?{site}:{})});
    return new Promise((resolve,reject)=>{
        const fail=()=>reject(Error('Enrollment rejected or unavailable.'));
        const req=transport(u,{method:'POST',rejectUnauthorized:true,headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}},res=>{
            let data='',size=0;res.on('error',fail);res.on('data',chunk=>{size+=chunk.length;if(size>8192){res.destroy();fail();}else data+=chunk.toString();});
            res.on('end',()=>{try{if(res.statusCode!==200)throw Error();const v=JSON.parse(data);if(v.gateway_id!==config.gatewayId||typeof v.already_enrolled!=='boolean')throw Error();resolve(v);}catch{fail();}});
        });
        const timeout=setTimeout(()=>{req.destroy();fail();},10000);timeout.unref();
        req.on('close',()=>clearTimeout(timeout));req.on('error',fail);req.end(body);
    });
}
