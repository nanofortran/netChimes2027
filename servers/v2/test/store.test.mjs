import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { Store, hashBearer } from '../store.mjs';
import { decodeIngress } from '../protocol.mjs';

function gateway(s){
    const id=randomUUID(),key=randomBytes(32).toString('hex');
    s.registerGateway({gateway_id:id,key_hash:hashBearer(key)});
    return {id,key,session:s.authenticate(id,key)};
}
const sensor='nrf52840:0123456789abcdef';
const wind={w:['0123456789abcdef',2,3,9.2,79,97.22,0]};
const heart={h:['0123456789abcdef',2,9.2,79,97.22,0]};
const send=(s,g,v,now)=>s.ingest(g.session,decodeIngress(v),JSON.stringify(v),now);
const instant=n=>new Date(Date.UTC(2026,11,21,0,0,n)).toISOString();
test('gateway credentials, uniqueness, rotation and active revocation',t=>{
    const s=new Store();t.after(()=>s.close());const g=gateway(s);
    assert.ok(g.session);assert.equal(s.authenticate(g.id,randomBytes(32).toString('hex')),null);
    assert.throws(()=>s.registerGateway({gateway_id:g.id,key_hash:hashBearer(g.key)}));
    assert.throws(()=>s.registerGateway({gateway_id:randomUUID(),key_hash:hashBearer(g.key)}));
    assert.equal(s.gatewayList()[0].key_hash,undefined);
    s.setGatewayStatus(g.id,'disabled');assert.equal(s.active(g.session),false);
    assert.equal(s.authenticate(g.id,g.key),null);
    s.setGatewayStatus(g.id,'active');assert.equal(s.active(g.session),false);
    const fresh=s.authenticate(g.id,g.key);assert.ok(fresh);
    const next=randomBytes(32).toString('hex');
    s.rotateGateway(g.id,hashBearer(next));
    assert.equal(s.active(fresh),false);assert.equal(s.authenticate(g.id,g.key),null);
    const rotated=s.authenticate(g.id,next);assert.ok(rotated);
    s.setGatewayStatus(g.id,'revoked');assert.throws(()=>s.setGatewayStatus(g.id,'active'));
    assert.throws(()=>s.ingest(rotated,decodeIngress(wind),JSON.stringify(wind)),{code:'forbidden'});
});
test('rolling 100 combined readings, persistent identities, private radio metrics and records survive restart',t=>{
    const dir=fs.mkdtempSync(join(os.tmpdir(),'netchimes-db-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const file=join(dir,'data.sqlite');let s=new Store(file);
    const g=gateway(s),g2=gateway(s),initial=s.version();
    for(let i=0;i<110;i++)send(s,i%2?g:g2,i%2?heart:{...wind,r:[-91,7.5]},instant(i));
    assert.equal(s.version(),initial+1);
    assert.equal(s.history(sensor).length,100);
    assert.equal(s.history(sensor).at(-1).received_at,instant(10));
    const state=s.sensorList()[0];
    assert.equal(state.total_readings,110);assert.equal(state.last_wind,instant(108));
    assert.equal(state.last_heartbeat,instant(109));assert.equal(state.last_seen,instant(109));
    assert.equal(state.packet_version,2);assert.equal(state.firmware_version,null);
    assert.equal(s.diagnostics(g2.id).links[0].packet_count,55);
    assert.equal(s.diagnostics(g2.id).links[0].last_rssi,-91);
    assert.equal(s.get('SELECT COUNT(*) n FROM sensor_firmware_history').n,1);
    const preSerendipity=s.gatewayList().find(x=>x.gateway_id===g.id).last_packet;
    for(let i=0;i<105;i++)send(s,g,{s:1},instant(200+i));
    assert.equal(s.history(sensor).length,100);
    assert.equal(s.diagnostics(g.id).serendipity.length,100);
    assert.equal(s.diagnostics(g.id).gateway.serendipity_count,105);
    assert.equal(s.diagnostics(g.id).gateway.last_packet,preSerendipity);
    const rev=s.version();s.close();
    s=new Store(file);t.after(()=>s.close());
    assert.equal(s.version(),rev);assert.equal(s.history(sensor).length,100);
    assert.equal(s.sensorList()[0].total_readings,110);assert.equal(s.diagnostics(g.id).serendipity.length,100);
    assert.ok(s.authenticate(g.id,g.key));assert.equal(fs.statSync(file).mode&0o777,0o600);
});
test('explicit gateway-scoped legacy mapping only; switch profiles do not guess',t=>{
    const s=new Store();t.after(()=>s.close());const g=gateway(s),g2=gateway(s);
    const v={data:[1,0,1,9.2,79,97.22,0]};
    assert.throws(()=>send(s,g,v,instant(1)),{code:'unresolved_legacy'});
    assert.equal(s.sensorList().length,0);
    s.registerSensor({id:sensor,name:'Example sensor',firmware_version:'test-release'});
    s.registerAlias({gateway_id:g.id,group:1,sensor_number:1,sensor_id:sensor,profile:'legacy-v1-0based'});
    assert.throws(()=>s.registerAlias({gateway_id:g.id,group:1,sensor_number:1,sensor_id:sensor}));
    assert.equal(send(s,g,v,instant(2)).switch,1);
    assert.throws(()=>send(s,g2,v,instant(2)),{code:'unresolved_legacy'});
    assert.throws(()=>send(s,g,{data:[1,6,1,9.2,79,97.22,0]},instant(2)),{code:'invalid_packet'});
    assert.equal(s.history(sensor)[0].firmware_version,'test-release');
    assert.equal(s.sensorList()[0].packet_version,null);
    send(s,g,wind,instant(3));
    assert.equal(s.sensorList()[0].packet_version,2);
    assert.equal(s.sensorList()[0].firmware_version,'test-release');
});
test('manifest versions public metadata only; membership overlap and private fields',t=>{
    const s=new Store();t.after(()=>s.close());const g=gateway(s);
    s.registerSensor({id:sensor,name:'Named',firmware_version:'private-release'});
    const v=s.version();
    s.registerSensor({id:sensor,name:'Named',firmware_version:'other-private-release'});
    send(s,g,wind,instant(1));assert.equal(s.version(),v);
    s.setCollection({id:'a',name:'A',category:'place',members:[sensor]});
    s.setCollection({id:'b',name:'B',category:'installation',parent_id:'a',members:[sensor]});
    assert.equal(s.version(),v+2);
    s.setCollection({id:'b',name:'B',category:'installation',parent_id:'a',members:[sensor,sensor]});
    assert.equal(s.version(),v+2);
    assert.throws(()=>s.setCollection({id:'a',name:'A',category:'place',parent_id:'b',members:[]}));
    assert.throws(()=>s.setCollection({id:'b',name:'B',category:'place',members:['legacy:unknown']}));
    const m=s.manifest();assert.equal(m.collections.length,2);
    assert.deepEqual(m.collections.map(c=>c.members),[[sensor],[sensor]]);
    assert.deepEqual(m.sensors,[{id:sensor,name:'Named'}]);
    assert.ok(!JSON.stringify(m).includes('private-release'));
    assert.ok(!JSON.stringify(m).includes(g.id));
});
test('transaction rolls back sensor registration, history and manifest if reading insert fails',t=>{
    const s=new Store();t.after(()=>s.close());const g=gateway(s),v=s.version();
    s.db.exec("CREATE TRIGGER reject_insert BEFORE INSERT ON sensor_readings BEGIN SELECT RAISE(ABORT,'test'); END");
    assert.throws(()=>send(s,g,wind,instant(1)));
    assert.equal(s.sensorList().length,0);assert.equal(s.version(),v);
    assert.equal(s.gatewayList()[0].last_packet,null);
    assert.equal(s.get('SELECT COUNT(*) n FROM sensor_firmware_history').n,0);
});
test('private rejection history and pong do not create or update sensor readings',t=>{
    const s=new Store();t.after(()=>s.close());const g=gateway(s);
    s.connected(g.session,instant(0));s.pong(g.session,instant(1));
    for(let i=0;i<105;i++)s.reject(g.session,'unresolved_legacy',instant(i+2));
    assert.equal(s.diagnostics(g.id).rejections.length,100);
    assert.equal(s.gatewayList()[0].last_seen,instant(1));
    assert.equal(s.sensorList().length,0);
});

test('optional public sensor coordinates, migration of existing data, validation and manifest revisions',t=>{
    const dir=fs.mkdtempSync(join(os.tmpdir(),'netchimes-location-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const file=join(dir,'data.sqlite');
    let s=new Store(file);
    const g=gateway(s);
    send(s,g,wind,instant(1));
    const originalVersion=s.version(),originalReading=s.history(sensor)[0];
    // Simulate the installed version-1 database before the additive table.
    s.db.exec('DROP TABLE sensor_locations');
    s.close();
    s=new Store(file);
    const live=new Store(file,{readOnly:true});
    t.after(()=>{live.close();s.close();});
    assert.equal(s.version(),originalVersion);
    assert.deepEqual(s.history(sensor)[0],originalReading);
    assert.ok(s.authenticate(g.id,g.key));
    assert.equal(s.sensorMetadata(sensor).latitude,null);
    const name=s.sensorMetadata(sensor).name;
    const lat=42.8864,lon=-78.8784;
    s.registerSensor({id:sensor,name,latitude:lat,longitude:lon});
    assert.equal(s.version(),originalVersion+1);
    assert.deepEqual(live.manifest().sensors,[{id:sensor,name,latitude:lat,longitude:lon}]);
    assert.equal(s.sensorList()[0].longitude,lon);
    // Metadata edits omitting coordinates and ordinary RF events preserve them.
    s.registerSensor({id:sensor,name,firmware_version:'private'});
    send(s,g,wind,instant(2));
    assert.equal(s.version(),originalVersion+1);
    assert.equal(live.manifest().sensors[0].latitude,lat);
    for(const values of [{latitude:1},{longitude:2},{latitude:null,longitude:0},
        {latitude:91,longitude:0},{latitude:0,longitude:-181},
        {latitude:'42.8',longitude:lon},{latitude:Infinity,longitude:0}]){
        assert.throws(()=>s.registerSensor({id:sensor,name,...values}));
        assert.equal(s.version(),originalVersion+1);
    }
    s.registerSensor({id:sensor,name,latitude:lat,longitude:lon});
    assert.equal(s.version(),originalVersion+1);
    s.registerSensor({id:sensor,name,latitude:0,longitude:0});
    assert.equal(s.version(),originalVersion+2);
    assert.deepEqual(live.manifest().sensors[0],{id:sensor,name,latitude:0,longitude:0});
    s.registerSensor({id:sensor,name,latitude:null,longitude:null});
    assert.equal(s.version(),originalVersion+3);
    assert.deepEqual(live.manifest().sensors,[{id:sensor,name}]);
    assert.equal(s.history(sensor).length,2);
});
