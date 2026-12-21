import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { Store } from './store.mjs';

process.umask(0o077);
const help=`netChimes v2 local administration
Set NETCHIMES_DB to the private SQLite database path.
Commands:
  gateway-register --file enrollment.json [--name 'Gateway name']
  gateway-list
  gateway-status --id UUID --status active|disabled|revoked
  gateway-rotate --id UUID --file enrollment.json
  sensor-set --file sensor.json
  sensor-list
  alias-add --file alias.json
  collection-set --file collection.json
  manifest
  history --id SENSOR_ID
  diagnostics --id GATEWAY_UUID

--file - reads JSON from stdin. No bearer keys or TLS keys are accepted.
`;
function need(v){if(typeof v!=='string'||!v.length)throw new Error('Missing argument.');return v;}
function json(file){
    const s=fs.readFileSync(need(file)==='-'?0:file,'utf8');
    if(Buffer.byteLength(s)>1048576)throw new Error('Admin record too large.');
    return JSON.parse(s);
}
function print(value){process.stdout.write(JSON.stringify(value,null,2)+'\n');}
let store;
try{
    const {values,positionals}=parseArgs({allowPositionals:true,options:{
        file:{type:'string'},id:{type:'string'},status:{type:'string'},
        name:{type:'string'},help:{type:'boolean'}
    }});
    if(values.help||positionals.length===0){console.log(help);}
    else {
        if(positionals.length!==1)throw new Error('Unexpected arguments.');
        const path=need(process.env.NETCHIMES_DB);
        if(path===':memory:')throw new Error('Persistent database required.');
        store=new Store(path);
        switch(positionals[0]){
        case 'gateway-register': {
            const r=json(values.file);
            if(!r||Object.keys(r).sort().join(',')!=='gateway_id,key_hash')throw new Error('Expected enrollment digest record.');
            store.registerGateway(r,values.name);print({ok:true,gateway_id:r.gateway_id});break;
        }
        case 'gateway-list':print(store.gatewayList());break;
        case 'gateway-status':store.setGatewayStatus(need(values.id),need(values.status));print({ok:true});break;
        case 'gateway-rotate':{
            const r=json(values.file);
            if(!r||Object.keys(r).sort().join(',')!=='gateway_id,key_hash'||r.gateway_id!==need(values.id))throw new Error('Digest record ID must match.');
            store.rotateGateway(r.gateway_id,r.key_hash);print({ok:true});break;
        }
        case 'sensor-set':store.registerSensor(json(values.file));print({ok:true});break;
        case 'sensor-list':print(store.sensorList());break;
        case 'alias-add':store.registerAlias(json(values.file));print({ok:true});break;
        case 'collection-set':store.setCollection(json(values.file));print({ok:true,version:store.version()});break;
        case 'manifest':print(store.manifest());break;
        case 'history':print(store.history(need(values.id)));break;
        case 'diagnostics':print(store.diagnostics(need(values.id)));break;
        default:throw new Error('Unknown command.');
        }
    }
}catch{
    // Never expose credential input, filesystem paths, DB errors or SQL parameters.
    console.error('Admin operation failed. Check command arguments, configuration, record format and existing database state.');
    process.exitCode=1;
}finally{store?.close();}
