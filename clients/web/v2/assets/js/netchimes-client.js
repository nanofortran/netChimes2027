// Public, read-only netChimes v2 browser client. No gateway credentials.
(function (root) {
    'use strict';
    const PROTOCOL = 'netchimes.v2';
    const URL = 'wss://mediatedspaces.net:7778/';
    const CHANNELS = ['wind', 'heartbeat', 'serendipity'];
    const MAX_MESSAGE = 512 * 1024;
    const validId = id => typeof id === 'string' &&
        (/^nrf52840:[0-9a-f]{16}$/.test(id) ||
         /^(?!nrf52840:)[a-z][a-z0-9_-]{0,31}:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id));

    function validObservation(m) {
        if (!m || m.type !== 'event' || !Number.isFinite(Date.parse(m.received_at))) return false;
        const a=m.data;
        return Array.isArray(a) && a.length===6 && validId(a[0]) &&
            a.slice(2).every(Number.isFinite) &&
            ((m.kind==='wind' && Number.isInteger(a[1]) && a[1]>=1 && a[1]<=6) ||
             (m.kind==='heartbeat' && a[1]===null));
    }

    function decode(text) {
        if (typeof text !== 'string' || text.length > MAX_MESSAGE) return null;
        let m;
        try { m = JSON.parse(text); } catch { return null; }
        if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
        switch (m.type) {
        case 'manifest':
            return m.protocol === '2.0' && Number.isSafeInteger(m.version) &&
                Array.isArray(m.sensors) && Array.isArray(m.collections) ? m : null;
        case 'manifest_updated':
            return Number.isSafeInteger(m.version) ? m : null;
        case 'subscriptions':
            return Array.isArray(m.sensors) && m.sensors.length === 1 &&
                m.sensors[0] === '*' && Array.isArray(m.channels) &&
                m.channels.length === CHANNELS.length &&
                CHANNELS.every(c => m.channels.includes(c)) ? m : null;
        case 'event':
            return validObservation(m) ? m : null;
        case 'latest':
            return typeof m.request_id==='string' && Array.isArray(m.readings) &&
                m.readings.length<=16 && m.readings.every(r=>r && validId(r.sensor_id) &&
                    (r.observation===null || (validObservation(r.observation) &&
                        r.observation.data[0]===r.sensor_id))) ? m : null;
        case 'serendipity':
        case 'error':
            return m;
        default:
            return null;
        }
    }

    class NetChimesClient {
        constructor({
            url = URL, WebSocketImpl = root.WebSocket, onStatus = () => {},
            onManifest = () => {}, onWind = () => {}, onHeartbeat = () => {},
            onSerendipity = () => {}, retryMs = 5000, timeoutMs = 15000,
            timers = root
        } = {}) {
            this.url = url; this.WebSocketImpl = WebSocketImpl;
            Object.assign(this, {onStatus,onManifest,onWind,onHeartbeat,onSerendipity,
                retryMs,timeoutMs,timers});
            this.socket = null; this.retry = null; this.timeout = null;
            this.running = false; this.subscribed = false; this.manifestVersion = -1;
            this.manifestRequestPending = false;
            this.latestPending = null; this.latestSequence = 0;
            this.latestUnsupported = false;
        }
        start() {
            if (this.running) return;
            this.running = true;
            this.connect();
        }
        stop() {
            this.running = false;
            if (this.retry !== null) this.timers.clearTimeout(this.retry);
            this.retry = null;
            this.drop(this.socket);
            this.onStatus('disconnected');
        }
        drop(socket) {
            if (socket !== this.socket) return;
            this.socket = null;
            this.subscribed = false;
            this.finishLatest(null);
            if (this.timeout !== null) this.timers.clearTimeout(this.timeout);
            this.timeout = null;
            if (socket && socket.readyState < 2) {
                try { socket.close(); } catch {}
            }
            if (!this.running || this.retry !== null) return;
            this.onStatus('retrying');
            this.retry = this.timers.setTimeout(() => {
                this.retry = null;
                if (this.running) this.connect();
            }, this.retryMs);
        }
        send(socket, message) {
            if (this.socket !== socket || socket.readyState !== 1) return false;
            try { socket.send(JSON.stringify(message)); return true; }
            catch { this.drop(socket); return false; }
        }
        finishLatest(readings) {
            const pending=this.latestPending;
            if (!pending) return;
            this.latestPending=null;
            this.timers.clearTimeout(pending.timer);
            pending.callback(readings);
        }
        requestLatest(ids,callback) {
            this.finishLatest(null);
            if (this.latestUnsupported || !this.subscribed || !this.socket || !ids.length || ids.length>16) {
                callback(null); return;
            }
            const id='web-latest-'+(++this.latestSequence);
            this.latestPending={id,ids:[...ids],callback,
                timer:this.timers.setTimeout(()=>this.finishLatest(null),5000)};
            if (!this.send(this.socket,{type:'request',request:'latest',sensors:ids,request_id:id}))
                this.finishLatest(null);
        }
        requestManifest(socket) {
            if (this.manifestRequestPending) return;
            this.manifestRequestPending = true;
            this.send(socket, {type:'request', request:'manifest', request_id:'web-manifest'});
        }
        connect() {
            if (!this.running || this.socket) return;
            this.onStatus('connecting');
            let socket;
            try { socket = new this.WebSocketImpl(this.url, PROTOCOL); }
            catch { this.drop(null); return; }
            this.socket = socket; this.subscribed = false;
            this.latestUnsupported = false;
            this.manifestVersion = -1;
            this.manifestRequestPending = false;
            this.timeout = this.timers.setTimeout(() => this.drop(socket),this.timeoutMs);
            socket.onopen = () => {
                if (this.socket !== socket) return;
                if (socket.protocol !== PROTOCOL) { this.drop(socket); return; }
                this.requestManifest(socket);
                this.send(socket, {type:'subscribe',mode:'set',sensors:['*'],
                    channels:[...CHANNELS],request_id:'web-subscribe'});
            };
            socket.onmessage = event => {
                if (this.socket !== socket) return;
                const m = decode(event.data);
                if (!m) return;
                switch (m.type) {
                case 'manifest':
                    this.manifestRequestPending = false;
                    this.manifestVersion = m.version;
                    this.onManifest(m);
                    break;
                case 'manifest_updated':
                    if (m.version > this.manifestVersion) this.requestManifest(socket);
                    break;
                case 'subscriptions':
                    if (!this.subscribed) {
                        this.subscribed = true;
                        this.timers.clearTimeout(this.timeout); this.timeout = null;
                        this.onStatus('live');
                    }
                    break;
                case 'event':
                    if (this.subscribed) {
                        if (m.kind === 'wind') this.onWind(m);
                        else this.onHeartbeat(m);
                    }
                    break;
                case 'latest':
                    if (this.latestPending?.id===m.request_id &&
                        m.readings.length===this.latestPending.ids.length &&
                        m.readings.every((r,i)=>r.sensor_id===this.latestPending.ids[i]))
                        this.finishLatest(m.readings);
                    break;
                case 'serendipity':
                    if (this.subscribed) this.onSerendipity(m);
                    break;
                case 'error':
                    if (this.latestPending?.id===m.request_id) {
                        if (m.code==='invalid_message') this.latestUnsupported=true;
                        this.finishLatest(null); break;
                    }
                    // A failed initial subscription must not look connected.
                    if (!this.subscribed || m.request_id === 'web-subscribe' ||
                        m.request_id === 'web-manifest') this.drop(socket);
                    break;
                }
            };
            socket.onerror = () => this.drop(socket);
            socket.onclose = () => this.drop(socket);
        }
    }
    root.NetChimesV2 = { NetChimesClient, decode, URL, PROTOCOL };
})(globalThis);
