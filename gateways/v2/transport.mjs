import { TokenBucket } from './packets.mjs';

export const SUBPROTOCOL = 'netchimes.v2';
const OPEN = 1;
const MAX_BACKLOG = 64 * 1024;
const BASE_RECONNECT_MS = 5000;
const MAX_RECONNECT_MS = 60000;
const STABLE_MS = 60000;
const PING_TIMEOUT_MS = 75000;

export class Publisher {
    constructor(config, {
        WebSocket, log = () => {}, random = Math.random,
        now = () => performance.now(),
        setTimer = setTimeout, clearTimer = clearTimeout
    }) {
        this.config = config;
        this.WebSocket = WebSocket;
        this.log = log; this.random = random; this.now = now;
        this.setTimer = setTimer; this.clearTimer = clearTimer;
        this.running = false; this.socket = null;
        this.retry = null; this.watchdog = null;
        this.failures = 0; this.ready = false;
        this.stats = { connections: 0, sent: 0, offlineDrops: 0,
            backpressureDrops: 0, sendErrors: 0, inboundFrames: 0 };
    }

    start() {
        if (this.running) return;
        this.running = true;
        this.connect();
    }

    stop() {
        this.running = false;
        this.ready = false;
        this.clearTimer(this.retry); this.retry = null;
        this.clearTimer(this.watchdog); this.watchdog = null;
        const socket = this.socket;
        this.socket = null;
        if (socket) socket.terminate();
    }

    schedule() {
        if (!this.running || this.retry !== null) return;
        const base = Math.min(MAX_RECONNECT_MS,
            BASE_RECONNECT_MS * 2 ** Math.min(this.failures++, 4));
        const delay = Math.min(MAX_RECONNECT_MS, Math.round(base * (0.8 + 0.4 * this.random())));
        this.log('reconnect_scheduled', { delayMs: delay });
        this.retry = this.setTimer(() => {
            this.retry = null;
            this.connect();
        }, delay);
    }

    armWatchdog(socket) {
        this.clearTimer(this.watchdog);
        this.watchdog = this.setTimer(() => {
            if (this.socket === socket && this.running) {
                this.log('server_ping_timeout');
                this.ready = false;
                socket.terminate();
            }
        }, PING_TIMEOUT_MS);
    }

    connect() {
        if (!this.running || this.socket) return;
        let socket;
        try {
            socket = new this.WebSocket(this.config.serverUrl, [SUBPROTOCOL], {
                headers: {
                    Authorization: 'Bearer ' + this.config.gatewayKey,
                    'X-Gateway-ID': this.config.gatewayId
                },
                rejectUnauthorized: true,
                followRedirects: false,
                handshakeTimeout: 10000,
                perMessageDeflate: false,
                maxPayload: 4096,
                autoPong: true
            });
        } catch {
            this.log('socket_create_failed');
            this.schedule();
            return;
        }
        this.socket = socket;
        this.ready = false;
        let openedAt = null;
        const inbound = new TokenBucket(20, 40, this.now);
        const current = () => this.running && this.socket === socket;
        socket.on('open', () => {
            if (!current()) return;
            if (socket.protocol !== SUBPROTOCOL) {
                this.log('subprotocol_rejected');
                socket.terminate();
                return;
            }
            openedAt = this.now();
            this.ready = true;
            this.stats.connections++;
            this.log('publisher_connected');
            this.armWatchdog(socket);
        });
        socket.on('ping', () => {
            // ws handles the pong control frame automatically.
            if (current() && this.ready) this.armWatchdog(socket);
        });
        socket.on('message', () => {
            if (!current()) return;
            this.stats.inboundFrames++;
            // No public commands or data are processed by a gateway.
            // Never log server-provided contents, which may contain secrets.
            if (!inbound.take()) {
                this.log('server_message_rate_exceeded');
                this.ready = false;
                socket.terminate();
            }
        });
        socket.on('error', () => {
            if (!current()) return;
            this.ready = false;
            this.log('socket_error');
            // ws emits close after an unsuccessful handshake or transport
            // termination. Never retry here as well as in close.
        });
        socket.on('close', () => {
            if (!current()) return;
            this.ready = false;
            this.socket = null;
            this.clearTimer(this.watchdog); this.watchdog = null;
            if (openedAt !== null && this.now() - openedAt >= STABLE_MS) this.failures = 0;
            this.log('publisher_disconnected');
            this.schedule();
        });
    }

    publish(text) {
        const socket = this.socket;
        if (!this.ready || !socket || socket.readyState !== OPEN) {
            this.stats.offlineDrops++;
            return false;
        }
        if (socket.bufferedAmount + Buffer.byteLength(text) > MAX_BACKLOG) {
            this.stats.backpressureDrops++;
            return false;
        }
        try {
            socket.send(text, { binary: false }, (err) => {
                if (err) {
                    this.stats.sendErrors++;
                    if (this.socket === socket) {
                        this.ready = false;
                        socket.terminate();
                    }
                } else this.stats.sent++;
            });
            return true;
        } catch {
            this.stats.sendErrors++;
            this.ready = false;
            socket.terminate();
            return false;
        }
    }
}
