export const SUBPROTOCOL = 'netchimes.v2';
export const QUERY_SUBPROTOCOL = 'netchimes.query.v2';
export const CHANNELS = ['wind', 'heartbeat', 'serendipity'];
export const HISTORY_CHANNELS = ['wind','heartbeat'];
export const MAX_HISTORY_SENSORS = 4;
export const MAX_HISTORY_LIMIT = 100;
export const HARDWARE = /^[0-9a-f]{16}$/;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const HEX64 = /^[0-9a-f]{64}$/;
export const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
export const own = (v,k) => Object.hasOwn(v,k);
export const keys = (v, allowed) => Object.keys(v).every(k => allowed.includes(k));
export const isFiniteNumber = v => typeof v === 'number' && Number.isFinite(v);
export const legacyNumber = v => Number.isSafeInteger(v) && v >= 0;
export function validSensorId(v) {
    return typeof v === 'string' &&
        (/^nrf52840:[0-9a-f]{16}$/.test(v) ||
        /^(?!nrf52840:)[a-z][a-z0-9_-]{0,31}:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v));
}
const messages = {
    bad_json: 'Expected UTF-8 JSON text.',
    invalid_message: 'Invalid message.',
    invalid_packet: 'Invalid sensor packet.',
    unsupported_version: 'Unsupported packet format.',
    unknown_sensor: 'Unknown sensor identity.',
    unresolved_legacy: 'Legacy sensor mapping is unresolved.',
    unknown_channel: 'Unknown event channel.',
    forbidden: 'Operation not permitted.',
    rate_limited: 'Message rate exceeded.',
    history_unavailable: 'History could not be retrieved.',
    internal_error: 'Server could not complete the operation.'
};
export class ProtocolError extends Error {
    constructor(code) { super(messages[code] || messages.invalid_message); this.code = code; }
}
export const fail = code => { throw new ProtocolError(code); };
export function errorReply(code, id) {
    const out = {type:'error', code, message:messages[code] || messages.invalid_message};
    if (id !== undefined) out.request_id = id;
    return out;
}
// A parsed JSON object can otherwise conceal duplicate top-level names.
// Scan only after JSON.parse has verified the grammar; decoded key spellings
// (including unicode escapes) must be unique at the protocol boundary.
function rejectDuplicateKeys(source) {
    let depth=0, previous='', i=0;
    const seen=new Set();
    while(i<source.length){
        const c=source[i];
        if(/\s/.test(c)){i++;continue;}
        if(c==='"'){
            const start=i++;
            while(i<source.length){
                if(source[i]==='\\'){i+=2;continue;}
                if(source[i++]==='"')break;
            }
            if(depth===1&&(previous==='{'||previous===',')){
                const name=JSON.parse(source.slice(start,i));
                if(seen.has(name))fail('invalid_message');
                seen.add(name);
            }
            previous='"';continue;
        }
        if(c==='{'||c==='[')depth++;
        else if(c==='}'||c===']')depth--;
        previous=c;i++;
    }
}
export function parseMessage(data, binary = false) {
    if (binary) fail('bad_json');
    let value, source;
    try {
        source=typeof data === 'string' ? data : new TextDecoder('utf-8',{fatal:true}).decode(data);
        value=JSON.parse(source);
    } catch { fail('bad_json'); }
    if (!isObject(value)) fail('invalid_message');
    rejectDuplicateKeys(source);
    return value;
}
export function requestId(value) {
    if (!own(value,'request_id')) return undefined;
    if (typeof value.request_id !== 'string' || !value.request_id.length || value.request_id.length > 128)
        fail('invalid_message');
    return value.request_id;
}
function radio(v) {
    if (!own(v,'r')) return [null,null];
    if (!Array.isArray(v.r) || v.r.length!==2 ||
        !v.r.every(x=>x===null||isFiniteNumber(x)) || v.r.every(x=>x===null)) fail('invalid_packet');
    return v.r;
}
export function decodeIngress(v) {
    if (own(v,'type') || own(v,'request')) fail('forbidden');
    const eventKeys = ['w','h','s','data'].filter(k=>own(v,k));
    if (eventKeys.length===0) fail('unsupported_version');
    if (eventKeys.length!==1 || !keys(v,[eventKeys[0],'r'])) fail('invalid_packet');
    const [rssi,snr] = radio(v), kind=eventKeys[0], a=v[kind];
    if (kind==='s') {
        if (a!==1) fail('invalid_packet');
        return {kind:'serendipity',rssi,snr};
    }
    if (!Array.isArray(a)) fail('invalid_packet');
    if (kind==='data') {
        if (a.length!==7 || !legacyNumber(a[0]) || !legacyNumber(a[2]) ||
            !Number.isInteger(a[1]) || a[1]<0 || a[1]>6 ||
            !a.slice(3).every(isFiniteNumber)) fail('invalid_packet');
        return {kind:'wind', legacy:true, group:a[0], switch:a[1], sensorNumber:a[2],
            temperature:a[3],humidity:a[4],lux:a[5],voltage:a[6],rssi,snr,packetVersion:null};
    }
    if (a.length<2 || !Number.isSafeInteger(a[1])) fail('invalid_packet');
    if (a[1]!==2) fail('unsupported_version');
    const wind=kind==='w';
    if (a.length!==(wind?7:6) || typeof a[0]!=='string'||!HARDWARE.test(a[0]) ||
        (wind && (!Number.isInteger(a[2]) || a[2]<1 || a[2]>6)) ||
        !a.slice(wind?3:2).every(isFiniteNumber)) fail('invalid_packet');
    const [temperature,humidity,lux,voltage]=a.slice(wind?3:2);
    return {kind:wind?'wind':'heartbeat', sensorId:'nrf52840:'+a[0],
        switch:wind?a[2]:null,temperature,humidity,lux,voltage,rssi,snr,
        packetVersion:2,profile:'compact-v2',legacy:false};
}

export function parseControl(v, knownSensor) {
    const id=requestId(v);
    if (['w','h','s','data'].some(k=>own(v,k))) fail('forbidden');
    if (v.type==='history'||(v.type==='request'&&v.request==='history')) fail('forbidden');
    if (v.type==='request' && v.request==='latest') {
        if (!keys(v,['type','request','request_id','sensors']) || !Array.isArray(v.sensors) ||
            v.sensors.length<1 || v.sensors.length>16) fail('invalid_message');
        const sensors=[...new Set(v.sensors)];
        for (const sensor of sensors)
            if (!validSensorId(sensor)||!knownSensor(sensor)) fail('unknown_sensor');
        return {action:'latest',id,sensors};
    }
    if (v.type==='request' && keys(v,['type','request','request_id']) &&
        ['manifest','subscriptions'].includes(v.request))
        return {action:v.request,id};
    if (v.type!=='subscribe'||v.mode!=='set'||!keys(v,['type','mode','sensors','channels','request_id'])||
        !Array.isArray(v.sensors)||!Array.isArray(v.channels)||v.sensors.length>512||
        v.channels.length>3) fail('invalid_message');
    const sensors=[...new Set(v.sensors)],channels=[...new Set(v.channels)];
    if (sensors.includes('*') && sensors.length!==1) fail('invalid_message');
    for (const s of sensors) {
        if (s==='*') continue;
        if (!validSensorId(s)||!knownSensor(s)) fail('unknown_sensor');
    }
    for (const c of channels) if (!CHANNELS.includes(c)) fail('unknown_channel');
    return {action:'subscribe',id,sensors,channels};
}
// Read-only query connection: live subscription and publishing operations
// are forbidden, including historical requests on the live control socket.
export function parseQuery(v,knownSensor) {
    const id=requestId(v);
    if (['w','h','s','data'].some(k=>own(v,k))) fail('forbidden');
    // 'request' is the canonical control envelope; accept the explicitly
    // proposed shorthand as an alias, not as a separate protocol.
    if ((v.type==='request'&&v.request==='history')||v.type==='history') {
        const allowed=['type','request_id','sensors','channels','limit'];
        if(v.type==='request') allowed.push('request');
        if(!keys(v,allowed)||!Array.isArray(v.sensors)||
            v.sensors.length<1||v.sensors.length>MAX_HISTORY_SENSORS)
            fail('invalid_message');
        const sensors=[...new Set(v.sensors)];
        for(const sensor of sensors)
            if(!validSensorId(sensor)||!knownSensor(sensor)) fail('unknown_sensor');
        const channels=own(v,'channels')?v.channels:HISTORY_CHANNELS;
        if(!Array.isArray(channels)||channels.length<1||channels.length>2)
            fail('invalid_message');
        for(const channel of channels)
            if(!HISTORY_CHANNELS.includes(channel)) fail('unknown_channel');
        const limit=own(v,'limit')?v.limit:MAX_HISTORY_LIMIT;
        if(!Number.isSafeInteger(limit)||limit<1||limit>MAX_HISTORY_LIMIT)
            fail('invalid_message');
        return {action:'history',id,sensors,channels:[...new Set(channels)],limit};
    }
    if(v.type==='request'&&['manifest','latest'].includes(v.request))
        return parseControl(v,knownSensor);
    fail('forbidden');
}
export function publicEvent(e,receivedAt) {
    if (e.kind==='serendipity') return {type:'serendipity',received_at:receivedAt};
    return {type:'event',kind:e.kind,received_at:receivedAt,
        data:[e.sensorId,e.switch,e.temperature,e.humidity,e.lux,e.voltage]};
}
export function matches(subscription,event) {
    if (event.type==='serendipity') return subscription.channels.has('serendipity');
    return subscription.channels.has(event.kind) &&
        (subscription.sensors.has('*')||subscription.sensors.has(event.data[0]));
}
