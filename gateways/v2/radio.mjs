import { classifyReception, classifyRadioError, TokenBucket } from './packets.mjs';

export const HEALTH_INTERVAL_MS = 5000;
export const RADIO_TIMEOUT_MS = 3000;
export const INIT_TIMEOUT_MS = 10000;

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
    constructor(device, publisher, config, {
        onFatal, now = () => performance.now(), log = () => {},
        setTimer = setTimeout, clearTimer = clearTimeout,
        healthIntervalMs = HEALTH_INTERVAL_MS, timeoutMs = RADIO_TIMEOUT_MS,
        initTimeoutMs = INIT_TIMEOUT_MS
    }) {
        this.device = device; this.publisher = publisher; this.config = config;
        this.onFatal = onFatal; this.log=log; this.closed = false; this.busy = false;
        this.setTimer=setTimer; this.clearTimer=clearTimer;
        this.healthIntervalMs=healthIntervalMs;this.timeoutMs=timeoutMs;this.initTimeoutMs=initTimeoutMs;
        this.healthTimer=null;this.fatalReported=false;
        this.total = new TokenBucket(20, 40, now);
        this.serendipity = new TokenBucket(1, 4, now);
        this.stats = { received: 0, sensor: 0, serendipity: 0,
            crcVerified: 0, crcUnchecked: 0, crcFailures: 0, rxErrors: 0,
            invalidDrops: 0, rateDrops: 0, overlapDrops: 0,
            healthChecks: 0, healthBusy: 0, radioRearms: 0,
            missedInterrupts: 0, radioFaults: 0, radioTimeouts: 0,
            lastReceivedAt: null, lastHealthyAt: null };
        this.handler = packet => { void this.receive(packet); };
        this.errorHandler = packet => { void this.receive(packet, true); };
        this.adapterErrorHandler = error => {
            if (!this.closed) this.fatal('radio_adapter_fault',error);
        };
    }

    // A timeout is fatal, not a license to overlap an unresolved SPI
    // operation with another one. systemd starts a fresh process whose
    // driver init pulses the existing hardware reset pin.
    async bounded(operation, limit) {
        let timer;
        try {
            return await Promise.race([
                Promise.resolve().then(operation),
                new Promise((_,reject)=>{timer=this.setTimer(()=>{
                    const err=new Error('Radio operation timed out');err.radioTimeout=true;reject(err);
                },limit);})
            ]);
        } finally { this.clearTimer(timer); }
    }
    fatal(event, error) {
        if(this.closed||this.fatalReported)return;
        this.fatalReported=true;this.stats.radioFaults++;
        const reason=error?.radioTimeout?'timeout':
            ['stalled_operation','version_readback','lost_lora_mode','rearm_readback'].includes(error?.radioFault)
                ?error.radioFault:(error?'adapter_io':'receiver_fault');
        if(reason==='timeout'||reason==='stalled_operation')this.stats.radioTimeouts++;
        this.log(event,{reason,timeout:reason==='timeout'||reason==='stalled_operation'});
        this.stop();this.onFatal();
    }
    async start() {
        try {
            await this.bounded(()=>this.device.init(radioOptions(this.config)),this.initTimeoutMs);
            this.device.on('receive', this.handler);
            this.device.on('receiveError', this.errorHandler);
            this.device.on('adapterError', this.adapterErrorHandler);
            await this.bounded(()=>this.device.startReceive(),this.timeoutMs);
            if(!this.closed)this.scheduleHealth();
        } catch(error) {
            this.fatal('radio_start_failure',error);
            throw error;
        }
    }
    scheduleHealth() {
        if(this.closed||typeof this.device.checkReceiveHealth!=='function')return;
        this.healthTimer=this.setTimer(()=>{
            this.healthTimer=null;void this.checkHealth();
        },this.healthIntervalMs);
    }
    async checkHealth() {
        if(this.closed)return;
        try {
            this.stats.healthChecks++;
            // The driver serializes health reads against the IRQ/FIFO path.
            const result=await this.bounded(()=>this.device.checkReceiveHealth(),this.timeoutMs);
            if(this.closed)return;
            if(result==='interrupt_fault'){
                this.stats.missedInterrupts++;
                this.fatal('radio_repeated_missed_interrupts');
                return;
            }
            if(result==='busy')this.stats.healthBusy++;
            else {
                if(!['healthy','rearmed','missed_interrupt'].includes(result))throw Error('Unexpected health result');
                this.stats.lastHealthyAt=new Date().toISOString();
                if(result==='rearmed'){
                    this.stats.radioRearms++;this.log('radio_receive_rearmed');
                }else if(result==='missed_interrupt'){
                    this.stats.missedInterrupts++;this.log('radio_missed_interrupt_recovered');
                }
            }
        }catch(error){this.fatal('radio_health_failure',error);}
        finally{this.scheduleHealth();}
    }
    stop() {
        this.closed = true;
        this.clearTimer(this.healthTimer);this.healthTimer=null;
        this.device.removeListener?.('receive', this.handler);
        this.device.removeListener?.('receiveError', this.errorHandler);
        this.device.removeListener?.('adapterError', this.adapterErrorHandler);
    }

    async receive(packet, radioError = false) {
        if (this.closed) return;
        this.stats.received++;this.stats.lastReceivedAt=new Date().toISOString();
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
            this.fatal('radio_processing_failure');
        } finally {
            try {
                if (!this.closed) await this.bounded(()=>this.device.startReceive(),this.timeoutMs);
            } catch(error) {
                this.fatal('radio_rearm_failure',error);
            } finally { this.busy = false; }
        }
    }
}
