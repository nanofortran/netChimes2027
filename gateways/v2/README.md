# netChimes gateway v2 — v0.2.1

Receive-only LoRa-to-WebSocket gateway for Raspberry Pi / Orange Pi,
implemented against [netChimes Protocol v2.0 Draft 0.3](../../docs/netChimes-Protocol-v2.0-Draft-0.3.md).
The [legacy gateway](../legacy/) remains unchanged.

**Status:** implementation and dependency-free simulated tests pass.
The mixed-CRC receive path has host-side register and gateway simulation
tests. Native driver build, physical LoRa reception, rearming and RSSI
calibration still require a bench test on the target board. Do not replace
a working gateway until the new release has been tested.

## Responsibilities

- Receive and relay compact native wind (`w`) and heartbeat (`h`)
  JSON, plus legacy `data` packets. Preserve 64-bit sensor identifiers
  as strings; no local identity assignment, grouping, deduplication or
  sensor-heartbeat generation.
- Use authenticated WSS with the `netchimes.v2` subprotocol. The
  gateway ID and bearer key are sent only in the upgrade headers.
- Generate `{"s":1}` from CRC-failed/invalid radio receptions or undecodable
  radio payloads, never from SPI/GPIO faults or network errors.
  Drop RF packets containing a reserved gateway `s` or control key.
- Forward unsupported but parseable sensor objects to the server for
  diagnosis. The server remains responsible for complete schema,
  version, authorization, decoder and identity validation.
- Optionally append trusted driver RSSI/SNR as `r`. Discard any
  sensor-supplied radio metadata.

## Install as a systemd service (experimental Raspberry Pi installer)

The new installer targets Raspberry Pi OS / Debian-based Linux with systemd.
It has **not yet been run on an actual Pi**. For the first bench test, keep
the legacy gateway available and use a staged v2 server, not the existing
public endpoint. Do not run both gateway applications against the same radio.

See [gateway operator help](HELP.md) for service commands, enrollment,
configuration and troubleshooting. It is installed with each release and
can be viewed on the Pi using `less /opt/netchimes-gateway/current/HELP.md`.

### 1. Prepare the Pi

Install system-wide Git, Node.js **22 or newer**, npm, build tools and Python
for possible native npm builds. Check `node --version` and `npm --version`.
A Node installation available only via nvm in your shell is not sufficient;
the systemd service deliberately uses the system-wide executable.

```sh
sudo apt update
sudo apt install git build-essential python3 ca-certificates
```

Enable SPI through `sudo raspi-config` → Interface Options → SPI and reboot
if needed. Check for `/dev/spidev*`. The radio wiring, SPI/GPIO permissions,
Pi model, native driver and operating system combination still require
verification. See [Raspberry Pi configuration documentation](https://www.raspberrypi.com/documentation/computers/configuration.html).
If the required GPIO/SPI groups are absent or the driver cannot access
hardware, diagnose permissions rather than running the gateway as root.

### 2. Install and provision

Clone the repository using your normal GitHub access, then:

```sh
git clone https://github.com/nanofortran/netChimes2027.git
cd netChimes2027/gateways/v2
bash install.sh --check
sudo bash install.sh --url wss://gateway.example.invalid:7778 --frequency 915
```

Replace the example URL with the actual **staged v2 WSS root endpoint**
(default test-server port 7778; use the port configured on your server) and
confirm the appropriate RF frequency (915 MHz is an example for US hardware).
The installer uses your invoking non-root account to install dependencies
and run tests. It creates a dedicated system user `netchimes-gateway`,
adds existing OS `spi` and `gpio` groups, and installs root-owned releases
under `/opt/netchimes-gateway/releases/`. The selected release is
`/opt/netchimes-gateway/current`. The persistent private configuration
is `/var/lib/netchimes-gateway/gateway.local.json` (0600, service-owned,
in a 0700 directory). The installer never copies a pre-existing config
from the checkout, and never overwrites an already provisioned identity.
Node/npm and OS prerequisites are not installed automatically.

**The installer does not enable or start the service.** Enrollment and
initial hardware testing remain explicit.

### 3. Enroll the installed gateway

For the first bench test, manual registration is the simplest alternative:
display the enrollment record (only UUID and digest, never the bearer):

```sh
sudo -u netchimes-gateway /usr/bin/env node \
  /opt/netchimes-gateway/current/provision.mjs \
  --file /var/lib/netchimes-gateway/gateway.local.json --record
```

Register the UUID and digest in the administrator's Gateways → Manual
registration form, or use the local server administration CLI. Transfer
the record privately.

Alternatively, generate a one-time invitation in the administrative
interface, then save it on the Pi without echoing it or placing it in
shell history:

```sh
sudo -u netchimes-gateway bash -c 'umask 077; IFS= read -rs -p "Invitation: " token; printf "\\n" >&2; printf "%s\\n" "$token" > /var/lib/netchimes-gateway/invitation.txt'
sudo -u netchimes-gateway /usr/bin/env node \
  /opt/netchimes-gateway/current/enroll.mjs \
  --file /var/lib/netchimes-gateway/gateway.local.json \
  --url https://enrollment.example.invalid:8444/enroll \
  --invitation-file /var/lib/netchimes-gateway/invitation.txt \
  --name "Test Pi" --site "Bench test"
# Remove the invitation file only after successful enrollment.
sudo -u netchimes-gateway rm /var/lib/netchimes-gateway/invitation.txt
```

Use your actual trusted HTTPS enrollment endpoint; it is distinct from WSS.
No sensor enrollment is necessary.

### 4. Test and enable the service

Start it without enabling boot startup first:

```sh
sudo systemctl start netchimes-gateway.service
sudo systemctl status netchimes-gateway.service
sudo journalctl -u netchimes-gateway.service -f
```

Confirm the radio opens, the gateway connects using WSS, a wind packet
arrives at the v2 server and a listener receives it. Check the admin
diagnostics, verify heartbeat receipt and test reconnection. When satisfied:

```sh
sudo systemctl enable netchimes-gateway.service
sudo reboot
```

After reboot check status and logs again. Verify that the registered
gateway UUID is unchanged. The unit runs unprivileged, starts after
network-online.target and restarts on failure with a 10-second delay.
The gateway has its own WSS reconnect logic. To stop the test or return
to the legacy gateway, use `sudo systemctl disable --now netchimes-gateway.service`.
Do not delete the private configuration when stopping.

### 5. Update without re-provisioning

From the same checkout:

```sh
git pull --ff-only
cd gateways/v2
readlink -f /opt/netchimes-gateway/current  # retain the known-good path
sudo bash install.sh
sudo systemctl restart netchimes-gateway.service
```

Run the commands from the repository root before changing into
`gateways/v2`, or omit the second `cd` if already in that directory.
Reinstallation with no flags keeps the identity, key, URL, frequency and
other settings unchanged. The installer builds and tests a fresh release
before switching the `current` symlink; it does not interrupt a running
process. Restart explicitly only when ready. Previous release directories
are retained for rollback. The new installer records the previously
selected release at `/opt/netchimes-gateway/previous`. To switch back, see
[operator help](HELP.md#rollback-an-installed-gateway). Never remove the
current or previous release, or the private state directory.
If a manual/legacy gateway was separately provisioned, the installer does
not automatically import that identity: coordinate migration before
creating a new one. Never copy the same identity to multiple Pis.

For tomorrow's test record the Pi model and OS, Node/npm versions, installed
dependency versions, GPIO/SPI access, installer output, service status,
connection and radio counters and reboot/reconnect behavior. Never share
the gateway configuration, private keys or enrollment tokens.

## Manual development installation

Use a current maintained Node.js release (22 or newer), a compatible
rfm9x installation and the appropriate LoRa radio attached to the Pi.

```sh
cd gateways/v2
npm install
npm test
```

The package uses ws 8.x (8.18 or newer) and a local, MIT-licensed
receive-side adaptation of rfm9x 2.0.0 in [vendor/rfm9x](vendor/rfm9x).
The installer copies the vendor package and tests into the release; npm
resolves this local package, not an arbitrary upstream rfm9x version.
Verify the native dependencies and retain the generated lockfile once
a compatible installation is established.

The tests run without installing either dependency, because fake radio
and socket objects are injected. No Wi-Fi passwords, server endpoint,
gateway secret or production configuration is distributed.

## Provision once per gateway

The local provisioner generates a UUIDv4 and 256 random bits, encoded as
64 lowercase hexadecimal characters. It writes a new file exclusively,
owned by the gateway process's user, with mode 0600; the process rejects
symlinks, group/world access, invalid credentials and non-WSS endpoints.

For example (replace the fictitious URL and confirm the deployment's frequency):

```sh
mkdir -p "$HOME/.config/netchimes"
chmod 700 "$HOME/.config/netchimes"
npm run provision -- --file "$HOME/.config/netchimes/gateway.local.json" \
  --url wss://gateway.example.invalid --frequency 915
```

Run only once per physical gateway installation. It prints an enrollment
record containing `gateway_id` and `key_hash`, not the bearer key.
Give the record to the administrator through an appropriate private
channel for manual registration in the v2 server, or use the invitation workflow below. The digest is
SHA-256 of the exact UTF-8 bearer string (64 hex characters), encoded
as lowercase hex, not a hash of the decoded 32 bytes. This is an explicit
v0.1.0 encoding convention the server must match.

An existing configuration is never overwritten. Recover its enrollment
record with:

```sh
npm run provision -- --file "$HOME/.config/netchimes/gateway.local.json" --record
```

Copying the same configuration to multiple active gateways would give
them the same identity; do not do this. Keep the file outside the
checkout, restrict access and protect its backup. The v2 server now offers an optional HTTPS enrollment service.
See [administrative web setup](../../servers/v2/admin-web/README.md).

### Enroll using an administrator invitation

After provisioning, obtain a one-time invitation from the administrator.
Save it in a private local file (mode 0600, owned by the gateway user),
outside the checkout. Do not put the token on the command line or in logs.

```sh
npm run enroll -- --file "$HOME/.config/netchimes/gateway.local.json" \
  --url https://enrollment.example.invalid:8444/enroll \
  --invitation-file "$HOME/.config/netchimes/invitation.txt" \
  --name "Example gateway" --site "Example site"
```

Use the actual administrator-provided endpoint with a trusted certificate.
Only the UUID, digest and invitation are sent, not the gateway bearer.
The utility refuses non-HTTPS endpoints and redirects. Retry the same
identity/token before expiration if acknowledgement was lost. Remove the
invitation file after success. Enrollment does not change the WSS URL or
credentials in the local configuration.

## Start

After the gateway record has been registered and a compatible v2 server is
available:

```sh
npm start -- --config "$HOME/.config/netchimes/gateway.local.json"
```

The transport requests `netchimes.v2`, checks the selected subprotocol,
keeps TLS certificate checks enabled, refuses redirects, and sends
`Authorization: Bearer ...` and `X-Gateway-ID` headers. There is no
legacy greeting, token in URL, application heartbeat or publish envelope.
The server's WebSocket ping frames are answered by the ws library.

On loss of connection, retry after approximately 5 seconds with jitter
and exponential backoff capped at 60 seconds. A 75-second server-ping
watchdog terminates stale sockets. No offline queue is maintained; live
events received while disconnected are dropped. Send completion means
local transport completion, not server acknowledgement. Radio reception
continues while the network is disconnected.

## Radio

The gateway receives both CRC-enabled and CRC-free LoRa P2P packets on
the same frequency, bandwidth and spreading factor. It explicitly uses
variable-length headers at SF7 (SF6 cannot use this mode). The header
indicates whether the payload has a CRC; the SX127x uses that information
rather than requiring an identical local CRC setting on the receiver.

| Reception | Action |
| --- | --- |
| Valid header, no payload CRC | Forward normally; count crcUnchecked |
| Valid header, CRC present and valid | Forward normally; count crcVerified |
| CRC failure | Discard payload entirely; count crcFailures; generate rate-limited serendipity |
| Other invalid completed RF reception | Count rxErrors; generate rate-limited serendipity |
| Adapter SPI/GPIO fault | Fatal/restart, never serendipity |

The driver snapshots the IRQ and CRC-present bits before clearing IRQs and
reads the FIFO from the received packet's actual address. The gateway
rearms after success, rejection or rate limiting. No radio transmission,
acknowledgement, firmware-version change or JSON checksum field is added.
No-CRC traffic retains its historical corruption risk.

The legacy config property `enableCrcChecking` is still accepted (existing
false values remain valid); fresh configuration sets it true. In explicit
header receive mode neither value disables checking CRC-bearing packets
nor rejects CRC-free packets. No re-provisioning is needed. CRC status is
local trusted driver metadata, logged as counters, not an RF JSON field.
The gateway's once-per-minute status reports `crcVerified`, `crcUnchecked`,
`crcFailures`, and `rxErrors`; the existing 1/sec, burst 4 serendipity limit
applies across all failure types. The server receives the existing
`{"s":1}` event, optionally with radio metrics, not a fictitious sensor.

`radioDiagnostics` remains opt-in (false by default). When enabled, the
gateway uses the driver's numeric `rssiDb` and `snrDb` fields, with the
SX127x nominal band-dependent RSSI offsets and signed SNR. Missing metrics
become null; omit the array when neither is available. Verify the board's
absolute RSSI calibration on hardware. Do not trust sensor-supplied metrics.

## Messages

```json
{"w":["0123456789abcdef",2,3,9.2,79,97.22,0]}
{"h":["0123456789abcdef",2,9.2,79,97.22,0]}
{"data":[1,3,1,9.2,79,97.22,0]}
{"s":1}
```

These are separate individual messages. A sensor cannot supply an
authenticated serendipity event or trusted radio metrics. Malformed UTF-8
or malformed JSON yields serendipity; syntactically valid unsupported
objects are sent for server diagnosis, unless containing reserved keys or
multiple recognized event keys. Non-object JSON and overlength payloads
are discarded. No server-side decoding or sensor heartbeat timing occurs
in this code.

## Provisional operational limits

| Limit | Value |
|---|---:|
| Radio payload | 255 bytes |
| All RF events | 20/sec, burst 40 |
| Serendipity events, within all RF events | 1/sec, burst 4 |
| Outbound WebSocket backlog | 64 KiB |
| Inbound WebSocket message size | 4 KiB |
| Inbound application frames | 20/sec, burst 40 |
| WSS handshake timeout | 10 seconds |
| Server ping watchdog | 75 seconds |
| Reconnect | 5 seconds nominal, bounded to 60 seconds |

These are conservative starting values requiring field measurement.
There is one receive handler/rearm in flight; overlapping receptions
are counted and dropped instead of accumulating software work.
The gateway prints fixed event names and counters every 60 seconds,
not raw payloads, server replies, endpoint strings or credentials.
### Radio health watchdog (gateway 0.2.2)

Independent of WebSocket pings and wind/sensor heartbeats, the receive
adapter checks the RFM9x every five seconds when not engaged in a receive
transaction. Health reads inspect hardware version (0x12), LoRa continuous
receive mode and latched RxDone. Normal packet handling remains
GPIO-interrupt driven; the health check never transmits or requires RF
activity. Register and FIFO operations are serialized.

- Wrong receive mode: re-arm the modem and verify mode, without restarting
  the service.
- Latched RxDone without a GPIO notification: read the completed frame
  through the existing CRC-aware decoder and re-arm the GPIO monitor.
  Three consecutive missed notifications without a successful interrupt
  trigger a service restart, rather than relying indefinitely on polling.
- SPI readback error, loss of LoRa mode, stalled initialization or radio
  operation: log the fault and exit nonzero. Initialization is bounded
  to ten seconds; radio rearm and health operations to three seconds.
  A stalled IRQ transaction is detected by the next health check
  once it has been outstanding for three seconds. No concurrent SPI retry
  is issued against an unresolved operation.
- systemd restarts only the gateway process after ten seconds. The existing
  driver initialization pulses the radio reset pin and reopens SPI/GPIO.
  No host reboot, protocol change, sensor firmware change or enrollment
  is required. True persistent hardware faults may continue to fail and
  require intervention; a frozen Node event loop or OS is outside the
  scope of this in-process watchdog.

Per-minute status includes healthChecks, healthBusy, radioRearms,
missedInterrupts, radioFaults, radioTimeouts, lastReceivedAt and
lastHealthyAt. Recovery events are also logged immediately with fixed fault reason codes. A silent
network is not a fault. Missed-interrupt recovery may forward a frame
up to one watchdog interval later; radio downtime can lose packets.
Adapter faults alone never generate serendipity.

Rollback: the existing installer retains the previous release including
its native dependencies. Run
`sudo bash /opt/netchimes-gateway/current/rollback.sh` to stop the service,
select the previous release and start it again without modifying identity
or configuration. The systemd unit is unchanged in this revision.

## Tests and next steps

Run `npm test` to check credentials and file permissions, exact wire
examples, legacy/unsupported packets, spoofing, diagnostics, rate limits,
reconnect/backpressure, the requested TLS/subprotocol settings and radio
receive rearming, serialized register probes, missed interrupts, hung SPI
operations and bounded process recovery. Tests use Node's built-in test runner.

Still to validate on the target Pi and a staged v2 server:

1. Dependency versions, native hardware init, interleaved CRC-free/CRC-valid
   reception, CRC-failure serendipity and rearm. Verify that the local package
   reports rfm9x@2.0.0-netchimes.1.
2. Actual authenticated WSS upgrade; wrong/expired certificate,
   wrong subprotocol, invalid/revoked key and redirect rejection.
3. Server ping/pong, reconnect, no offline replay and active revocation.
4. Native and legacy sensor packets, interference and diagnostics.
5. Manual registration and invitation workflow with the staged server.
6. Long runs with radio and server faults, logging and supervised restarts.

References: [ws API documentation](https://github.com/websockets/ws/blob/master/doc/ws.md).
