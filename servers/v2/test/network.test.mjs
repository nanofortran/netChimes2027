import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawnSync} from 'node:child_process';
import {randomUUID,randomBytes} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {Store,hashBearer} from '../store.mjs';
import {createNetwork} from '../network.mjs';
import {SUBPROTOCOL} from '../protocol.mjs';

let ws;
try{ws=await import('ws');}catch(e){if(e.code!=='ERR_MODULE_NOT_FOUND')throw e;}
const openssl=spawnSync('openssl',['version'],{encoding:'utf8'}).status===0;

test('real TLS and WebSocket integration: upgrade, gateway, public listener, revoke',
    {skip:!ws?'ws dependency not installed':!openssl?'openssl unavailable':false,timeout:15000},
    async t=>{
    const dir=fs.mkdtempSync(join(os.tmpdir(),'netchimes-tls-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const certPath=join(dir,'cert.pem'),keyPath=join(dir,'key.pem');
    const gen=spawnSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes',
        '-keyout',keyPath,'-out',certPath,'-days','1','-subj','/CN=localhost',
        '-addext','subjectAltName=IP:127.0.0.1'],{stdio:'ignore'});
    assert.equal(gen.status,0);
    const cert=fs.readFileSync(certPath),key=fs.readFileSync(keyPath);
    const store=new Store();
    const gid=randomUUID(),bearer=randomBytes(32).toString('hex');
    store.registerGateway({gateway_id:gid,key_hash:hashBearer(bearer)});
    const net=createNetwork(store,{WebSocketServer:ws.WebSocketServer,tls:{cert,key}});
    const clients=[];
    t.after(async()=>{for(const c of clients)c.terminate();await net.close();store.close();});
    net.server.listen(0,'127.0.0.1'); await once(net.server,'listening');
    const url='wss://127.0.0.1:'+net.server.address().port+'/';
    function connect(protocols=[SUBPROTOCOL],options={ca:cert}){
        const sock=new ws.WebSocket(url,protocols,options);
        clients.push(sock);sock.on('error',()=>{});
        return sock;
    }
    const insecure=connect([SUBPROTOCOL],{}); // test failure with untrusted temporary certificate
    await new Promise(resolve=>insecure.once('close',resolve));assert.equal(insecure.readyState,3);
    const invalid=connect([SUBPROTOCOL],{ca:cert,headers:{'X-Gateway-ID':gid}});
    const bad=await once(invalid,'error');assert.match(bad[0].message,/401/);
    if(invalid.readyState!==3)await new Promise(resolve=>invalid.once('close',resolve));
    const wrong=connect(['other'],{ca:cert});
    const denied=await once(wrong,'error');assert.match(denied[0].message,/400/);
    const listener=connect(),pub=connect([SUBPROTOCOL],{ca:cert,headers:{
        Authorization:'Bearer '+bearer,'X-Gateway-ID':gid
    }});
    const events=[];listener.on('message',d=>events.push(JSON.parse(d)));
    await Promise.all([once(listener,'open'),once(pub,'open')]);
    assert.equal(pub.protocol,SUBPROTOCOL);
    let next=once(listener,'message');
    listener.send(JSON.stringify({type:'subscribe',mode:'set',sensors:['*'],channels:['wind','heartbeat']}));
    await next;
    pub.send('{"w":["0123456789abcdef",2,3,9.2,79,97.22,0]}');
    for(let i=0;i<100&&!events.some(e=>e.type==='event');i++)
        await new Promise(r=>setTimeout(r,10));
    assert.ok(events.some(e=>e.type==='event'&&e.data[0]==='nrf52840:0123456789abcdef'));
    assert.equal(store.history('nrf52840:0123456789abcdef').length,1);
    next=once(listener,'message');listener.send('{"s":1}');
    assert.equal(JSON.parse((await next)[0]).code,'forbidden');
    store.setGatewayStatus(gid,'revoked');
    next=once(pub,'close');pub.send('{"h":["0123456789abcdef",2,9.2,79,97.22,0]}');
    await next;
    assert.equal(store.history('nrf52840:0123456789abcdef').length,1);
});
