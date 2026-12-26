import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawnSync} from 'node:child_process';
import {randomUUID,randomBytes} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import {join} from 'node:path';
import {Store,hashBearer} from '../store.mjs';
import {BackgroundWriter} from '../persistence.mjs';
import {createNetwork} from '../network.mjs';
import {SUBPROTOCOL} from '../protocol.mjs';

let ws;
try{ws=await import('ws');}catch(e){if(e.code!=='ERR_MODULE_NOT_FOUND')throw e;}
const openssl=spawnSync('openssl',['version'],{encoding:'utf8'}).status===0;

test('real TLS and WebSocket integration: upgrade, gateway, public listener, revoke',
    {skip:!ws?'ws dependency not installed':!openssl?'openssl unavailable':false,timeout:15000},
    async t=>{
    const dir=fs.mkdtempSync(join(os.tmpdir(),'netchimes-tls-'));
    const certPath=join(dir,'cert.pem'),keyPath=join(dir,'key.pem');
    const gen=spawnSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes',
        '-keyout',keyPath,'-out',certPath,'-days','1','-subj','/CN=localhost',
        '-addext','subjectAltName=IP:127.0.0.1'],{stdio:'ignore'});
    assert.equal(gen.status,0);
    const cert=fs.readFileSync(certPath),key=fs.readFileSync(keyPath);
    const dbPath=join(dir,'data.sqlite');
    const store=new Store(dbPath);
    const gid=randomUUID(),bearer=randomBytes(32).toString('hex');
    store.registerGateway({gateway_id:gid,key_hash:hashBearer(bearer)});
    const writer=new BackgroundWriter(dbPath);await writer.start();
    const reader=new Store(dbPath,{readOnly:true});
    const net=createNetwork(reader,{WebSocketServer:ws.WebSocketServer,tls:{cert,key},writer,
        limits:{maxConnections:3,gatewayReserve:1,listenersPerIP:2}});
    const clients=[];
    t.after(async()=>{for(const c of clients)c.terminate();await net.close();await writer.close();reader.close();store.close();fs.rmSync(dir,{recursive:true,force:true});});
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
    const listener2=connect();await once(listener2,'open');
    const excess=connect();
    assert.match((await once(excess,'error'))[0].message,/429/);
    // At total capacity the authenticated installation must still be able
    // to replace its own connection without displacing the listeners.
    const oldClosed=once(pub,'close');
    const replacement=connect([SUBPROTOCOL],{ca:cert,headers:{Authorization:'Bearer '+bearer,'X-Gateway-ID':gid}});
    await once(replacement,'open');await oldClosed;
    assert.equal(net.snapshot().gateways,1);
    assert.equal(net.snapshot().listeners,2);
    assert.equal(net.snapshot().gatewayReplaced,1);
    let next=once(listener,'message');
    listener.send(JSON.stringify({type:'subscribe',mode:'set',sensors:['*'],channels:['wind','heartbeat']}));
    await next;
    replacement.send('{"w":["0123456789abcdef",2,3,9.2,79,97.22,0]}');
    for(let i=0;i<100&&!events.some(e=>e.type==='event');i++)
        await new Promise(r=>setTimeout(r,10));
    assert.ok(events.some(e=>e.type==='event'&&e.data[0]==='nrf52840:0123456789abcdef'));
    for(let i=0;i<100&&store.history('nrf52840:0123456789abcdef').length!==1;i++)
        await new Promise(r=>setTimeout(r,10));
    assert.equal(store.history('nrf52840:0123456789abcdef').length,1);
    next=once(listener,'message');listener.send('{"s":1}');
    assert.equal(JSON.parse((await next)[0]).code,'forbidden');
    store.setGatewayStatus(gid,'revoked');
    next=once(replacement,'close');replacement.send('{"h":["0123456789abcdef",2,9.2,79,97.22,0]}');
    await next;
    assert.equal(store.history('nrf52840:0123456789abcdef').length,1);
});

test('listener capacity reserves gateway slots, per-IP quotas and replacement at full capacity',async()=>{
    const {Admission,networkLimits}=await import('../network.mjs');
    const limits=networkLimits({NETCHIMES_MAX_CONNECTIONS:'4',NETCHIMES_GATEWAY_RESERVE:'2',NETCHIMES_LISTENERS_PER_IP:'1'});
    const a=new Admission(limits);
    const clients=new Map();
    const listener={role:'listener'};
    const g=id=>({role:'gateway',session:{gatewayId:id}});
    const add=(role,ip)=>{const socket={};clients.set(socket,{...role,peerIP:ip});return socket;};
    assert.equal(a.decide(listener,'a',clients).status,undefined);
    const first=add(listener,'a');
    assert.equal(a.decide(listener,'a',clients).status,429);
    assert.equal(a.decide(listener,'b',clients).status,undefined);
    add(listener,'b');
    assert.equal(a.decide(listener,'c',clients).status,503);
    assert.equal(a.decide(g('g1'),'a',clients).status,undefined);
    add(g('g1'),'a');
    assert.equal(a.decide(g('g2'),'a',clients).status,undefined);
    add(g('g2'),'a');
    assert.equal(a.decide(g('g3'),'c',clients).status,503);
    assert.deepEqual(a.decide(g('g1'),'c',clients),{replace:true});
    clients.delete(first);
    assert.equal(a.decide(listener,'a',clients).status,undefined);
    assert.equal(a.snapshot(clients).gateways,2);
    assert.throws(()=>networkLimits({NETCHIMES_MAX_CONNECTIONS:'1'}));
    assert.throws(()=>networkLimits({NETCHIMES_GATEWAY_RESERVE:'512'}));
    assert.throws(()=>networkLimits({NETCHIMES_LISTENERS_PER_IP:'0'}));
});
test('anonymous attempt flood does not exhaust gateway attempt bucket on shared NAT',async()=>{
    const {Admission}=await import('../network.mjs');
    let clock=0;
    const a=new Admission(undefined,{now:()=>clock});
    const req={rawHeaders:[]};
    const auth={rawHeaders:['Authorization','Bearer invalid']};
    for(let i=0;i<20;i++)assert.equal(a.allowAttempt(req,'shared'),true);
    assert.equal(a.allowAttempt(req,'shared'),false);
    assert.equal(a.allowAttempt(auth,'shared'),true);
    assert.equal(a.snapshot(new Map()).rateLimited,1);
    clock=121000;a.sweep();
    assert.equal(a.listenerIPs.size,0);
    assert.equal(a.gatewayIPs.size,0);
});
