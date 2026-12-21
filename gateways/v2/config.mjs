import fs from 'node:fs';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { dirname } from 'node:path';

export const DEFAULT_PATH = 'gateway.local.json';

export function validateConfig(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('Config must be an object.');
    }
    if (typeof raw.serverUrl !== 'string') throw new Error('Missing server URL.');
    let url;
    try { url = new URL(raw.serverUrl); } catch { throw new Error('Invalid server URL.'); }
    if (url.protocol !== 'wss:' || url.username || url.password || url.search || url.hash) {
        throw new Error('Use a WSS URL without credentials, query or fragment.');
    }
    if (typeof raw.gatewayId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(raw.gatewayId)) {
        throw new Error('Invalid gateway UUID.');
    }
    if (typeof raw.gatewayKey !== 'string' || !/^[0-9a-f]{64}$/.test(raw.gatewayKey)) {
        throw new Error('Gateway key must be 64 lowercase hex characters.');
    }
    if (typeof raw.frequencyMhz !== 'number' || !Number.isFinite(raw.frequencyMhz) ||
        raw.frequencyMhz <= 0) throw new Error('Set the radio frequency explicitly.');
    for (const name of ['enableCrcChecking', 'radioDiagnostics']) {
        if (typeof raw[name] !== 'boolean') throw new Error('Missing boolean: ' + name);
    }
    return Object.freeze({
        serverUrl: url.href, gatewayId: raw.gatewayId, gatewayKey: raw.gatewayKey,
        frequencyMhz: raw.frequencyMhz,
        enableCrcChecking: raw.enableCrcChecking, radioDiagnostics: raw.radioDiagnostics
    });
}

// Do not follow symlinks; check the opened file rather than its path.
// The supported deployment platforms are Linux-based Pi gateways.
export function loadConfig(file = DEFAULT_PATH) {
    let fd;
    try {
        fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        const st = fs.fstatSync(fd);
        if (!st.isFile() || (st.mode & 0o077) !== 0 ||
            (typeof process.getuid === 'function' && st.uid !== process.getuid()) ||
            st.size > 16384) throw new Error('Unsafe configuration file.');
        let raw;
        try { raw = JSON.parse(fs.readFileSync(fd, 'utf8')); }
        catch { throw new Error('Invalid configuration JSON.'); }
        return validateConfig(raw);
    } finally {
        if (fd !== undefined) fs.closeSync(fd);
    }
}

export function createConfig(file, { serverUrl, frequencyMhz }) {
    const config = validateConfig({
        serverUrl, frequencyMhz, gatewayId: randomUUID(),
        gatewayKey: randomBytes(32).toString('hex'),
        enableCrcChecking: false, radioDiagnostics: false
    });
    // Exclusive creation protects an existing persistent identity.
    // Never overwrite, even if a previous interrupted write needs recovery.
    const fd = fs.openSync(file, 'wx', 0o600);
    try {
        fs.writeFileSync(fd, JSON.stringify(config, null, 2) + '\n');
        fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    const dir = fs.openSync(dirname(file), 'r');
    try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
    return config;
}

export function enrollmentRecord(config) {
    // Server must hash the exact UTF-8 bearer text, not decoded hex bytes.
    return {
        gateway_id: config.gatewayId,
        key_hash: createHash('sha256').update(config.gatewayKey, 'utf8').digest('hex')
    };
}
