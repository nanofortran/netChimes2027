// SX1276/77/78/79 datasheet rev.6 (2019): explicit headers p.30,
// IRQ flags, RegHopChannel and packet RSSI/SNR register descriptions.
export function decodeRxStatus(irqFlags, hopChannel) {
    const rxDone = !!(irqFlags & 0x40);
    const crcError = !!(irqFlags & 0x20);
    const validHeader = !!(irqFlags & 0x10);
    const crcPresent = !!(hopChannel & 0x40);
    if (!rxDone) return {accepted:false, reason:'no_rx_done', crcPresent:null, crcValid:null};
    if (crcError) return {accepted:false, reason:'crc_failure', crcPresent:validHeader?crcPresent:null, crcValid:false};
    if (!validHeader) return {accepted:false, reason:'invalid_header', crcPresent:null, crcValid:null};
    return {accepted:true, crcPresent, crcValid:crcPresent?true:null};
}

export function packetMetrics(rssi, snr, frequencyMhz) {
    // Packet SNR is signed Q4; SX1276 packet RSSI uses HF/LF offsets.
    const snrDb = ((snr & 0x80) ? snr - 256 : snr) / 4;
    const rssiDb = (frequencyMhz > 525 ? -157 : -164) + rssi + Math.min(snrDb, 0);
    return {rssiDb, snrDb};
}


// Read one completed packet through an injected SPI adapter. The hardware
// must be in standby while the registers and FIFO are sampled. Keeping this
// separate from GPIO/SPI initialization lets tests exercise the real path.
export async function readCompletedReception(io, frequencyMhz) {
    const flags=await io.readByte(0x12); // IRQ_FLAGS
    const hop=await io.readByte(0x1C);   // HOP_CHANNEL
    const status=decodeRxStatus(flags, hop);
    if(status.reason==='no_rx_done')return {event:null,packet:status};
    const snr=await io.readByte(0x19);
    const rssi=await io.readByte(0x1A);
    const packet={...status,...packetMetrics(rssi,snr,frequencyMhz)};
    if(!status.accepted)return {event:'receiveError',packet};
    const length=await io.readByte(0x13);
    const address=await io.readByte(0x10); // FIFO_RX_CURRENT_ADDR
    await io.writeByte(0x0D,address);
    packet.payload=await io.readBuffer(0x00,length);
    return {event:'receive',packet};
}
