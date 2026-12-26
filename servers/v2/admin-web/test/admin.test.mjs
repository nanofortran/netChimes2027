import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {request} from 'node:https';
import {AdminStore} from '../admin-store.mjs';
import {Store} from '../../store.mjs';
import {createAuth,resetAuth,loadAuth,verifyPassword,Sessions,cookieHeader} from '../auth.mjs';
import {createAdminHandler,createEnrollmentHandler,createHttps} from '../http.mjs';
const identity=()=>{const bearer=randomBytes(32).toString('hex');return {bearer,gateway_id:randomUUID(),key_hash:createHash('sha256').update(bearer).digest('hex')};};
const temp=t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nc-admin-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;};
test('invitation is secret, single-use, exact retry only; gateway authorization is shared with live process',t=>{
    const dir=temp(t),file=path.join(dir,'db.sqlite'),s=new AdminStore(file),live=new Store(file);t.after(()=>{s.close();live.close();});
    const a=identity(),b=identity(),now=Date.now(),i=s.invite({label:'Field',hours:1},now);
    assert(!JSON.stringify(s.invitations()).includes(i.invitation));
    const req={invitation:i.invitation,gateway_id:a.gateway_id,key_hash:a.key_hash,name:'Field'};
    assert.deepEqual(s.enroll(req,now),{gateway_id:a.gateway_id,already_enrolled:false});
    assert.deepEqual(s.enroll(req,now),{gateway_id:a.gateway_id,already_enrolled:true});
    assert.throws(()=>s.enroll({...req,gateway_id:b.gateway_id,key_hash:b.key_hash},now),/invitation_unavailable/);
    assert.throws(()=>s.enroll(req,now+3600000),/invitation_unavailable/);
    const session=live.authenticate(a.gateway_id,a.bearer);assert(session);
    s.gatewayStatus(a.gateway_id,'disabled');assert(!live.active(session));assert(!live.authenticate(a.gateway_id,a.bearer));
    s.gatewayStatus(a.gateway_id,'active');assert(live.authenticate(a.gateway_id,a.bearer));
    const j=s.invite({hours:1},now);s.revokeInvite(j.invitation_id,now);
    assert.throws(()=>s.enroll({...req,invitation:j.invitation},now),/invitation_unavailable/);
    const k=s.invite({hours:1},now);assert.throws(()=>s.enroll({...req,invitation:k.invitation},now),/identity_conflict/);
    assert.equal(s.enroll({...req,invitation:k.invitation,gateway_id:b.gateway_id,key_hash:b.key_hash},now).already_enrolled,false);
    assert(!JSON.stringify(s.overview()).includes(a.key_hash));
    s.sensorSet({id:'nrf52840:0123456789abcdef',name:'Chime'});
    s.aliasAdd({gateway_id:a.gateway_id,group:1,sensor_number:2,sensor_id:'nrf52840:0123456789abcdef'});
    assert.equal(s.aliases().length,1);
    s.collectionSet({id:'site',name:'Site',category:'place',members:['nrf52840:0123456789abcdef']});
    assert.equal(live.manifest().collections[0].members.length,1);
    assert.equal(s.sensorDiagnostics('nrf52840:0123456789abcdef').readings.length,0);
    s.collectionSet({id:'child',name:'Child',category:'place',parent_id:'site'});
    assert.throws(()=>s.collectionDelete('site'),/collection_has_children/);
    s.collectionDelete('child');s.collectionDelete('site');assert.equal(live.manifest().collections.length,0);
});
test('admin password is salted and hashed, session expiry and cookie flags',async t=>{
    const file=path.join(temp(t),'auth.json'),password=await createAuth(file),auth=loadAuth(file);
    assert(!fs.readFileSync(file,'utf8').includes(password));assert(await verifyPassword(auth,password));assert(!await verifyPassword(auth,'incorrect'));
    let now=1000;const sessions=new Sessions({clock:()=>now,idle:100,lifetime:250}),s=sessions.issue();
    const header=cookieHeader(s.value);assert.match(header,/Secure; HttpOnly; SameSite=Strict/);
    const a=sessions.identify(header);assert(sessions.csrfValid(a,s.csrf));assert(!sessions.csrfValid(a,'wrong'));now+=101;assert.equal(sessions.identify(header),null);
});
test('chosen passwords and atomic reset preserve permissions and reject unintended overwrite',async t=>{
    const dir=temp(t),file=path.join(dir,'auth.json');
    const original=randomBytes(24).toString('base64url'),replacement=randomBytes(24).toString('base64url');
    await assert.rejects(createAuth(file,'short'),/at least 15/);
    assert(!fs.existsSync(file));
    await assert.rejects(resetAuth(file,replacement));
    await createAuth(file,original);
    const previous=fs.readFileSync(file,'utf8');
    await assert.rejects(createAuth(file,replacement));
    await assert.rejects(resetAuth(file,'short'));
    assert.equal(fs.readFileSync(file,'utf8'),previous);
    await resetAuth(file,replacement);
    const current=loadAuth(file);
    assert.equal(fs.statSync(file).mode&0o777,0o600);
    assert.notEqual(current.salt,JSON.parse(previous).salt);
    assert(await verifyPassword(current,replacement));
    assert(!await verifyPassword(current,original));
    assert(!fs.readFileSync(file,'utf8').includes(replacement));
    assert.deepEqual(fs.readdirSync(dir),['auth.json']);
    const link=path.join(dir,'alias.json');fs.symlinkSync(file,link);
    await assert.rejects(resetAuth(link,original));
    assert(await verifyPassword(loadAuth(file),replacement));
});
test('real loopback HTTPS: login, CSRF, invitation, isolated enrollment listener',async t=>{
    const dir=temp(t),cert=path.join(dir,'cert.pem'),key=path.join(dir,'key.pem');
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1'],{stdio:'ignore'});
    const authFile=path.join(dir,'auth.json'),password=await createAuth(authFile),auth=loadAuth(authFile),s=new AdminStore(path.join(dir,'db.sqlite'));
    const tls={key:fs.readFileSync(key),cert:fs.readFileSync(cert)};let handler;
    const admin=createHttps(tls,(req,res)=>handler(req,res)),enroll=createHttps(tls,createEnrollmentHandler(s));
    t.after(()=>{admin.closeAllConnections();admin.close();enroll.closeAllConnections();enroll.close();s.close();});
    const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve('https://127.0.0.1:'+server.address().port)));
    const origin=await listen(admin),enrollmentOrigin=await listen(enroll);handler=createAdminHandler(s,{auth,origin});
    const call=(base,endpoint,body,headers={})=>new Promise((resolve,reject)=>{
        const req=request(base+endpoint,{ca:tls.cert,method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json'}),...headers}},res=>{let data='';res.on('data',v=>data+=v);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,data:res.headers['content-type']?.includes('json')?JSON.parse(data):data}));});req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));
    });
    assert.equal((await call(origin,'/')).status,200);assert.equal((await call(origin,'/api/overview')).status,401);
    assert.equal((await call(origin,'/api/login',{password},{origin:'https://wrong.invalid'})).status,403);
    const login=await call(origin,'/api/login',{password},{origin});assert.equal(login.status,200);
    const cookie=login.headers['set-cookie'][0].split(';')[0],h={origin,cookie,'X-CSRF-Token':login.data.csrf};
    assert.equal((await call(origin,'/api/overview',undefined,{cookie})).status,200);
    const sensor={id:'nrf52840:0123456789abcdef',name:'Buffalo chime',latitude:42.8864,longitude:-78.8784};
    const noCsrf=await call(origin,'/api/sensors',sensor,{origin,cookie});
    assert.equal(noCsrf.status,403);
    const saved=await call(origin,'/api/sensors',sensor,h);
    assert.ok(saved.status>=200&&saved.status<300);
    const sensorList=await call(origin,'/api/sensors',undefined,{cookie});
    assert.equal(sensorList.data[0].latitude,42.8864);
    assert.equal(sensorList.data[0].longitude,-78.8784);
    const badMetadata=[
        [{id:'Bob',name:'Bobs',hardware_revision:null,firmware_version:null},'invalid_sensor_id'],
        [{name:''},'invalid_sensor_name'],
        [{hardware_revision:42},'invalid_hardware_revision'],
        [{firmware_version:''},'invalid_firmware_version'],
        [{latitude:91},'invalid_sensor_coordinates'],
        [{longitude:'-78.8784'},'invalid_sensor_coordinates']
    ];
    for(const [patch,code] of badMetadata){
        const rejected=await call(origin,'/api/sensors',{...sensor,...patch},h);
        assert.equal(rejected.status,400);
        assert.equal(rejected.data.error,code);
    }
    assert.equal(s.sensorList().length,1);
    const rename=await call(origin,'/api/sensors',{...sensor,name:'Bobs'},h);
    assert.equal(rename.status,200);
    assert.equal(s.sensorMetadata(sensor.id).name,'Bobs');
    assert.equal(s.manifest().sensors[0].latitude,42.8864);
    const diagnostics=await call(origin,'/api/sensor-diagnostics?id='+encodeURIComponent(sensor.id),undefined,{cookie});
    assert.equal(diagnostics.data.sensor.longitude,-78.8784);
    assert.equal((await call(origin,'/api/sensors',{...sensor,latitude:null,longitude:null},h)).status,200);
    assert.equal(s.manifest().sensors[0].latitude,undefined);

    assert.equal((await call(origin,'/api/invitations',{hours:1},{origin,cookie})).status,403);
    const invitation=await call(origin,'/api/invitations',{hours:1},h);assert.equal(invitation.status,201);
    const a=identity(),record={gateway_id:a.gateway_id,key_hash:a.key_hash,invitation:invitation.data.invitation};
    assert.equal((await call(enrollmentOrigin,'/api/overview',undefined,{cookie})).status,404);
    assert.equal((await call(enrollmentOrigin,'/enroll',record)).status,200);
    assert.equal((await call(origin,'/api/logout',{},h)).status,200);
    assert.equal((await call(origin,'/api/overview',undefined,{cookie})).status,401);
});

test('administrator process refuses a non-loopback binding before opening listeners',()=>{
    assert.throws(()=>execFileSync(process.execPath,[new URL('../main.mjs',import.meta.url).pathname],{
        env:{...process.env,NETCHIMES_ADMIN_HOST:'0.0.0.0'},encoding:'utf8',stdio:['ignore','pipe','pipe']
    }),error=>error.status===1&&error.stdout.includes('unsafe_admin_bind'));
});
