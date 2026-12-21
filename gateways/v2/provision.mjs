import { parseArgs } from 'node:util';
import { createConfig, loadConfig, enrollmentRecord, DEFAULT_PATH } from './config.mjs';

try {
    const { values } = parseArgs({ options: {
        file: { type: 'string', default: DEFAULT_PATH },
        url: { type: 'string' }, frequency: { type: 'string' },
        record: { type: 'boolean' }
    }});
    const config = values.record
        ? loadConfig(values.file)
        : createConfig(values.file, {
            serverUrl: values.url, frequencyMhz: Number(values.frequency)
        });
    // Print only the ID and digest for manual registration, never the bearer.
    process.stdout.write(JSON.stringify(enrollmentRecord(config), null, 2) + '\n');
} catch (err) {
    // Avoid printing paths, config data, CLI input or exception internals.
    console.error(err.code === 'EEXIST'
        ? 'Configuration already exists. Use --record to recover its enrollment record.'
        : 'Provisioning failed. Check URL, frequency, local path and permissions.');
    process.exitCode = 1;
}
