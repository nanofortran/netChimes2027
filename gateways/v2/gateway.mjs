import { parseArgs } from 'node:util';
import { loadConfig, DEFAULT_PATH } from './config.mjs';
import { Publisher } from './transport.mjs';
import { RadioReceiver } from './radio.mjs';

let publisher, receiver, reporting;
function log(event, details = {}) {
    // Fixed event names and numeric counters only. Never log payloads,
    // credentials, errors from external libraries, or endpoint strings.
    console.log(JSON.stringify({ time: new Date().toISOString(), event, ...details }));
}
function shutdown(code) {
    clearInterval(reporting);
    receiver?.stop();
    publisher?.stop();
    process.exit(code);
}
process.once('SIGINT', () => shutdown(0));
process.once('SIGTERM', () => shutdown(0));

async function main() {
    const { values } = parseArgs({ options: {
        config: { type: 'string', default: DEFAULT_PATH }
    }});
    const config = loadConfig(values.config);
    const [{ default: WebSocket }, { default: rfm9x }] = await Promise.all([
        import('ws'), import('rfm9x')
    ]);
    publisher = new Publisher(config, { WebSocket, log });
    const device = new rfm9x();
    if (typeof device.checkReceiveHealth !== 'function') { log('radio_watchdog_missing'); shutdown(1); return; }
    receiver = new RadioReceiver(device, publisher, config, {
        log, onFatal: () => { log('radio_adapter_failure'); shutdown(1); }
    });
    await receiver.start();
    publisher.start();
    reporting = setInterval(() => log('status', {
        radio: receiver.stats, transport: publisher.stats
    }), 60000);
    log('gateway_started');
}

main().catch(() => { log('gateway_start_failed'); shutdown(1); });
