import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { dirname } from 'node:path';
import { createHash, timingSafeEqual } from 'node:crypto';
import { UUID, HEX64, validSensorId, legacyNumber, fail } from './protocol.mjs';

const MAX_SENSORS = 4096;
const MAX_COLLECTIONS = 512;
const MAX_MANIFEST_BYTES = 480 * 1024;
const schema = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
const time = () => new Date().toISOString();
const text = (v,max=256) => typeof v==='string' && v.length>0 && v.length<=max;
const optional = (v,max=256) => v===null || text(v,max);
const slug = v=>typeof v==='string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(v);
export const hashBearer = key=>createHash('sha256').update(key,'utf8').digest('hex');

function privateDatabase(file) {
    if (file===':memory:') return;
    const dir=fs.lstatSync(dirname(file));
    if (!dir.isDirectory()||(dir.mode&0o077)!==0||dir.uid!==process.getuid())
        throw new Error('Database directory must be private and owned by the current user.');
    try {
        const fd=fs.openSync(file,'wx',0o600);fs.closeSync(fd);
    } catch(e) { if(e.code!=='EEXIST')throw e; }
    const st=fs.lstatSync(file);
    if (!st.isFile()||(st.mode&0o077)!==0||st.uid!==process.getuid())
        throw new Error('Database file must be private and owned by the current user.');
}

export class Store {
    constructor(file=':memory:',{readOnly=false}={}) {
        if(readOnly){
            if(file===':memory:')throw new Error('Read-only store requires a file.');
            const st=fs.lstatSync(file),dir=fs.lstatSync(dirname(file));
            if(!st.isFile()||!dir.isDirectory()||(st.mode&0o077)!==0||(dir.mode&0o077)!==0||
                st.uid!==process.getuid()||dir.uid!==process.getuid())throw new Error('Unsafe database path.');
            this.db=new DatabaseSync(file,{readOnly:true,timeout:0});
            try{
                this.db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=0;');
                if(this.db.prepare('PRAGMA user_version').get().user_version!==1)
                    throw new Error('Unsupported database schema.');
            }catch(e){this.db.close();throw e;}
            return;
        }
        privateDatabase(file);
        this.db=new DatabaseSync(file,{timeout:5000});
        try {
            this.db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
            const v=this.db.prepare('PRAGMA user_version').get().user_version;
            if(v!==0&&v!==1)throw new Error('Unsupported database schema.');
            this.tx(()=>{this.db.exec(schema);this.db.exec('PRAGMA user_version=1');});
        } catch(e) {this.db.close();throw e;}
    }
    close(){this.db.close();}
    tx(fn) {
        this.db.exec('BEGIN IMMEDIATE');
        try {const v=fn();this.db.exec('COMMIT');return v;}
        catch(e){try{this.db.exec('ROLLBACK');}catch{}throw e;}
    }
    get(sql,...args){return this.db.prepare(sql).get(...args);}
    all(sql,...args){return this.db.prepare(sql).all(...args);}
    run(sql,...args){return this.db.prepare(sql).run(...args);}
    version(){return this.get('SELECT manifest_version FROM network_metadata WHERE singleton=1').manifest_version;}
    bump(){this.run('UPDATE network_metadata SET manifest_version=manifest_version+1 WHERE singleton=1');}
    registerGateway(record, name='Unnamed gateway', now=time()) {
        if(!record||typeof record.gateway_id!=='string'||typeof record.key_hash!=='string'||!UUID.test(record.gateway_id)||!HEX64.test(record.key_hash)||!text(name))
            throw new Error('Invalid gateway registration.');
        this.run('INSERT INTO gateways(gateway_id,name,key_hash,status,registered_at) VALUES(?,?,?,?,?)',
            record.gateway_id,name,record.key_hash,'active',now);
    }
    setGatewayStatus(id,status) {
        if(typeof id!=='string'||!UUID.test(id)||!['active','disabled','revoked'].includes(status))throw new Error('Invalid gateway status.');
        // Revocation is permanent for an identity until an explicit rotation
        // and new registration policy is defined; disable/enable is reversible.
        const r=this.run("UPDATE gateways SET status=?,auth_epoch=auth_epoch+1 WHERE gateway_id=? AND status<>'revoked' AND status<>?",status,id,status);
        if(r.changes!==1)throw new Error('Unknown gateway, revoked identity or no status change.');
    }
    rotateGateway(id,newHash) {
        if(typeof id!=='string'||typeof newHash!=='string'||!UUID.test(id)||!HEX64.test(newHash))throw new Error('Invalid gateway digest.');
        const r=this.run("UPDATE gateways SET key_hash=?,auth_epoch=auth_epoch+1 WHERE gateway_id=? AND status<>'revoked' AND key_hash<>?",newHash,id,newHash);
        if(r.changes!==1)throw new Error('Unknown/revoked gateway or unchanged digest.');
    }
    gatewayList() {
        return this.all('SELECT gateway_id,name,status,registered_at,last_connected,last_seen,last_packet,last_serendipity,serendipity_count FROM gateways ORDER BY gateway_id');
    }
    authenticate(id,key) {
        if(typeof id!=='string'||typeof key!=='string'||!UUID.test(id)||!HEX64.test(key))return null;
        const row=this.get('SELECT key_hash,status,auth_epoch FROM gateways WHERE gateway_id=?',id);
        const actual=Buffer.from(hashBearer(key),'hex');
        const expected=row?Buffer.from(row.key_hash,'hex'):Buffer.alloc(32);
        const equal=actual.length===expected.length&&timingSafeEqual(actual,expected);
        if(!row||!equal||row.status!=='active')return null;
        return Object.freeze({gatewayId:id,epoch:row.auth_epoch});
    }
    active(session) {
        return !!this.get("SELECT 1 FROM gateways WHERE gateway_id=? AND auth_epoch=? AND status='active'",session.gatewayId,session.epoch);
    }
    assertActive(session){if(!this.active(session))fail('forbidden');}
    connected(session,now=time()) {
        const r=this.run("UPDATE gateways SET last_connected=?,last_seen=? WHERE gateway_id=? AND auth_epoch=? AND status='active'",
            now,now,session.gatewayId,session.epoch);
        return r.changes===1;
    }
    pong(session,now=time()) {
        return this.run("UPDATE gateways SET last_seen=? WHERE gateway_id=? AND auth_epoch=? AND status='active'",
            now,session.gatewayId,session.epoch).changes===1;
    }
    knownSensor(id){return !!this.get('SELECT 1 FROM sensors WHERE sensor_id=?',id);}
    sensorList(){return this.all('SELECT s.*,l.latitude,l.longitude FROM sensors s LEFT JOIN sensor_locations l USING(sensor_id) ORDER BY s.sensor_id');}
    sensorMetadata(id){return this.get('SELECT s.*,l.latitude,l.longitude FROM sensors s LEFT JOIN sensor_locations l USING(sensor_id) WHERE s.sensor_id=?',id);}
    registerSensor({id,name,hardware_revision,firmware_version,latitude,longitude},now=time()) {
        if(!validSensorId(id)||!text(name)|| (hardware_revision!==undefined&&!optional(hardware_revision)) ||
            (firmware_version!==undefined&&!optional(firmware_version)))throw new Error('Invalid sensor metadata.');
        const locationProvided=latitude!==undefined||longitude!==undefined;
        // Omission preserves the existing location; two nulls remove it.
        // Reject a partial pair, numeric strings, NaN and out-of-range values.
        if(locationProvided && !((latitude===null&&longitude===null)||
            (Number.isFinite(latitude)&&latitude>=-90&&latitude<=90&&
             Number.isFinite(longitude)&&longitude>=-180&&longitude<=180)))
            fail('invalid_message');
        return this.tx(()=>{
            const prev=this.sensorMetadata(id);
            const rev=hardware_revision===undefined?(prev?.hardware_revision??null):hardware_revision;
            const fw=firmware_version===undefined?(prev?.firmware_version??null):firmware_version;
            const lat=locationProvided?latitude:(prev?.latitude??null);
            const lon=locationProvided?longitude:(prev?.longitude??null);
            const locationChanged=lat!==(prev?.latitude??null)||lon!==(prev?.longitude??null);
            if(!prev){
                if(this.get('SELECT COUNT(*) n FROM sensors').n>=MAX_SENSORS)throw new Error('Sensor registry capacity reached.');
                this.run('INSERT INTO sensors(sensor_id,name,hardware_family,hardware_revision,firmware_version) VALUES(?,?,?,?,?)',id,name,id.split(':')[0],rev,fw);
            }else{
                this.run('UPDATE sensors SET name=?,hardware_revision=?,firmware_version=? WHERE sensor_id=?',name,rev,fw,id);
            }
            if(locationChanged){
                if(lat===null)this.run('DELETE FROM sensor_locations WHERE sensor_id=?',id);
                else this.run('INSERT INTO sensor_locations(sensor_id,latitude,longitude) VALUES(?,?,?) ON CONFLICT(sensor_id) DO UPDATE SET latitude=excluded.latitude,longitude=excluded.longitude',id,lat,lon);
            }
            if(!prev||prev.name!==name||locationChanged){this.bump();this.assertManifestSize();}
            if(fw!==(prev?.firmware_version??null))this.run('INSERT INTO sensor_firmware_history(sensor_id,observed_at,firmware_version,packet_version,decoder_profile) VALUES(?,?,?,?,?)',
                id,now,fw,prev?.packet_version??null,prev?.decoder_profile??null);
        });
    }
    registerAlias({gateway_id,group,sensor_number,sensor_id,profile='legacy-v1-1based'}) {
        if(typeof gateway_id!=='string'||!UUID.test(gateway_id)||!legacyNumber(group)||!legacyNumber(sensor_number)||
            !validSensorId(sensor_id)||!['legacy-v1-1based','legacy-v1-0based'].includes(profile))throw new Error('Invalid alias.');
        // No silent replacement of a mapping.
        this.run('INSERT INTO legacy_sensor_aliases(gateway_id,legacy_group,legacy_sensor,sensor_id,decoder_profile) VALUES(?,?,?,?,?)',
            gateway_id,group,sensor_number,sensor_id,profile);
    }
    setCollection({id,name,category,description='',parent_id=null,attribution=null,location=null,members=[]}) {
        if(!slug(id)||!text(name)||!text(category,64)||typeof description!=='string'||description.length>1024||
            !(parent_id===null||slug(parent_id))||!optional(attribution)||!optional(location)||
            !Array.isArray(members)||members.length>MAX_SENSORS||!members.every(validSensorId))
            throw new Error('Invalid collection.');
        const sorted=[...new Set(members)].sort();
        this.tx(()=>{
            if(!sorted.every(s=>this.knownSensor(s)))throw new Error('Unknown collection member.');
            for(let p=parent_id;p!==null;) {
                if(p===id)throw new Error('Collection parent cycle.');
                const row=this.get('SELECT parent_id FROM collections WHERE collection_id=?',p);
                if(!row)throw new Error('Unknown parent collection.');
                p=row.parent_id;
            }
            const old=this.get('SELECT * FROM collections WHERE collection_id=?',id);
            if(!old&&this.get('SELECT COUNT(*) n FROM collections').n>=MAX_COLLECTIONS)throw new Error('Collection capacity reached.');
            const prev=this.all('SELECT sensor_id FROM collection_members WHERE collection_id=? ORDER BY sensor_id',id).map(r=>r.sensor_id);
            if(old&&old.name===name&&old.category===category&&old.description===description&&
                old.parent_id===parent_id&&old.attribution===attribution&&old.location===location&&JSON.stringify(prev)===JSON.stringify(sorted))return;
            this.run(`INSERT INTO collections(collection_id,name,category,description,parent_id,attribution,location) VALUES(?,?,?,?,?,?,?)
                ON CONFLICT(collection_id) DO UPDATE SET name=excluded.name,category=excluded.category,description=excluded.description,
                parent_id=excluded.parent_id,attribution=excluded.attribution,location=excluded.location`,
                id,name,category,description,parent_id,attribution,location);
            this.run('DELETE FROM collection_members WHERE collection_id=?',id);
            for(const s of sorted)this.run('INSERT INTO collection_members VALUES(?,?)',id,s);
            this.bump();this.assertManifestSize();
        });
    }
    latestObservations(ids) {
        // Indexed, bounded reads on the existing read-only hub connection.
        // Expose exactly the fields already broadcast to public listeners.
        const query=this.db.prepare(`SELECT received_at,kind,chime_number,temperature,humidity,lux,voltage
            FROM sensor_readings WHERE sensor_id=? ORDER BY reading_id DESC LIMIT 1`);
        return ids.map(sensor_id=>{
            const r=query.get(sensor_id);
            return {sensor_id,observation:r?{type:'event',kind:r.kind,received_at:r.received_at,
                data:[sensor_id,r.chime_number,r.temperature,r.humidity,r.lux,r.voltage]}:null};
        });
    }
    manifestSnapshot() {
        const version=this.version(), sensors=this.all('SELECT s.sensor_id AS id,s.name,l.latitude,l.longitude FROM sensors s LEFT JOIN sensor_locations l USING(sensor_id) ORDER BY s.sensor_id');
        const collections=this.all('SELECT collection_id AS id,name,category,description,parent_id,attribution,location FROM collections ORDER BY collection_id');
        const members=this.all('SELECT collection_id,sensor_id FROM collection_members ORDER BY collection_id,sensor_id');
        const membership=new Map(collections.map(c=>[c.id,[]]));
        for(const m of members)membership.get(m.collection_id).push(m.sensor_id);
        return {type:'manifest',protocol:'2.0',version,sensors:sensors.map(s=>Object.fromEntries(Object.entries(s).filter(([,v])=>v!==null))),
            collections:collections.map(c=>({...Object.fromEntries(Object.entries(c).filter(([,v])=>v!==null)),members:membership.get(c.id)}))};
    }
    assertManifestSize() {
        if(Buffer.byteLength(JSON.stringify(this.manifestSnapshot()))>MAX_MANIFEST_BYTES)
            fail('rate_limited');
    }
    manifest() {
        // Consistent snapshot even if another process updates during discovery.
        this.db.exec('BEGIN');
        try {
            const result=this.manifestSnapshot();
            this.db.exec('COMMIT');return result;
        }catch(e){try{this.db.exec('ROLLBACK');}catch{}throw e;}
    }
    reject(session,code,now=time()) {
        return this.tx(()=>{
            if(!this.active(session))return false;
            this.run('INSERT INTO gateway_rejections(gateway_id,received_at,code) VALUES(?,?,?)',session.gatewayId,now,code);
            this.run('DELETE FROM gateway_rejections WHERE gateway_id=? AND rejection_id NOT IN (SELECT rejection_id FROM gateway_rejections WHERE gateway_id=? ORDER BY rejection_id DESC LIMIT 100)',session.gatewayId,session.gatewayId);
            return true;
        });
    }
    // Live-path authorization and identity resolution are read-only.
    // New native identities may be audible before their manifest registration.
    resolveIngress(session,decoded) {
        this.assertActive(session);
        const gateway=session.gatewayId;
        const e={...decoded};
        if(e.kind==='serendipity')return e;
        if(e.legacy){
            const alias=this.get('SELECT sensor_id,decoder_profile FROM legacy_sensor_aliases WHERE gateway_id=? AND legacy_group=? AND legacy_sensor=?',gateway,e.group,e.sensorNumber);
            if(!alias)fail('unresolved_legacy');
            e.sensorId=alias.sensor_id;e.profile=alias.decoder_profile;
            if(e.profile==='legacy-v1-0based')e.switch++;
            if(e.switch<1||e.switch>6)fail('invalid_packet');
        }
        const prev=this.get('SELECT firmware_version FROM sensors WHERE sensor_id=?',e.sensorId);
        if(!prev&&e.legacy)fail('unresolved_legacy');
        e.firmwareVersion=prev?.firmware_version??null;
        return e;
    }
    // Called inside a writer transaction. Authorization and alias resolution
    // already happened at acceptance; a later revocation must not retroactively
    // change the identity of a broadcast observation.
    persistAccepted(session,e,raw,now) {
        const gateway=session.gatewayId;
        if(e.kind==='serendipity'){
            this.run('UPDATE gateways SET last_seen=?,last_serendipity=?,serendipity_count=serendipity_count+1 WHERE gateway_id=?',now,now,gateway);
            this.run('INSERT INTO gateway_serendipity(gateway_id,received_at,rssi,snr) VALUES(?,?,?,?)',gateway,now,e.rssi,e.snr);
            this.run('DELETE FROM gateway_serendipity WHERE gateway_id=? AND event_id NOT IN (SELECT event_id FROM gateway_serendipity WHERE gateway_id=? ORDER BY event_id DESC LIMIT 100)',gateway,gateway);
            return e;
        }
        let prev=this.get('SELECT * FROM sensors WHERE sensor_id=?',e.sensorId);
        if(!prev){
            if(e.legacy)fail('unresolved_legacy');
            if(this.get('SELECT COUNT(*) n FROM sensors').n>=MAX_SENSORS)fail('rate_limited');
            this.run('INSERT INTO sensors(sensor_id,name,hardware_family) VALUES(?,?,?)',
                e.sensorId,'Unassigned '+e.sensorId,'nrf52840');
            this.bump();this.assertManifestSize();
            prev=this.get('SELECT * FROM sensors WHERE sensor_id=?',e.sensorId);
        }
        if(prev.packet_version!==e.packetVersion||prev.decoder_profile!==e.profile)
            this.run('INSERT INTO sensor_firmware_history(sensor_id,observed_at,firmware_version,packet_version,decoder_profile) VALUES(?,?,?,?,?)',
                e.sensorId,now,e.firmwareVersion,e.packetVersion,e.profile);
        this.run(`UPDATE sensors SET first_seen=COALESCE(first_seen,?),last_seen=?,
            last_wind=CASE WHEN ?='wind' THEN ? ELSE last_wind END,
            last_heartbeat=CASE WHEN ?='heartbeat' THEN ? ELSE last_heartbeat END,
            last_gateway_id=?,packet_version=?,decoder_profile=?,total_readings=total_readings+1 WHERE sensor_id=?`,
            now,now,e.kind,now,e.kind,now,gateway,e.packetVersion,e.profile,e.sensorId);
        this.run('UPDATE gateways SET last_seen=?,last_packet=? WHERE gateway_id=?',now,now,gateway);
        this.run(`INSERT INTO sensor_gateways(sensor_id,gateway_id,first_seen,last_seen,last_rssi,last_snr) VALUES(?,?,?,?,?,?)
            ON CONFLICT(sensor_id,gateway_id) DO UPDATE SET last_seen=excluded.last_seen,packet_count=packet_count+1,
            last_rssi=excluded.last_rssi,last_snr=excluded.last_snr`,e.sensorId,gateway,now,now,e.rssi,e.snr);
        this.run(`INSERT INTO sensor_readings(sensor_id,gateway_id,received_at,kind,chime_number,temperature,humidity,lux,voltage,raw_json,firmware_version,packet_version,decoder_profile,rssi,snr)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,e.sensorId,gateway,now,e.kind,e.switch,e.temperature,e.humidity,e.lux,e.voltage,
            raw,e.firmwareVersion,e.packetVersion,e.profile,e.rssi,e.snr);
        this.run('DELETE FROM sensor_readings WHERE sensor_id=? AND reading_id NOT IN (SELECT reading_id FROM sensor_readings WHERE sensor_id=? ORDER BY reading_id DESC LIMIT 100)',e.sensorId,e.sensorId);
        return e;
    }
    // Synchronous reference helper for maintenance and tests, not the live hub.
    ingest(session,decoded,raw,now=time()) {
        return this.tx(()=>{
            const e=this.resolveIngress(session,decoded);
            return this.persistAccepted(session,e,raw,now);
        });
    }
    persistBatch(items) {
        return this.tx(()=>{
            let written=0,failed=0;const failedIndices=[];
            for(const [index,item] of items.entries()){
                this.db.exec('SAVEPOINT item');
                try{
                    const id=item.session.gatewayId;
                    switch(item.kind){
                    case 'observation':this.persistAccepted(item.session,item.event,item.raw,item.at);break;
                    case 'connected':
                        this.run('UPDATE gateways SET last_connected=?,last_seen=? WHERE gateway_id=?',item.at,item.at,id);break;
                    case 'pong':
                        this.run('UPDATE gateways SET last_seen=? WHERE gateway_id=?',item.at,id);break;
                    case 'reject':
                        this.run('INSERT INTO gateway_rejections(gateway_id,received_at,code) VALUES(?,?,?)',id,item.at,item.code);
                        this.run('DELETE FROM gateway_rejections WHERE gateway_id=? AND rejection_id NOT IN (SELECT rejection_id FROM gateway_rejections WHERE gateway_id=? ORDER BY rejection_id DESC LIMIT 100)',id,id);
                        break;
                    default:throw new Error('Unknown persistence item.');
                    }
                    this.db.exec('RELEASE item');written++;
                }catch{
                    // Isolate a malformed or capacity-rejected record. Any
                    // transaction-wide fault is reported by the outer worker.
                    this.db.exec('ROLLBACK TO item; RELEASE item');failed++;failedIndices.push(index);
                }
            }
            return {written,failed,failedIndices};
        });
    }
    history(id) {return this.all('SELECT * FROM sensor_readings WHERE sensor_id=? ORDER BY reading_id DESC',id);}
    diagnostics(id) {
        return {gateway:this.gatewayList().find(g=>g.gateway_id===id)??null,
            links:this.all('SELECT * FROM sensor_gateways WHERE gateway_id=? ORDER BY sensor_id',id),
            serendipity:this.all('SELECT * FROM gateway_serendipity WHERE gateway_id=? ORDER BY event_id DESC',id),
            rejections:this.all('SELECT * FROM gateway_rejections WHERE gateway_id=? ORDER BY rejection_id DESC',id)};
    }
}
