# netChimes receive adapter (rfm9x 2.0.0-netchimes.2)

Derived from Andreas Reich's MIT-licensed rfm9x 2.0.0 package:
https://registry.npmjs.org/rfm9x/-/rfm9x-2.0.0.tgz
See LICENSE for the upstream copyright and license. The original SPI/GPIO
dependencies and public initialization API remain in place.

Local changes:
- Force explicit headers at SF7–12. The existing enableCrcChecking
  option is retained but the receiver derives CRC presence from each header.
- Read RxDone, PayloadCrcError, ValidHeader and CrcOnPayload before clearing
  IRQ flags, while the radio is in standby. Read the FIFO at the current
  received-packet address. Failed CRCs never expose payload bytes.
- The receive event includes crcPresent (boolean) and crcValid (true or null).
  receiveError includes a reason, status and available radio metrics.
  Adapter I/O failures emit adapterError instead of an RF error.
- All actual reception events leave the radio in standby; the application
  must call startReceive again for both accepted and rejected receptions.
  A spurious edge without RxDone is rearmed internally and emits no event.
- Serialize RX IRQ, FIFO, rearm and health operations in rx-loop.js.
  The watchdog may process latched RxDone even without a DIO0 edge,
  re-arm an incorrect receive mode, or request a supervised process
  restart on an adapter fault. Full initialization pulses reset and
  reopens hardware access; no host reboot is requested.
- Packet RSSI uses the SX127x nominal HF/LF offsets and negative-SNR
  correction, rather than the upstream fixed -137 offset. Absolute RSSI
  calibration still depends on the board and must be bench-verified.

Register reference: Semtech SX1276/77/78/79 datasheet rev.6, p.30 and
register descriptions: https://static6.arrow.com/aropdfconversion/5ef56010d4f66c83ba812183cafc1894cc4ff6b7/ds_sx1276-7-8-9_w_app_v6.pdf
