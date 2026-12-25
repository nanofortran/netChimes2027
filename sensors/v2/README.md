# hexNode v4.0 — native netChimes v2 LoRa sensor

**Experimental, awaiting compilation on the RAK4631 core and physical bench testing.**
Based on the working, user-supplied [hexNode_v3_5b](../legacy/hexNode_v3_5b/hexNode_v3_5b.ino)
sketch (September 2026). The original is preserved unmodified. No gateway
credentials, Wi-Fi credentials or hard-coded installation identities belong
in the sensor firmware.

## Hardware and build

Open `hexNode_v4_0/hexNode_v4_0.ino` in the Arduino IDE, keeping `protocol.h`
in the same sketch directory. Use the same RAK4631 nRF52840 Arduino board
package, board selection, port and working library versions as v3.5b.
Dependencies (as used in that sketch): SX126x-RAK4630, SPI/Wire from the board
core, Adafruit MCP23008 (MCP23X08), AHTX0, VEML7700, ArduinoJson.
Use the original wiring, antenna and power supply. Do not replace the
original known-working sketch until a copy is safely retained.

Unchanged radio setup: 915 MHz (US), 22 dBm TX, 125 kHz, SF7, 4/5 coding,
8-symbol preamble, variable packet length, normal IQ and transmit CRC.
The gateway's receive-only RF settings are unchanged. Confirm regional
regulatory compliance and the frequency of the installed module/antenna.
INT is PIN_SERIAL2_RX; MCP inputs 0–5 active-low, with original 150 ms
debounce. ADC remains WB_A0, 3.0 V reference, 12 bits, 1.73 divider correction.
The 100 kHz I2C workaround is retained.

## What changed

- Unique ID: factory nRF52840 FICR DEVICEID, high 32-bit word first,
  exactly 16 lowercase hex digits. The server prefixes it with `nrf52840:`.
  No gateway-specific enrollment or group number is needed.
- Native wind `{"w":[id,2,switch,temperature,humidity,lux,voltage]}` and heartbeat
  `{"h":[id,2,temperature,humidity,lux,voltage]}` formats. Actual RF bytes
  are the JSON bytes only (no trailing NUL or newline).
- MCP channels 0–5 now map to public switches 1–6. v3.5b skipped channel
  zero in `send()`; it also sent the legacy array as id, set, chimeNum,
  which differs from some older packet definitions. The new format resolves
  that ambiguity. A released contact can trigger again; continuous held
  interrupts are suppressed using the original last-contact/debounce logic.
- The original battery percentage was not voltage. v4.0 sends approximate
  volts using the existing ADC/divider conversion, truncated to two decimal
  places; measure against a multimeter before depending on the value.
- Environment sampled on startup and every 10 minutes; sample again for each
  heartbeat. The loop task owns I2C reads instead of sharing the I2C bus
  with timer callbacks. Invalid samples are not serialized; wind can use
  the last valid sample, while heartbeats require a fresh valid reading.
- A 30-minute inactivity interval starts at initialization and restarts on
  each wind or heartbeat transmission attempt. Repeated heartbeats occur
  during continued inactivity. No LoRa acknowledgements or retransmission
  queue. Invalid heartbeat samples retry no more frequently than 10 seconds.
- Radio remains asleep between sends. A persistent payload buffer prevents
  overwrites while transmitting; there is one latest pending wind strike
  if the radio is busy, so additional overlapping strikes can replace it.
- The legacy 12-hour forced board reset and unused/null semaphore were
  removed: resets could interrupt idle timing, and callback I2C and
  semaphore operations were unsafe. The loop yields every RTOS tick rather
  than spinning continuously. Actual low-power behavior, I2C reliability,
  timing during idle sleep and long-running operation require measurement.

The original `hexNode_v3_5b` is the rollback sketch.

## Bench test

1. Compile and flash *one* test RAK4631 using the original board/library
   configuration. Open Serial Monitor at 115200 baud; note the hardware ID.
2. Run the enrolled v2 gateway. Confirm each physical switch, including MCP
   channel zero, produces a wind message (public switch 1 through 6).
3. Confirm a sensor with the canonical ID `nrf52840:<hardware-id>` appears
   automatically in the admin Sensors registry. Do not create a legacy alias.
4. Check receipt on a public v2 subscriber; verify temperature, humidity,
   illuminance and voltage against known values.
5. Test repeated activations of the same switch and holding a contact.
6. Let the sensor idle for 30 minutes; verify a heartbeat, no artificial
   wind strike, and updated last-seen. After a wind strike verify the timer
   starts again. Test another 30 minutes of inactivity.
7. Restart/reflash and verify the hardware ID remains exactly the same.
8. Observe RF reception, current draw, battery calibration, I2C stability,
   and long-duration reliability before wider deployment.

See [protocol draft 0.4](../../docs/netChimes-Protocol-v2.0-Draft-0.4.md)
and the [bench checklist](../../docs/netChimes-v2-Bench-Test-Checklist.md).

## Host-side checks (not a firmware build)

From this directory:

```sh
g++ -std=c++11 -Wall -Wextra -Werror tests/protocol_test.cpp -o /tmp/nc-protocol-test
/tmp/nc-protocol-test
node --test tests/wire.test.mjs
```

The host C++ test checks ID formatting, leading zeros, all six switch
numbers, elapsed-time boundaries and rollover. The Node test checks
illustrative native payloads against the actual v2 server decoder.
Neither test builds the Arduino sketch, exercises the radio driver,
measures current draw, or substitutes for a hardware test.
