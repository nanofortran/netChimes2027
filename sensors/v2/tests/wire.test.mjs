import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeIngress, publicEvent} from '../../../servers/v2/protocol.mjs';

const id = '0123456789abcdef';
const at = '2026-12-25T20:00:00.000Z';
test('native sensor wind messages: all six switches, canonical ID and volts', () => {
    for (let n = 1; n <= 6; n++) {
        const payload = {w:[id,2,n,9.2,79,97.22,3.84]};
        const result = publicEvent(decodeIngress(payload), at);
        assert.equal(result.kind, 'wind');
        assert.deepEqual(result.data, ['nrf52840:'+id,n,9.2,79,97.22,3.84]);
    }
});
test('idle heartbeat is not a wind strike', () => {
    const result = publicEvent(decodeIngress({h:[id,2,9.2,79,97.22,3.84]}), at);
    assert.equal(result.kind, 'heartbeat');
    assert.deepEqual(result.data, ['nrf52840:'+id,null,9.2,79,97.22,3.84]);
});

test('gateway CRC error wire event is independent of sensor identities',async()=>{
    const {classifyRadioError}=await import('../../../gateways/v2/packets.mjs');
    const message=classifyRadioError({
        reason:'crc_failure',crcValid:false,crcPresent:true,
        payload:Buffer.from('{"w":["cba740f6dd6b41d8",2,5,1.49,83.75,0,3.51]}'),
        rssiDb:-110,snrDb:-8
    },{radioDiagnostics:true});
    const event=decodeIngress(JSON.parse(message.text));
    assert.deepEqual(event,{kind:'serendipity',rssi:-110,snr:-8});
    assert.deepEqual(publicEvent(event,at),{type:'serendipity',received_at:at});
    assert(!message.text.includes('cba740f6dd6b41d8'));
});
