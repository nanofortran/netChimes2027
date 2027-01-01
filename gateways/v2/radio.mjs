import { classifyReception, classifyRadioError, TokenBucket } from './packets.mjs';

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
            crcVerified: 0, crcUnchecked: 0, crcFailures: 0, rxErrors: 0,
            invalidDrops: 0, rateDrops: 0, overlapDrops: 0 };
        this.handler = packet => { void this.receive(packet); };
        this.errorHandler = packet => { void this.receive(packet, true); };
        this.adapterErrorHandler = () => {
            if (!this.closed) { this.stop(); this.onFatal(); }
        };
    }

    async start() {
        await this.device.init(radioOptions(this.config));
        this.device.on('receive', this.handler);
        this.device.on('receiveError', this.errorHandler);
        this.device.on('adapterError', this.adapterErrorHandler);
        await this.device.startReceive();
    }

    stop() {
        this.closed = true;
        this.device.removeListener?.('receive', this.handler);
        this.device.removeListener?.('receiveError', this.errorHandler);
        this.device.removeListener?.('adapterError', this.adapterErrorHandler);
    }

    async receive(packet, radioError = false) {
        if (this.closed) return;
        this.stats.received++;
        // Driver metadata, not user-supplied RF JSON. Fail closed if a
        // rejected CRC somehow reaches the normal receive callback.
        const crcFailure = packet?.reason === 'crc_failure' || packet?.crcValid === false;
        const rejected = radioError || crcFailure || packet?.accepted === false ||
            (packet?.crcPresent === true && packet?.crcValid !== true);
        if (crcFailure) this.stats.crcFailures++;
        else if (rejected) this.stats.rxErrors++;
        else if (packet?.crcPresent === true && packet?.crcValid === true) this.stats.crcVerified++;
        else this.stats.crcUnchecked++;
        // No additional software queue or concurrent radio rearming.
        if (this.busy) { this.stats.overlapDrops++; return; }
        this.busy = true;
        try {
            if (!this.total.take()) { this.stats.rateDrops++; return; }
            const frame = rejected ? classifyRadioError(packet, this.config) : classifyReception(packet, this.config);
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
