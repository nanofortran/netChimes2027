import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { Store, hashBearer } from '../store.mjs';
import { DatabaseSync } from 'node:sqlite';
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

test('canonical ID, independent writers, wind and heartbeat preserve metadata and one registry row',t=>{
    const dir=fs.mkdtempSync(join(os.tmpdir(),'nc-identity-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const file=join(dir,'db.sqlite'),a=new Store(file),b=new Store(file);
    t.after(()=>{a.close();b.close();});
    const g=gateway(a),g2=gateway(b);
    a.registerSensor({id:' NRF52840:0123456789ABCDEF ',name:'Prototype sensor',
        hardware_revision:'rev A',firmware_version:'v2',latitude:42,longitude:-78});
    a.setCollection({id:'prototype',name:'Prototype',category:'site',members:[sensor]});
    const v=a.version();
    // Both ingress paths may resolve before the background persistence writes.
    const e1=a.resolveIngress(g.session,decodeIngress(wind));
    const e2=b.resolveIngress(g2.session,decodeIngress(heart));
    assert.equal(a.persistBatch([{kind:'observation',session:g.session,event:e1,raw:JSON.stringify(wind),at:instant(1)}]).written,1);
    assert.equal(b.persistBatch([{kind:'observation',session:g2.session,event:e2,raw:JSON.stringify(heart),at:instant(2)}]).written,1);
    assert.equal(a.sensorList().length,1);assert.equal(a.version(),v);
    const row=a.sensorMetadata(sensor);
    assert.equal(row.name,'Prototype sensor');assert.equal(row.hardware_revision,'rev A');
    assert.equal(row.firmware_version,'v2');assert.equal(row.latitude,42);
    assert.equal(row.total_readings,2);assert.equal(row.last_heartbeat,instant(2));
    assert.deepEqual(a.manifest().collections[0].members,[sensor]);
    assert.throws(()=>a.run('INSERT INTO sensors(sensor_id,name,hardware_family) VALUES(?,?,?)',sensor,'duplicate','nrf52840'));
    for(const invalid of ['NRF52840:0123456789ABCDEF','nrf52840:0123456789ABCDEF',' '+sensor,sensor+'\t',null])
        assert.throws(()=>a.run('INSERT INTO sensors(sensor_id,name,hardware_family) VALUES(?,?,?)',invalid,'duplicate','nrf52840'));
    assert.throws(()=>a.run('UPDATE sensors SET sensor_id=? WHERE sensor_id=?','legacy:new',sensor));
});

test('v1 migration merges equivalent native IDs, archives original rows, preserves relations and is idempotent',t=>{
    const dir=fs.mkdtempSync(join(os.tmpdir(),'nc-migrate-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const file=join(dir,'db.sqlite');let s=new Store(file);
    const g=gateway(s),g2=gateway(s);
    const variant=' NRF52840:0123456789ABCDEF ';
    for(let i=0;i<70;i++)send(s,g,wind,instant(i));
    s.setCollection({id:'a',name:'A',category:'site',members:[sensor]});
    s.setCollection({id:'b',name:'B',category:'site',members:[]});
    // Build a historical v1 state using its permissive TEXT primary key.
    s.db.exec('DROP TRIGGER sensor_native_id_insert; DROP TRIGGER sensor_identity_immutable; DROP TABLE sensor_identity_archive; PRAGMA user_version=1');
    s.run(`INSERT INTO sensors(sensor_id,name,hardware_family,hardware_revision,firmware_version,
        first_seen,last_seen,last_heartbeat,last_gateway_id,packet_version,decoder_profile,total_readings)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,variant,'Prototype sensor','nrf52840','rev A','v2',
        instant(0),instant(139),instant(139),g2.id,2,'compact-v2',70);
    s.run('INSERT INTO sensor_locations VALUES(?,?,?)',variant,42,-78);
    s.run('INSERT INTO collection_members VALUES(?,?)','a',variant);
    s.run('INSERT INTO collection_members VALUES(?,?)','b',variant);
    s.run('INSERT INTO legacy_sensor_aliases VALUES(?,?,?,?,?)',g.id,1,2,variant,'legacy-v1-1based');
    s.run('INSERT INTO sensor_firmware_history(sensor_id,observed_at,firmware_version) VALUES(?,?,?)',variant,instant(70),'v2');
    s.run('INSERT INTO sensor_gateways VALUES(?,?,?,?,?,?,?)',variant,g.id,instant(70),instant(138),35,-50,4);
    s.run('INSERT INTO sensor_gateways VALUES(?,?,?,?,?,?,?)',variant,g2.id,instant(71),instant(139),35,-60,5);
    for(let i=70;i<140;i++)s.run(`INSERT INTO sensor_readings(sensor_id,gateway_id,received_at,kind,temperature,humidity,lux,voltage,raw_json)
        VALUES(?,?,?,?,?,?,?,?,?)`,variant,i%2?g2.id:g.id,instant(i),'heartbeat',1,2,3,4,'{}');
    const v=s.version();s.close();
    s=new Store(file);
    assert.equal(s.get('PRAGMA user_version').user_version,2);
    assert.equal(s.sensorList().length,1);assert.equal(s.version(),v+1);
    const r=s.sensorMetadata(sensor);
    assert.equal(r.name,'Prototype sensor');assert.equal(r.hardware_revision,'rev A');
    assert.equal(r.firmware_version,'v2');assert.equal(r.latitude,42);assert.equal(r.total_readings,140);
    assert.equal(r.first_seen,instant(0));assert.equal(r.last_seen,instant(139));
    assert.equal(r.last_wind,instant(69));assert.equal(r.last_heartbeat,instant(139));
    assert.equal(r.last_gateway_id,g2.id);assert.equal(s.history(sensor).length,100);
    assert.equal(s.history(sensor).at(-1).received_at,instant(40));
    assert.deepEqual(s.manifest().collections.map(c=>c.members),[[sensor],[sensor]]);
    assert.equal(s.get('SELECT sensor_id FROM legacy_sensor_aliases').sensor_id,sensor);
    assert.equal(s.get('SELECT COUNT(*) n FROM sensor_firmware_history').n,2);
    assert.equal(s.diagnostics(g.id).links[0].packet_count,105);
    assert.equal(s.diagnostics(g.id).links[0].last_rssi,-50);
    assert.equal(s.diagnostics(g2.id).links[0].packet_count,35);
    const archive=JSON.parse(s.get('SELECT snapshot_json FROM sensor_identity_archive').snapshot_json);
    assert.equal(archive.sensors.length,2);assert.equal(archive.sensor_readings.length,140);
    assert.equal(s.all('PRAGMA foreign_key_check').length,0);
    s.close();s=new Store(file);t.after(()=>s.close());
    assert.equal(s.version(),v+1);assert.equal(s.history(sensor).length,100);
    assert.equal(s.get('SELECT COUNT(*) n FROM sensor_identity_archive').n,1);
});

test('migration does not collapse case-sensitive non-native IDs',t=>{
    const s=new Store();t.after(()=>s.close());
    s.registerSensor({id:'legacy:AbC',name:'A'});
    s.registerSensor({id:'legacy:abc',name:'B'});
    assert.equal(s.sensorList().length,2);
});


test('unsupported literal duplicate schema fails closed and leaves original records unchanged',t=>{
    const dir=fs.mkdtempSync(join(os.tmpdir(),'nc-drift-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const file=join(dir,'db.sqlite'),raw=new DatabaseSync(file);
    fs.chmodSync(file,0o600);
    raw.exec('CREATE TABLE sensors(sensor_id TEXT,name TEXT,hardware_family TEXT); PRAGMA user_version=1');
    raw.prepare('INSERT INTO sensors VALUES(?,?,?)').run(sensor,'Prototype','nrf52840');
    raw.prepare('INSERT INTO sensors VALUES(?,?,?)').run(sensor,'Unassigned','nrf52840');
    raw.close();
    assert.throws(()=>new Store(file),/Unexpected sensor primary key/);
    const check=new DatabaseSync(file,{readOnly:true});t.after(()=>check.close());
    assert.equal(check.prepare('PRAGMA user_version').get().user_version,1);
    assert.equal(check.prepare('SELECT COUNT(*) n FROM sensors').get().n,2);
    assert.equal(check.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='sensor_identity_archive'").get().n,0);
});

test('migration rolls back all changes if a dependent record violates foreign keys',t=>{
    const dir=fs.mkdtempSync(join(os.tmpdir(),'nc-migration-rollback-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const file=join(dir,'db.sqlite'),s=new Store(file);
    s.registerSensor({id:sensor,name:'Prototype'});
    s.db.exec('DROP TRIGGER sensor_native_id_insert; DROP TRIGGER sensor_identity_immutable; DROP TABLE sensor_identity_archive; PRAGMA user_version=1; PRAGMA foreign_keys=OFF;');
    s.run('INSERT INTO sensors(sensor_id,name,hardware_family) VALUES(?,?,?)',sensor.toUpperCase(),'Unassigned','nrf52840');
    s.run('INSERT INTO sensor_locations VALUES(?,?,?)','legacy:missing',42,-78);
    const v=s.version();s.close();
    assert.throws(()=>new Store(file),/foreign-key check/);
    const check=new DatabaseSync(file,{readOnly:true});t.after(()=>check.close());
    assert.equal(check.prepare('PRAGMA user_version').get().user_version,1);
    assert.equal(check.prepare('SELECT COUNT(*) n FROM sensors').get().n,2);
    assert.equal(check.prepare('SELECT manifest_version FROM network_metadata').get().manifest_version,v);
    assert.equal(check.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='sensor_identity_archive'").get().n,0);
});
