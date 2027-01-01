import {randomBytes,randomUUID,createHash,timingSafeEqual} from 'node:crypto';
import {Store,canonicalSensorId} from '../store.mjs';
import {UUID,HEX64,validSensorId} from '../protocol.mjs';

const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const digest=v=>createHash('sha256').update(v,'utf8').digest('hex');
const text=(v,n=256)=>typeof v==='string'&&v.length>0&&v.length<=n;
const optional=(v,n=256)=>v===null||text(v,n);
const iso=n=>new Date(n).toISOString();
const now=()=>Date.now();
export class AdminError extends Error {
    constructor(code,status=400){super(code);this.code=code;this.status=status;}
}
const invalid=()=>{throw new AdminError('invalid_record');};

export class AdminStore extends Store {
    constructor(file){
        super(file);
        this.tx(()=>this.db.exec(`
            CREATE TABLE IF NOT EXISTS gateway_details (
                gateway_id TEXT PRIMARY KEY REFERENCES gateways(gateway_id),
                site TEXT
            );
            CREATE TABLE IF NOT EXISTS gateway_invitations (
                invitation_id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE,
                created_at TEXT NOT NULL, expires_at TEXT NOT NULL,
                label TEXT, revoked_at TEXT, consumed_at TEXT,
                consumed_gateway_id TEXT REFERENCES gateways(gateway_id)
            );
            CREATE TABLE IF NOT EXISTS admin_audit (
                audit_id INTEGER PRIMARY KEY, action TEXT NOT NULL,
                object_id TEXT, at TEXT NOT NULL
            );
        `));
    }
    // Registry operations may open their own transaction; let the enclosing
    // admin transaction commit both the change and its audit record.
    tx(fn){return this.db.isTransaction?fn():super.tx(fn);}
    audit(action,id=null,at=iso(now())){
        this.run('INSERT INTO admin_audit(action,object_id,at) VALUES(?,?,?)',action,id,at);
        this.run('DELETE FROM admin_audit WHERE audit_id NOT IN (SELECT audit_id FROM admin_audit ORDER BY audit_id DESC LIMIT 1000)');
    }
    listGateways(){
        const details=new Map(this.all('SELECT gateway_id,site FROM gateway_details').map(v=>[v.gateway_id,v.site]));
        return this.gatewayList().map(g=>({...g,site:details.get(g.gateway_id)??null}));
    }
    gatewayStatus(id,status){
        if(typeof id!=='string'||!UUID.test(id)||!['active','disabled','revoked'].includes(status))invalid();
        this.tx(()=>{this.setGatewayStatus(id,status);this.audit('gateway_status',id);});
    }
    gatewayRotate(id,keyHash){
        if(typeof id!=='string'||!UUID.test(id)||typeof keyHash!=='string'||!HEX64.test(keyHash))invalid();
        this.tx(()=>{this.rotateGateway(id,keyHash);this.audit('gateway_rotate',id);});
    }
    gatewayEdit({id,name,site=null}){
        if(typeof id!=='string'||!UUID.test(id)||!text(name)||!optional(site))invalid();
        this.tx(()=>{
            if(this.run('UPDATE gateways SET name=? WHERE gateway_id=?',name,id).changes!==1)throw new AdminError('not_found',404);
            this.run('INSERT INTO gateway_details(gateway_id,site) VALUES(?,?) ON CONFLICT(gateway_id) DO UPDATE SET site=excluded.site',id,site);
            this.audit('gateway_edit',id);
        });
    }
    gatewayRegister(record){
        const {gateway_id,key_hash,name='Unnamed gateway',site=null}=record;
        if(typeof gateway_id!=='string'||!UUID.test(gateway_id)||typeof key_hash!=='string'||!HEX64.test(key_hash)||!text(name)||!optional(site))invalid();
        this.tx(()=>{
            this.registerGateway({gateway_id,key_hash},name);
            if(site!==null)this.run('INSERT INTO gateway_details VALUES(?,?)',gateway_id,site);
            this.audit('gateway_register',gateway_id);
        });
    }
    invitations(){
        return this.all('SELECT invitation_id,created_at,expires_at,label,revoked_at,consumed_at,consumed_gateway_id FROM gateway_invitations ORDER BY created_at DESC, invitation_id LIMIT 500');
    }
    invite({label=null,hours=24},clock=now()){
        if(!optional(label)||!Number.isInteger(hours)||hours<1||hours>168)invalid();
        const id=randomUUID(),token=randomBytes(32).toString('base64url');
        const created=iso(clock),expires=iso(clock+hours*3600000);
        this.tx(()=>{
            // Keep invitations bounded; don't silently discard still-valid invitations.
            this.run('DELETE FROM gateway_invitations WHERE expires_at<?',iso(clock-30*86400000));
            if(this.get('SELECT COUNT(*) n FROM gateway_invitations').n>=1000)throw new AdminError('invitation_capacity',409);
            this.run('INSERT INTO gateway_invitations(invitation_id,token_hash,created_at,expires_at,label) VALUES(?,?,?,?,?)',
                id,digest(token),created,expires,label);
            this.audit('invitation_created',id,created);
        });
        return {invitation_id:id,invitation:token,expires_at:expires,label};
    }
    revokeInvite(id,clock=now()){
        if(typeof id!=='string'||!UUID.test(id))invalid();
        this.tx(()=>{
            const r=this.run('UPDATE gateway_invitations SET revoked_at=? WHERE invitation_id=? AND consumed_at IS NULL AND revoked_at IS NULL',iso(clock),id);
            if(r.changes!==1)throw new AdminError('invitation_unavailable',409);
            this.audit('invitation_revoked',id,iso(clock));
        });
    }
    enroll({invitation,gateway_id,key_hash,name='Unnamed gateway',site=null},clock=now()){
        if(typeof invitation!=='string'||!tokenPattern.test(invitation)||typeof gateway_id!=='string'||!UUID.test(gateway_id)||
            typeof key_hash!=='string'||!HEX64.test(key_hash)||!text(name)||!optional(site))invalid();
        const hash=digest(invitation),at=iso(clock);
        return this.tx(()=>{
            const row=this.get('SELECT * FROM gateway_invitations WHERE token_hash=?',hash);
            if(!row||row.revoked_at||row.expires_at<=at)throw new AdminError('invitation_unavailable',403);
            if(row.consumed_at){
                // Only an exact retry of the original identity/digest may recover
                // a lost acknowledgement before expiry; no new registration.
                const prior=this.get('SELECT key_hash,status FROM gateways WHERE gateway_id=?',gateway_id);
                if(row.consumed_gateway_id===gateway_id&&prior&&prior.status==='active'&&
                    timingSafeEqual(Buffer.from(prior.key_hash,'hex'),Buffer.from(key_hash,'hex')))
                    return {gateway_id,already_enrolled:true};
                throw new AdminError('invitation_unavailable',403);
            }
            if(this.get('SELECT 1 FROM gateways WHERE gateway_id=? OR key_hash=?',gateway_id,key_hash))
                throw new AdminError('identity_conflict',409);
            this.registerGateway({gateway_id,key_hash},name,at);
            if(site!==null)this.run('INSERT INTO gateway_details VALUES(?,?)',gateway_id,site);
            this.run('UPDATE gateway_invitations SET consumed_at=?,consumed_gateway_id=? WHERE invitation_id=?',at,gateway_id,row.invitation_id);
            this.audit('invitation_enrolled',gateway_id,at);
            return {gateway_id,already_enrolled:false};
        });
    }
    sensorSet(record){
        const {name,hardware_revision,firmware_version,latitude,longitude}=record;
        const id=canonicalSensorId(record.id);
        if(!validSensorId(id))throw new AdminError('invalid_sensor_id');
        if(!text(name))throw new AdminError('invalid_sensor_name');
        if(hardware_revision!==undefined&&!optional(hardware_revision))throw new AdminError('invalid_hardware_revision');
        if(firmware_version!==undefined&&!optional(firmware_version))throw new AdminError('invalid_firmware_version');
        if((latitude!==undefined||longitude!==undefined)&&!((latitude===null&&longitude===null)||
            (Number.isFinite(latitude)&&latitude>=-90&&latitude<=90&&
             Number.isFinite(longitude)&&longitude>=-180&&longitude<=180)))
            throw new AdminError('invalid_sensor_coordinates');
        this.tx(()=>{this.registerSensor({...record,id});this.audit('sensor_set',id);});
    }
    sensorDelete(id){
        if(!validSensorId(id))invalid();
        this.tx(()=>{
            if(!this.deleteSensor(id))throw new AdminError('not_found',404);
            this.audit('sensor_delete',id);
        });
    }
    aliasAdd(record){this.tx(()=>{this.registerAlias(record);this.audit('alias_add',record.sensor_id);});}
    aliases(){return this.all('SELECT gateway_id,legacy_group AS "group",legacy_sensor AS sensor_number,sensor_id,decoder_profile AS profile FROM legacy_sensor_aliases ORDER BY gateway_id,legacy_group,legacy_sensor');}
    collectionSet(record){this.tx(()=>{this.setCollection(record);this.audit('collection_set',record.id);});}
    collectionDelete(id){
        if(typeof id!=='string'||!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id))invalid();
        this.tx(()=>{
            if(this.get('SELECT 1 FROM collections WHERE parent_id=?',id))throw new AdminError('collection_has_children',409);
            if(this.run('DELETE FROM collections WHERE collection_id=?',id).changes!==1)throw new AdminError('not_found',404);
            this.bump();this.audit('collection_delete',id);
        });
    }
    sensorDiagnostics(id){
        if(!validSensorId(id))invalid();
        const sensor=this.sensorMetadata(id);
        if(!sensor)throw new AdminError('not_found',404);
        const readings=this.history(id).map(({raw_json,...r})=>r);
        const switches=Array(6).fill(0);
        for(const r of readings)if(r.kind==='wind'&&r.chime_number>=1&&r.chime_number<=6)switches[r.chime_number-1]++;
        return {sensor,readings,switches,
            links:this.all('SELECT * FROM sensor_gateways WHERE sensor_id=? ORDER BY gateway_id',id),
            firmware_history:this.all('SELECT * FROM sensor_firmware_history WHERE sensor_id=? ORDER BY record_id DESC LIMIT 100',id)};
    }
    gatewayDiagnostics(id){
        if(typeof id!=='string'||!UUID.test(id))invalid();
        const d=this.diagnostics(id);
        if(!d.gateway)throw new AdminError('not_found',404);
        return d;
    }
    overview(){
        return {version:this.version(),gateways:this.listGateways(),sensors:this.sensorList(),
            collections:this.manifest().collections,
            audit:this.all('SELECT action,object_id,at FROM admin_audit ORDER BY audit_id DESC LIMIT 20')};
    }
}
