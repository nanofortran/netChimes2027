import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createConfig, loadConfig, validateConfig, enrollmentRecord } from '../config.mjs';

function tmp(t) {
    const dir=fs.mkdtempSync(join(os.tmpdir(),'netchimes-test-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    return dir;
}
const settings={serverUrl:'wss://gateway.example.invalid',frequencyMhz:915};

test('credentials are unique, persistent, restricted and never overwritten', t => {
    const dir=tmp(t), file=join(dir,'one.json');
    const a=createConfig(file,settings), b=createConfig(join(dir,'two.json'),settings);
    assert.equal(a.enableCrcChecking,true);
    assert.equal(validateConfig({...a,enableCrcChecking:false}).enableCrcChecking,false);
    assert.notEqual(a.gatewayId,b.gatewayId);
    assert.notEqual(a.gatewayKey,b.gatewayKey);
    assert.match(a.gatewayKey,/^[a-f0-9]{64}$/);
    assert.equal(fs.statSync(file).mode&0o777,0o600);
    assert.deepEqual(loadConfig(file),a);
    assert.throws(()=>createConfig(file,settings),{code:'EEXIST'});
    assert.deepEqual(loadConfig(file),a);
    const record=enrollmentRecord(a);
    assert.deepEqual(record,{gateway_id:a.gatewayId,
        key_hash:createHash('sha256').update(a.gatewayKey,'utf8').digest('hex')});
    assert.ok(!JSON.stringify(record).includes(a.gatewayKey));
});
test('insecure file permissions and symlinks are rejected', t => {
    const dir=tmp(t), file=join(dir,'config.json');
    createConfig(file,settings);
    fs.chmodSync(file,0o644); assert.throws(()=>loadConfig(file));
    fs.chmodSync(file,0o600);
    const link=join(dir,'link.json'); fs.symlinkSync(file,link);
    assert.throws(()=>loadConfig(link));
});
test('reject insecure or credential-bearing endpoints and invalid credentials', t => {
    const config=createConfig(join(tmp(t),'config.json'),settings);
    for (const serverUrl of ['ws://test.invalid','wss://u:p@test.invalid',
        'wss://test.invalid/?token=placeholder','wss://test.invalid/#fragment']) {
        assert.throws(()=>validateConfig({...config,serverUrl}));
    }
    for (const patch of [{gatewayKey:'short'},{gatewayId:'invalid'},
        {frequencyMhz:NaN},{enableCrcChecking:'false'}]) {
        assert.throws(()=>validateConfig({...config,...patch}));
    }
});
