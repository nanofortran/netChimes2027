import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { dirname } from 'node:path';
import { createHash, timingSafeEqual } from 'node:crypto';
import { UUID, HEX64, validSensorId, legacyNumber, fail, HISTORY_CHANNELS, MAX_HISTORY_SENSORS, MAX_HISTORY_LIMIT } from './protocol.mjs';

const MAX_SENSORS = 4096;
const MAX_COLLECTIONS = 512;
const MAX_MANIFEST_BYTES = 480 * 1024;
const schema = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
const time = () => new Date().toISOString();
// Only nRF hardware IDs have case-insensitive hexadecimal identity. Other
// namespaces (including legacy aliases) may contain case-sensitive identifiers.
export function canonicalSensorId(id) {
    if(typeof id!=='string')return id;
    const native=id.trim().match(/^nrf52840:([0-9a-f]{16})$/i);
    return native?'nrf52840:'+native[1].toLowerCase():id;
}
const isAssigned=r=>!['','unassigned','unassigned sensor',('Unassigned '+r.sensor_id).trim().toLowerCase()].includes(r.name.trim().toLowerCase());
const earliest=values=>values.filter(v=>v!==null).sort()[0]??null;
const latest=values=>values.filter(v=>v!==null).sort().at(-1)??null;
const sensorChildren=['sensor_locations','sensor_firmware_history','legacy_sensor_aliases',
    'collection_members','sensor_gateways','sensor_readings'];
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
                if(this.db.prepare('PRAGMA user_version').get().user_version!==2)
                    throw new Error('Unsupported database schema.');
            }catch(e){this.db.close();throw e;}
            return;
        }
        privateDatabase(file);
        this.db=new DatabaseSync(file,{timeout:5000});
        try {
            this.db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
            this.tx(()=>{
                const v=this.get('PRAGMA user_version').user_version;
                if(![0,1,2].includes(v))throw new Error('Unsupported database schema.');
                this.db.exec(schema);
                // Fail closed on unsupported schema drift, rather than guessing
                // how duplicate literal keys or orphaned children should be repaired.
                const pk=this.all('PRAGMA table_info(sensors)').filter(c=>c.pk);
                if(pk.length!==1||pk[0].name!=='sensor_id')
                    throw new Error('Unexpected sensor primary key; inspect database before migration.');
                if(v<2){
                    this.migrateSensorIdentities();
                    this.db.exec('PRAGMA user_version=2');
                }
            });
        } catch(e) {this.db.close();throw e;}
    }
    // Run under the initialization write transaction. Keep a private snapshot
    // of each changed group, including history beyond the rolling live limit.
    migrateSensorIdentities(){
        this.db.exec(`CREATE TABLE IF NOT EXISTS sensor_identity_archive (
            canonical_id TEXT PRIMARY KEY, migrated_at TEXT NOT NULL, snapshot_json TEXT NOT NULL
        )`);
        const groups=new Map();
        for(const row of this.all('SELECT * FROM sensors ORDER BY sensor_id')){
            const id=canonicalSensorId(row.sensor_id);
            if(!validSensorId(id))throw new Error('Invalid stored sensor identity; inspect database before migration.');
            if(!groups.has(id))groups.set(id,[]);
            groups.get(id).push(row);
        }
        let changed=false;
        for(const [id,rows] of groups){
            if(rows.length===1&&rows[0].sensor_id===id)continue;
            changed=true;
            const ids=rows.map(r=>r.sensor_id);
            const records={sensors:rows};
            for(const table of sensorChildren)
                records[table]=ids.flatMap(old=>this.all(`SELECT * FROM ${table} WHERE sensor_id=?`,old));
            this.run('INSERT INTO sensor_identity_archive VALUES(?,?,?)',id,time(),JSON.stringify(records));
            // Prefer named administrative metadata, then canonical spelling.
            const ranked=[...rows].sort((a,b)=>Number(isAssigned(b))-Number(isAssigned(a))||
                Number(b.sensor_id===id)-Number(a.sensor_id===id));
            const preferred=ranked[0];
            const field=k=>ranked.find(r=>r[k]!==null)?.[k]??null;
            const observed=[...rows].sort((a,b)=>(b.last_seen??'').localeCompare(a.last_seen??''))[0];
            this.run(`INSERT INTO sensors(sensor_id,name,hardware_family) VALUES(?,?,?)
                ON CONFLICT(sensor_id) DO NOTHING`,id,preferred.name,preferred.hardware_family);
            this.run(`UPDATE sensors SET name=?,hardware_family=?,hardware_revision=?,firmware_version=?,
                packet_version=?,decoder_profile=?,first_seen=?,last_seen=?,last_wind=?,last_heartbeat=?,
                last_gateway_id=?,total_readings=? WHERE sensor_id=?`,
                isAssigned(preferred)?preferred.name:'Unassigned '+id,preferred.hardware_family,
                field('hardware_revision'),field('firmware_version'),observed.packet_version,observed.decoder_profile,
                earliest(rows.map(r=>r.first_seen)),latest(rows.map(r=>r.last_seen)),
                latest(rows.map(r=>r.last_wind)),latest(rows.map(r=>r.last_heartbeat)),
                observed.last_gateway_id,rows.reduce((sum,r)=>sum+r.total_readings,0),id);
            const location=ranked.map(r=>records.sensor_locations.find(l=>l.sensor_id===r.sensor_id)).find(Boolean);
            if(location)this.run(`INSERT INTO sensor_locations VALUES(?,?,?) ON CONFLICT(sensor_id)
                DO UPDATE SET latitude=excluded.latitude,longitude=excluded.longitude`,id,location.latitude,location.longitude);
            for(const old of ids.filter(old=>old!==id)){
                // Membership is a set; history and legacy mapping keys are not.
                this.run(`INSERT INTO collection_members SELECT collection_id,? FROM collection_members WHERE sensor_id=?
                    ON CONFLICT(collection_id,sensor_id) DO NOTHING`,id,old);
                this.run('DELETE FROM collection_members WHERE sensor_id=?',old);
                for(const table of ['sensor_firmware_history','legacy_sensor_aliases','sensor_readings'])
                    this.run(`UPDATE ${table} SET sensor_id=? WHERE sensor_id=?`,id,old);
                this.run(`INSERT INTO sensor_gateways SELECT ?,gateway_id,first_seen,last_seen,packet_count,last_rssi,last_snr
                    FROM sensor_gateways WHERE sensor_id=? ON CONFLICT(sensor_id,gateway_id) DO UPDATE SET
                    first_seen=min(sensor_gateways.first_seen,excluded.first_seen),
                    last_rssi=CASE WHEN excluded.last_seen>sensor_gateways.last_seen THEN excluded.last_rssi ELSE sensor_gateways.last_rssi END,
                    last_snr=CASE WHEN excluded.last_seen>sensor_gateways.last_seen THEN excluded.last_snr ELSE sensor_gateways.last_snr END,
                    last_seen=max(sensor_gateways.last_seen,excluded.last_seen),
                    packet_count=sensor_gateways.packet_count+excluded.packet_count`,id,old);
                this.run('DELETE FROM sensor_gateways WHERE sensor_id=?',old);
                this.run('DELETE FROM sensors WHERE sensor_id=?',old);
            }
            this.run(`DELETE FROM sensor_readings WHERE sensor_id=? AND reading_id NOT IN
                (SELECT reading_id FROM sensor_readings WHERE sensor_id=? ORDER BY received_at DESC,reading_id DESC LIMIT 100)`,id,id);
        }
        // SQLite binary primary key already rejects identical strings. Also
        // reject noncanonical native spellings at the database boundary.
        this.db.exec(`CREATE TRIGGER IF NOT EXISTS sensor_native_id_insert BEFORE INSERT ON sensors
            WHEN NEW.sensor_id IS NULL OR NEW.sensor_id GLOB '*[^A-Za-z0-9:._-]*' OR
                (lower(substr(trim(NEW.sensor_id),1,9))='nrf52840:' AND
                 (NEW.sensor_id<>lower(trim(NEW.sensor_id)) OR length(NEW.sensor_id)<>25 OR
                  substr(NEW.sensor_id,10) GLOB '*[^0-9a-f]*'))
            BEGIN SELECT RAISE(ABORT,'noncanonical sensor identity'); END;
            CREATE TRIGGER IF NOT EXISTS sensor_identity_immutable BEFORE UPDATE OF sensor_id ON sensors
            WHEN NEW.sensor_id IS NOT OLD.sensor_id
            BEGIN SELECT RAISE(ABORT,'sensor identity is immutable'); END;`);
        if(this.all('PRAGMA foreign_key_check').length)throw new Error('Sensor identity migration failed foreign-key check.');
        if(changed){this.bump();this.assertManifestSize();}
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
        id=canonicalSensorId(id);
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
            }
            this.run(`INSERT INTO sensors(sensor_id,name,hardware_family,hardware_revision,firmware_version) VALUES(?,?,?,?,?)
                ON CONFLICT(sensor_id) DO UPDATE SET name=excluded.name,hardware_revision=excluded.hardware_revision,
                firmware_version=excluded.firmware_version`,id,name,id.split(':')[0],rev,fw);
            if(locationChanged){
                if(lat===null)this.run('DELETE FROM sensor_locations WHERE sensor_id=?',id);
                else this.run('INSERT INTO sensor_locations(sensor_id,latitude,longitude) VALUES(?,?,?) ON CONFLICT(sensor_id) DO UPDATE SET latitude=excluded.latitude,longitude=excluded.longitude',id,lat,lon);
            }
            if(!prev||prev.name!==name||locationChanged){this.bump();this.assertManifestSize();}
            if(fw!==(prev?.firmware_version??null))this.run('INSERT INTO sensor_firmware_history(sensor_id,observed_at,firmware_version,packet_version,decoder_profile) VALUES(?,?,?,?,?)',
                id,now,fw,prev?.packet_version??null,prev?.decoder_profile??null);
        });
    }
    deleteSensor(id){
        if(!validSensorId(id))throw new Error('Invalid sensor ID.');
        return this.tx(()=>{
            if(!this.knownSensor(id))return false;
            for(const table of sensorChildren)this.run(`DELETE FROM ${table} WHERE sensor_id=?`,id);
            this.run('DELETE FROM sensor_identity_archive WHERE canonical_id=?',id);
            this.run('DELETE FROM sensors WHERE sensor_id=?',id);
            this.bump();
            return true;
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
    publicHistory(ids,channels,limit) {
        // Read one consistent committed snapshot across all requested sensors.
        // Never select raw_json, gateway_id, radio metadata or credentials.
        if(!Array.isArray(ids)||ids.length<1||ids.length>MAX_HISTORY_SENSORS||
            !ids.every(validSensorId)||!Array.isArray(channels)||
            channels.length<1||channels.length>2||
            !channels.every(c=>HISTORY_CHANNELS.includes(c))||
            !Number.isSafeInteger(limit)||limit<1||limit>MAX_HISTORY_LIMIT)
            fail('invalid_message');
        const query=this.db.prepare(`SELECT received_at,kind,chime_number,temperature,humidity,lux,voltage
            FROM sensor_readings WHERE sensor_id=? AND kind IN (?,?)
            ORDER BY received_at DESC,reading_id DESC LIMIT ?`);
        this.db.exec('BEGIN');
        try {
            const readings=ids.map(sensor_id=>{
                if(!this.knownSensor(sensor_id))fail('unknown_sensor');
                const observations=query.all(sensor_id,channels[0],channels.at(-1),limit)
                    .reverse().map(r=>({type:'event',kind:r.kind,received_at:r.received_at,
                        data:[sensor_id,r.chime_number,r.temperature,r.humidity,r.lux,r.voltage]}));
                return {sensor_id,observations};
            });
            this.db.exec('COMMIT');return readings;
        } catch(e) {
            this.db.exec('ROLLBACK');throw e;
        }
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
        e.sensorId=canonicalSensorId(e.sensorId);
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
        e={...e,sensorId:canonicalSensorId(e.sensorId)};
        if(!validSensorId(e.sensorId))fail('invalid_packet');
        const prev=this.get('SELECT * FROM sensors WHERE sensor_id=?',e.sensorId);
        if(!prev){
            if(e.legacy)fail('unresolved_legacy');
            if(this.get('SELECT COUNT(*) n FROM sensors').n>=MAX_SENSORS)fail('rate_limited');
        }
        // An observation can create a sensor, but its conflict path updates
        // operational fields only. Name, revision, firmware and coordinates
        // remain under administrative control.
        this.run(`INSERT INTO sensors(sensor_id,name,hardware_family,first_seen,last_seen,last_wind,
            last_heartbeat,last_gateway_id,packet_version,decoder_profile,total_readings)
            VALUES(?,?,?,?,?,?,?,?,?,?,1)
            ON CONFLICT(sensor_id) DO UPDATE SET first_seen=COALESCE(sensors.first_seen,excluded.first_seen),
            last_seen=excluded.last_seen,last_wind=COALESCE(excluded.last_wind,sensors.last_wind),
            last_heartbeat=COALESCE(excluded.last_heartbeat,sensors.last_heartbeat),
            last_gateway_id=excluded.last_gateway_id,packet_version=excluded.packet_version,
            decoder_profile=excluded.decoder_profile,total_readings=sensors.total_readings+1`,
            e.sensorId,'Unassigned '+e.sensorId,e.sensorId.split(':')[0],now,now,
            e.kind==='wind'?now:null,e.kind==='heartbeat'?now:null,gateway,e.packetVersion,e.profile);
        if(!prev){this.bump();this.assertManifestSize();}
        if((prev?.packet_version??null)!==e.packetVersion||(prev?.decoder_profile??null)!==e.profile)
            this.run('INSERT INTO sensor_firmware_history(sensor_id,observed_at,firmware_version,packet_version,decoder_profile) VALUES(?,?,?,?,?)',
                e.sensorId,now,e.firmwareVersion,e.packetVersion,e.profile);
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
