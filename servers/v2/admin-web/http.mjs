import fs from 'node:fs';
import {createServer} from 'node:https';
import {Sessions,cookieHeader,verifyPassword} from './auth.mjs';
import {AdminError} from './admin-store.mjs';

const resources=new Map([
    ['/',['index.html','text/html; charset=utf-8']],
    ['/app.js',['app.js','text/javascript; charset=utf-8']],
    ['/styles.css',['styles.css','text/css; charset=utf-8']]
]);
const assets=new Map([...resources].map(([url,[file,type]])=>[url,{type,body:fs.readFileSync(new URL('./public/'+file,import.meta.url))}]));
const isObject=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const check=(v,keys)=>{if(!isObject(v)||Object.keys(v).some(k=>!keys.includes(k)))throw new AdminError('invalid_record');return v;};

function secure(res){
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
}
function json(res,status,value){
    secure(res);
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify(value));
}
function error(res,status,code){json(res,status,{error:code});}
async function body(req,max=65536){
    const type=req.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
    if(type!=='application/json')throw new AdminError('json_required',415);
    const len=req.headers['content-length'];
    if(len!==undefined&&(!/^\d+$/.test(len)||Number(len)>max))throw new AdminError('request_too_large',413);
    const chunks=[];let size=0;
    for await(const chunk of req){
        size+=chunk.length;
        if(size>max)throw new AdminError('request_too_large',413);
        chunks.push(chunk);
    }
    let v;
    try{v=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}
    catch{throw new AdminError('invalid_json');}
    if(!isObject(v))throw new AdminError('invalid_record');
    return v;
}
class Rate {
    constructor(rate,burst,clock=()=>Date.now()){
        this.rate=rate;this.burst=burst;this.clock=clock;
        this.global={tokens:burst*4,last:clock()};this.ips=new Map();
    }
    takeOne(b,rate,burst,now){
        b.tokens=Math.min(burst,b.tokens+Math.max(0,now-b.last)*rate/60000);b.last=now;
        if(b.tokens<1)return false;b.tokens--;return true;
    }
    allow(ip){
        const now=this.clock();
        if(!this.takeOne(this.global,this.rate*4,this.burst*4,now))return false;
        let b=this.ips.get(ip);
        if(!b){
            if(this.ips.size>=2048){
                for(const [k,v] of this.ips)if(now-v.last>600000)this.ips.delete(k);
                if(this.ips.size>=2048)return false;
            }
            b={tokens:this.burst,last:now};this.ips.set(ip,b);
        }
        return this.takeOne(b,this.rate,this.burst,now);
    }
}
function problem(res,e){
    if(res.destroyed||res.headersSent)return;
    if(e instanceof AdminError)error(res,e.status,e.code);
    else if(e?.code?.startsWith('ERR_SQLITE')||e?.code?.startsWith('SQLITE'))error(res,409,'database_conflict');
    else error(res,400,'operation_rejected');
}
function exactOrigin(value){
    let u;try{u=new URL(value);}catch{throw Error('Invalid admin origin.');}
    if(u.protocol!=='https:'||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw Error('Admin origin must be HTTPS.');
    return u.origin;
}
export function createAdminHandler(store,{auth,origin,sessions=new Sessions(),clock=()=>Date.now()}){
    origin=exactOrigin(origin);const host=new URL(origin).host;
    const loginLimit=new Rate(5,5,clock);
    let verifying=0;
    return async(req,res)=>{
        try{
            if(req.headers.host?.toLowerCase()!==host.toLowerCase())return error(res,400,'invalid_host');
            const u=new URL(req.url,origin);
            if(u.origin!==origin)return error(res,400,'invalid_request');
            if(req.method==='GET'&&assets.has(u.pathname)&&!u.search){
                const asset=assets.get(u.pathname);secure(res);
                res.writeHead(200,{'Content-Type':asset.type});res.end(asset.body);return;
            }
            const session=sessions.identify(req.headers.cookie);
            if(req.method==='GET'&&u.pathname==='/api/session')
                return json(res,200,session?{authenticated:true,csrf:session.csrf}:{authenticated:false});
            if(req.method==='POST'){
                if(req.headers.origin!==origin)return error(res,403,'invalid_origin');
                if(u.pathname==='/api/login'){
                    if(!loginLimit.allow(req.socket.remoteAddress??'')||verifying>=2)return error(res,429,'rate_limited');
                    const v=check(await body(req,4096),['password']);
                    if(verifying>=2)return error(res,429,'rate_limited');
                    verifying++;
                    let ok;try{ok=await verifyPassword(auth,v.password);}finally{verifying--;}
                    if(!ok)return error(res,401,'invalid_credentials');
                    sessions.revoke(session);
                    const next=sessions.issue();res.setHeader('Set-Cookie',cookieHeader(next.value));
                    return json(res,200,{authenticated:true,csrf:next.csrf});
                }
            }
            if(!u.pathname.startsWith('/api/'))return error(res,404,'not_found');
            if(!session)return error(res,401,'authentication_required');
            if(req.method==='GET'){
                switch(u.pathname){
                case '/api/overview': return json(res,200,store.overview());
                case '/api/gateways': return json(res,200,store.listGateways());
                case '/api/sensors': return json(res,200,store.sensorList());
                case '/api/collections': return json(res,200,store.manifest().collections);
                case '/api/invitations': return json(res,200,store.invitations());
                case '/api/aliases': return json(res,200,store.aliases());
                case '/api/sensor-diagnostics': return json(res,200,store.sensorDiagnostics(u.searchParams.get('id')));
                case '/api/gateway-diagnostics': return json(res,200,store.gatewayDiagnostics(u.searchParams.get('id')));
                default:return error(res,404,'not_found');
                }
            }
            if(req.method!=='POST')return error(res,405,'method_not_allowed');
            if(!sessions.csrfValid(session,req.headers['x-csrf-token']))return error(res,403,'invalid_csrf');
            if(u.pathname==='/api/logout'){
                sessions.revoke(session);res.setHeader('Set-Cookie',cookieHeader('',0));
                return json(res,200,{ok:true});
            }
            const v=await body(req);
            if(!sessions.identify(req.headers.cookie))return error(res,401,'authentication_required');
            switch(u.pathname){
            case '/api/gateways/register':store.gatewayRegister(check(v,['gateway_id','key_hash','name','site']));break;
            case '/api/gateways/status':check(v,['id','status']);store.gatewayStatus(v.id,v.status);break;
            case '/api/gateways/rotate':check(v,['id','key_hash']);store.gatewayRotate(v.id,v.key_hash);break;
            case '/api/gateways/edit':store.gatewayEdit(check(v,['id','name','site']));break;
            case '/api/invitations':return json(res,201,store.invite(check(v,['label','hours'])));
            case '/api/invitations/revoke':check(v,['id']);store.revokeInvite(v.id);break;
            case '/api/sensors':store.sensorSet(check(v,['id','name','hardware_revision','firmware_version','latitude','longitude']));break;
            case '/api/sensors/delete':
                check(v,['id','confirm']);
                if(v.confirm!==v.id||typeof v.confirm!=='string')throw new AdminError('confirmation_required');
                store.sensorDelete(v.id);break;
            case '/api/aliases':store.aliasAdd(check(v,['gateway_id','group','sensor_number','sensor_id','profile']));break;
            case '/api/collections':store.collectionSet(check(v,['id','name','category','description','parent_id','attribution','location','members']));break;
            case '/api/collections/delete':check(v,['id']);store.collectionDelete(v.id);break;
            default:return error(res,404,'not_found');
            }
            return json(res,200,{ok:true});
        }catch(e){problem(res,e);}
    };
}
export function createEnrollmentHandler(store,{clock=()=>Date.now()}={}){
    const rate=new Rate(6,6,clock);
    return async(req,res)=>{
        try{
            // This listener exposes enrollment only, never admin data/assets.
            if(req.url!=='/enroll')return error(res,404,'not_found');
            if(req.method!=='POST')return error(res,405,'method_not_allowed');
            if(!rate.allow(req.socket.remoteAddress??''))return error(res,429,'rate_limited');
            const v=check(await body(req,8192),['invitation','gateway_id','key_hash','name','site']);
            return json(res,200,store.enroll(v,clock()));
        }catch(e){problem(res,e);}
    };
}
export function createHttps(tls,handler){
    const server=createServer({...tls,minVersion:'TLSv1.2',maxHeaderSize:8192},handler);
    server.requestTimeout=10000;server.headersTimeout=5000;server.keepAliveTimeout=5000;
    server.maxConnections=64;
    server.on('clientError',(_error,socket)=>socket.destroy());
    server.on('tlsClientError',(_error,socket)=>socket.destroy());
    return server;
}
