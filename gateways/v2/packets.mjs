import { TextDecoder } from 'node:util';

const utf8 = new TextDecoder('utf-8', { fatal: true });
const own = (obj, prop) => Object.hasOwn(obj, prop);
export const MAX_RADIO_BYTES = 255;

// Metrics are optional and disabled until the installed driver is verified.
// Never accept a diagnostics array supplied by a sensor.
function metrics(packet, enable) {
    if (!enable) return undefined;
    const rssi = Number.isFinite(packet?.rssiDb) ? packet.rssiDb :
        Number.isFinite(packet?.rssi) ? packet.rssi : null;
    const snr = Number.isFinite(packet?.snrDb) ? packet.snrDb :
        Number.isFinite(packet?.snr) ? packet.snr : null;
    return rssi === null && snr === null ? undefined : [rssi, snr];
}

// Only called for a trusted hardware receive-error notification (never for
// JSON contents). Do not parse or forward a payload attached by a driver.
export function classifyRadioError(packet, {radioDiagnostics=false}={}) {
    const r = metrics(packet, radioDiagnostics);
    return {kind:'serendipity', text:JSON.stringify(r?{s:1,r}:{s:1})};
}

export function classifyReception(packet, { radioDiagnostics = false } = {}) {
    const r = metrics(packet, radioDiagnostics);
    const serialize = (value) => JSON.stringify(r ? { ...value, r } : value);
    const malformed = () => ({ kind: 'serendipity', text: serialize({ s: 1 }) });
    const payload = packet?.payload;
    if (!(payload instanceof Uint8Array)) return { kind: 'drop', reason: 'missing_payload' };
    if (payload.byteLength > MAX_RADIO_BYTES) return { kind: 'drop', reason: 'oversize' };
    let value;
    try { value = JSON.parse(utf8.decode(payload)); }
    catch { return malformed(); }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return { kind: 'drop', reason: 'nonobject' };
    }
    // RF is not an authenticated publisher. Reject spoofed gateway impulses
    // and application control messages even if native event fields coexist.
    if (own(value, 's') || own(value, 'type') || own(value, 'request')) {
        return { kind: 'drop', reason: 'reserved_key' };
    }
    const known = ['w', 'h', 'data'].filter((key) => own(value, key));
    if (known.length > 1) return { kind: 'drop', reason: 'ambiguous_event' };
    delete value.r;
    // Forward syntactically valid objects, even unknown wire versions or
    // unusual fields, for authoritative server-side decoding/diagnosis.
    // No local attribution, rewriting, deduplication or invented heartbeat.
    return { kind: 'sensor', text: serialize(value) };
}

export class TokenBucket {
    constructor(rate, burst, now = () => performance.now()) {
        this.rate = rate; this.burst = burst; this.tokens = burst;
        this.now = now; this.last = now();
    }
    take() {
        const t = this.now();
        this.tokens = Math.min(this.burst,
            this.tokens + Math.max(0, t - this.last) * this.rate / 1000);
        this.last = t;
        if (this.tokens < 1) return false;
        this.tokens--;
        return true;
    }
}
