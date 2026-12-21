import { classifyReception, TokenBucket } from './packets.mjs';

// The rfm9x API and wiring follow the previously supplied hardware adapter.
// This component never initiates RF transmission.
export function radioOptions(config) {
    return {
        frequencyMhz: config.frequencyMhz,
        preambleLength: 8,
        bandwidthHz: 125000,
        codingRate: 5,
        spreadingFactor: 7,
        enableCrcChecking: config.enableCrcChecking,
        txPowerDb: 23, // retained driver init setting; receive-only application
        enableAgc: false,
        resetPin: 25,
        dio0Pin: 22,
        dio1Pin: 23,
        dio2Pin: 24,
        spiSpeedHz: 100000,
        txTimeoutMs: 2000
    };
}

export class RadioReceiver {
    constructor(device, publisher, config, { onFatal, now = () => performance.now() }) {
        this.device = device; this.publisher = publisher; this.config = config;
        this.onFatal = onFatal; this.closed = false; this.busy = false;
        this.total = new TokenBucket(20, 40, now);
        this.serendipity = new TokenBucket(1, 4, now);
        this.stats = { received: 0, sensor: 0, serendipity: 0,
            invalidDrops: 0, rateDrops: 0, overlapDrops: 0 };
        this.handler = packet => { void this.receive(packet); };
    }

    async start() {
        await this.device.init(radioOptions(this.config));
        this.device.on('receive', this.handler);
        await this.device.startReceive();
    }

    stop() {
        this.closed = true;
        this.device.removeListener?.('receive', this.handler);
    }

    async receive(packet) {
        if (this.closed) return;
        this.stats.received++;
        // No additional software queue or concurrent radio rearming.
        if (this.busy) { this.stats.overlapDrops++; return; }
        this.busy = true;
        try {
            if (!this.total.take()) { this.stats.rateDrops++; return; }
            const frame = classifyReception(packet, this.config);
            if (frame.kind === 'drop') {
                this.stats.invalidDrops++;
                return;
            }
            if (frame.kind === 'serendipity' && !this.serendipity.take()) {
                this.stats.rateDrops++;
                return;
            }
            this.stats[frame.kind]++;
            this.publisher.publish(frame.text);
        } catch {
            // Adapter faults are not corrupt RF data.
            this.stop();
            this.onFatal();
        } finally {
            try {
                if (!this.closed) await this.device.startReceive();
            } catch {
                this.stop();
                this.onFatal();
            } finally { this.busy = false; }
        }
    }
}
