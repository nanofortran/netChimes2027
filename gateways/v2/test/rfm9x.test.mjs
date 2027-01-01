import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decodeRxStatus,packetMetrics,readCompletedReception} from '../vendor/rfm9x/rx-status.js';

test('SX127x explicit-header IRQ flags: unchecked, valid and failed CRC',()=>{
    // RxDone (0x40), ValidHeader (0x10), PayloadCrcError (0x20).
    assert.deepEqual(decodeRxStatus(0x50,0),{accepted:true,crcPresent:false,crcValid:null});
    assert.deepEqual(decodeRxStatus(0x50,0x40),{accepted:true,crcPresent:true,crcValid:true});
    assert.deepEqual(decodeRxStatus(0x70,0x40),{accepted:false,reason:'crc_failure',crcPresent:true,crcValid:false});
    assert.equal(decodeRxStatus(0x70,0).accepted,false);
    assert.equal(decodeRxStatus(0x40,0x40).reason,'invalid_header');
    assert.equal(decodeRxStatus(0x10,0x40).reason,'no_rx_done');
    assert.equal(decodeRxStatus(0x58,0x40).accepted,true); // unrelated IRQ bit
});
test('nominal HF/LF RSSI and signed packet SNR',()=>{
    assert.deepEqual(packetMetrics(66,30,915),{rssiDb:-91,snrDb:7.5});
    assert.deepEqual(packetMetrics(55,224,915),{rssiDb:-110,snrDb:-8});
    assert.deepEqual(packetMetrics(70,0,433),{rssiDb:-94,snrDb:0});
});


test('hardware read path discards a CRC error without touching FIFO, then reads the correct next packet address',async()=>{
    const reads=[], writes=[], buffers=[];
    const regs=new Map([[0x12,0x70],[0x1c,0x40],[0x19,224],[0x1a,55],[0x13,3],[0x10,93]]);
    const io={
        readByte:async address=>{reads.push(address);return regs.get(address);},
        writeByte:async(address,value)=>writes.push([address,value]),
        readBuffer:async(address,length)=>{buffers.push([address,length]);return Buffer.from('abc');}
    };
    const invalid=await readCompletedReception(io,915);
    assert.equal(invalid.event,'receiveError');assert.equal(invalid.packet.reason,'crc_failure');
    assert.equal(invalid.packet.payload,undefined);assert.deepEqual(reads,[0x12,0x1c,0x19,0x1a]);
    assert.deepEqual(writes,[]);assert.deepEqual(buffers,[]);
    regs.set(0x12,0x50);reads.length=0;
    const valid=await readCompletedReception(io,915);
    assert.equal(valid.event,'receive');assert.equal(valid.packet.crcValid,true);
    assert.deepEqual(writes,[[0x0d,93]]);assert.deepEqual(buffers,[[0x00,3]]);
    assert.equal(valid.packet.payload.toString(),'abc');
    regs.set(0x1c,0);
    const unchecked=await readCompletedReception(io,915);
    assert.equal(unchecked.event,'receive');assert.equal(unchecked.packet.crcPresent,false);
    assert.equal(unchecked.packet.crcValid,null);
    regs.set(0x12,0);reads.length=0;
    const edge=await readCompletedReception(io,915);
    assert.equal(edge.event,null);assert.deepEqual(reads,[0x12,0x1c]);
});
