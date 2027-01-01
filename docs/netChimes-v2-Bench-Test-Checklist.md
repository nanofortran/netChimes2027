# netChimes v2 — first bench test
**Planned: December 23, 2026** · Ubuntu server first, Raspberry Pi second

The goal is to verify each part of the network independently before connecting
the complete system. Use a staged deployment, not the existing live service.
All checkboxes are initially untested. Stop at the first failure, retain the
error message, and resolve it before moving to the next dependent step.

Repository: https://github.com/nanofortran/netChimes2027  
Reference revision: `488ab359aa874a1b1679802a1c78bd91226bc6d7` or a later
reviewed revision on main.

## Before starting

- [ ] Existing netChimes service remains in place on its current port.
- [ ] Obtain a trusted TLS certificate chain and private key for the actual
      WSS hostname; obtain an appropriate certificate for the private admin
      HTTPS address. Do not use placeholder paths or disable TLS checks.
- [ ] Record the server's staging-network IP and matching DNS name, the
      Pi's IP, the Pi model, and the intended LoRa frequency.
- [ ] Have a working LoRa radio and a sensor with known packet format.
- [ ] Record the exact Git revision used on both machines.
- [ ] Do not share passwords, private keys, invitation tokens, or the contents
      of the gateway configuration.

Default staging ports: WSS **7778**, admin HTTPS **8443**, optional enrollment
HTTPS **8444** (disabled by default). Use other unused ports if necessary.
The admin listener should remain private. Restrict network access to the
test machines; do not change the existing production firewall/service blindly.

## A. Ubuntu server

### 1. Verify prerequisites

On the Ubuntu server:

```bash
node --version
npm --version
git --version
openssl version
sudo ss -ltnp
```

- [ ] Node.js is system-wide, version 24 or newer; npm and OpenSSL work.
- [ ] A normal login account has sudo access.
- [ ] Check that 7778 and 8443 are available, and note existing listeners.

If necessary on Ubuntu/Debian, install the missing basic prerequisites:

```bash
sudo apt update
sudo apt install git openssl ca-certificates
```

The installer does not install Node automatically; if the required system
version is missing, stop and install a maintained Node.js 24+ release.
An nvm-only installation will not be available to systemd.

### 2. Install and set the administrator password

```bash
git clone https://github.com/nanofortran/netChimes2027.git
cd netChimes2027/servers/v2
git rev-parse HEAD
bash install.sh --check
sudo bash install.sh
```

If the checkout already exists, pull the latest reviewed main revision
instead of cloning again. During the initial install, enter and confirm
your administrator password (at least 15 characters). Input is hidden.
Existing credentials are preserved on updates. To generate a random
password instead, use `sudo bash install.sh --generate-password`.

- [ ] Preflight succeeds.
- [ ] npm dependencies install; automated tests pass, including the
      loopback WSS and HTTPS tests. Stop if the installer fails.
- [ ] Admin credentials saved; no plaintext password in Git or logs.
- [ ] Two systemd units installed, not yet started or enabled.
- [ ] Operator help is available:

```bash
less /opt/netchimes-server-v2/current/HELP.md
```

### 3. Configure TLS and network addresses

Use your actual certificate/key paths. If the same certificate covers
both the WSS and admin DNS names, it may be copied to both destinations.

```bash
# Replace every /path/to/... before running.
sudo install -o netchimes-server-v2 -g netchimes-server-v2 -m 0600 \
  /path/to/wss-fullchain.pem /var/lib/netchimes-server-v2/tls/server-cert.pem
sudo install -o netchimes-server-v2 -g netchimes-server-v2 -m 0600 \
  /path/to/wss-private-key.pem /var/lib/netchimes-server-v2/tls/server-key.pem
sudo install -o netchimes-server-v2 -g netchimes-server-v2 -m 0600 \
  /path/to/admin-fullchain.pem /var/lib/netchimes-server-v2/tls/admin-cert.pem
sudo install -o netchimes-server-v2 -g netchimes-server-v2 -m 0600 \
  /path/to/admin-private-key.pem /var/lib/netchimes-server-v2/tls/admin-key.pem

sudoedit /etc/netchimes-server-v2/server.env
sudoedit /etc/netchimes-server-v2/admin.env
```

WSS example (replace the address with the server's actual reachable
staging-network address; default loopback cannot accept a remote Pi):

```ini
NETCHIMES_HOST=192.0.2.10
NETCHIMES_PORT=7778
```

Keep the other installed variables, including SQLite and TLS paths.
Use the Pi's reachable DNS name in its WSS URL, matching the certificate.

For admin, keep loopback if using a local browser or private tunnel.
The default `NETCHIMES_ADMIN_ORIGIN=https://127.0.0.1:8443` requires a trusted
certificate valid for that IP. If using a DNS certificate, change the origin
to the actual DNS name and ensure your private browser connection reaches
the admin listener by that name, via a private network or configured tunnel.
Do not bypass browser or Node certificate verification. The private test
network must permit the Pi's WSS connection and your admin access only as
needed. Leave remote invitation enrollment disabled for this first test.

- [ ] Both certificate/key pairs are valid for their intended names.
- [ ] Both env files agree on the same private SQLite path.
- [ ] WSS is reachable by the Pi; admin stays private.

### 4. Start and verify the server, then admin

```bash
sudo systemctl start netchimes-server-v2
sudo systemctl status netchimes-server-v2 --no-pager
sudo journalctl -u netchimes-server-v2 -n 50 --no-pager

sudo systemctl start netchimes-admin-v2
sudo systemctl status netchimes-admin-v2 --no-pager
sudo journalctl -u netchimes-admin-v2 -n 50 --no-pager

sudo ss -ltnp
```

Open the exact configured admin HTTPS origin in a browser and sign in.

- [ ] WSS logs show `server_started`.
- [ ] Admin logs show `admin_listener_started`.
- [ ] Both services are active and stay active (not continuously restarting).
- [ ] Admin login works. Overview, Gateways, Sensors, Collections, Diagnostics
      all open. A newly created database may initially contain no sensors.
- [ ] Existing legacy server continues running.

### 5. Start a temporary WebSocket listener (no credentials)

This is a protocol-v2 smoke-test client, independent of Pure Data. Run in
another terminal on the Ubuntu server, using a system-wide Node executable
and the installed ws dependency. Substitute the actual certificate-matching
hostname and port. If using a private CA, configure its trust explicitly
before connecting.

```bash
cd /opt/netchimes-server-v2/current
WSS_URL='wss://YOUR_ACTUAL_WSS_HOST:7778/' node --input-type=module <<'JS'
import WebSocket from 'ws';
const ws = new WebSocket(process.env.WSS_URL, 'netchimes.v2');
ws.on('open', () => {
  console.log('CONNECTED:', ws.protocol);
  ws.send(JSON.stringify({
    type:'request', request:'manifest', request_id:'bench-manifest'
  }));
  ws.send(JSON.stringify({
    type:'subscribe', mode:'set', sensors:['*'],
    channels:['wind','heartbeat','serendipity'],
    request_id:'bench-subscribe'
  }));
});
ws.on('message', data => {
  const received = Date.now();
  const msg = JSON.parse(data.toString());
  console.log(JSON.stringify(msg));
  if (msg.received_at && ['event','serendipity'].includes(msg.type)) {
    console.log('Server receipt to this listener (ms):',
                received - Date.parse(msg.received_at));
  }
});
ws.on('error', err => console.error('WSS error:',err.message));
ws.on('close', (code) => console.log('CLOSED:',code));
JS
```

- [ ] CONNECTED shows `netchimes.v2`, followed by a manifest and a
      subscriptions acknowledgement.
- [ ] Leave this terminal open for the Pi test.

The printed timing is a rough server-receipt-to-listener measure, not
LoRa-to-audio latency; run on the same server to avoid clock skew. It
does not establish hard-real-time behavior.

## B. Raspberry Pi gateway

### 6. Prepare the Pi

```bash
node --version
npm --version
git --version
cat /etc/os-release
ls -l /dev/spidev*
```

- [ ] System-wide Node 22 or newer.
- [ ] LoRa radio wiring is verified before power-on; SPI is enabled and
      the device is available.

If required on Raspberry Pi OS:

```bash
sudo apt update
sudo apt install git build-essential python3 ca-certificates openssl
sudo raspi-config
```

In raspi-config enable SPI under Interface Options, then reboot if necessary.
Do not have the legacy and v2 gateway applications simultaneously using the
same physical radio. Stop the known legacy process only when ready to use
that radio for the test; do not remove it.

Check TLS reachability from the Pi (substitute the real DNS name):

```bash
HOST=YOUR_ACTUAL_WSS_HOST
openssl s_client -connect "$HOST:7778" -servername "$HOST" \
  -verify_hostname "$HOST" -verify_return_error </dev/null
```

- [ ] Certificate validation succeeds and the staged endpoint is reachable.
      Do not proceed if it fails. This tests TLS, not the full WSS protocol.

### 7. Install and provision

```bash
git clone https://github.com/nanofortran/netChimes2027.git
cd netChimes2027/gateways/v2
git rev-parse HEAD
bash install.sh --check
sudo bash install.sh --url wss://YOUR_ACTUAL_WSS_HOST:7778 --frequency 915
```

Use the actual configured port and the correct RF frequency for the existing
sensor/radio (915 MHz is the US example, not a universal default).
If already provisioned with this installer, rerun without URL/frequency flags
to preserve its identity.

```bash
less /opt/netchimes-gateway/current/HELP.md
```

- [ ] Dependencies, simulated tests and installer succeed.
- [ ] Service account and private configuration created.
- [ ] Gateway not yet started.

### 8. Register the gateway manually

This first test deliberately avoids the optional invitation endpoint.

On the Pi:

```bash
sudo -u netchimes-gateway /usr/bin/env node \
  /opt/netchimes-gateway/current/provision.mjs \
  --file /var/lib/netchimes-gateway/gateway.local.json --record
```

The record contains the gateway UUID and key digest; privately transfer
these to the admin interface. In **Gateways → Manual registration** enter
the UUID, digest, name and optionally site. Do NOT supply the original
bearer key or copy the private config into the server.

- [ ] New gateway appears as active in the admin interface.
- [ ] Record the UUID for later restart/reconnect tests.

Native sensors do not need enrollment and do not authenticate against the
Pi. They will be discovered when valid native observations arrive.

### 9. Start the Pi gateway and verify connection

```bash
sudo systemctl start netchimes-gateway
sudo systemctl status netchimes-gateway --no-pager
sudo journalctl -u netchimes-gateway -f
```

- [ ] Logs show `gateway_started` then `publisher_connected`.
- [ ] Admin gateway last-seen updates; refresh the view.
- [ ] Server WSS listener remains connected.
- [ ] The Pi periodic status record appears (about once a minute).

## C. Sensor-to-listener test

### 10. Send wind and heartbeat observations

Activate the test chime. Keep the WebSocket listener, Pi journal, and admin
interface open. Record the sensor ID, switch number and times.

- [ ] Wind event arrives in the listener with a canonical sensor ID, kind,
      timestamp, switch and environmental data.
- [ ] Sensor appears in the admin registry after background persistence.
- [ ] Sensor diagnostics show wind event and last wind/seen timestamp.
- [ ] Edit Metadata sets a name without changing the actual sensor ID.
- [ ] Create a test collection and add the sensor; the sensor remains
      independent of any physical gateway.
- [ ] Native heartbeat arrives after the sensor's configured inactivity
      interval (design target 30 minutes; allow the actual firmware timing).
      It is classified as heartbeat, not wind, and has a null public switch.
- [ ] Verify the listener keeps receiving events during metadata and
      collection edits; history may lag the live stream.
- [ ] Record rough listener delay for multiple strikes; do not claim
      complete end-to-end or hard-real-time latency from this measurement.

For legacy packets without hardware IDs, first register a canonical sensor
then explicitly create the gateway/group/sensor-number alias and the
correct legacy switch numbering profile in admin. Unresolved legacy
packets should produce private diagnostics, not false musical events.
Do not assume older sensors implement heartbeat.

## D. Recovery and persistence (after a successful basic test)

### 11. Test independence, reconnection and restart

- [ ] Restart only the admin service on Ubuntu while triggering wind events:

```bash
sudo systemctl restart netchimes-admin-v2
```

      Expected: admin sessions reset, musical WSS listener continues;
      gateway remains connected. Sign in again.

- [ ] Temporarily interrupt the Pi's network under local console access
      (do not disconnect an SSH-only Pi without a recovery path), trigger
      an event during interruption, then restore networking.
      Expected: reconnect without replay of offline events.

- [ ] Restart the Pi gateway service:

```bash
sudo systemctl restart netchimes-gateway
```

      Expected: same UUID and configuration, reacquires connection.

- [ ] If convenient, disable then re-enable only the test gateway in admin.
      Expected: disabled gateway cannot publish; re-enable allows reconnect.
      Do not use permanent revoke for this reversible test.

### 12. Enable boot startup, then verify reboots

Only after passing the earlier steps, and only in an approved maintenance
window for the Ubuntu server if it also runs the legacy service.

Ubuntu:

```bash
sudo systemctl enable netchimes-server-v2 netchimes-admin-v2
```

Pi:

```bash
sudo systemctl enable netchimes-gateway
sudo reboot
```

After Pi reboot, verify status, logs, same UUID, reconnect and wind reception.
If safe, schedule a server reboot separately; verify both new services and
the existing service recover, registry/collections persist, and reconnect
the temporary WSS listener if it exited.

Optional next test: configure private enrollment HTTPS on 8444 with trusted
TLS per server README. Use a **separate test gateway identity** to test a
single-use invitation, expiry and failed reuse. This is not required for the
first manual-enrollment test. Do not re-provision the working Pi to test it.

## Record results

| Check | Result (pass/fail/deferred) | Notes |
|---|---|---|
| Ubuntu install and tests | | |
| TLS and private admin login | | |
| Listener manifest and subscription | | |
| Pi install and LoRa driver | | |
| Gateway registered and connected | | |
| Native/legacy wind event | | |
| Heartbeat | | |
| Metadata and collection | | |
| Near-real-time listener observation | | |
| Admin restart / musical stream | | |
| Network reconnect / no offline replay | | |
| Gateway restart and reboot | | |
| Server reboot / persistence | | |
| Invitation enrollment (optional) | | |

If something fails, record the step, operating system, Node/npm versions,
Git revision and relevant redacted command output. Do not share credentials
or the private SQLite database.

To stop the staged setup without deleting state:

```bash
# Pi
sudo systemctl disable --now netchimes-gateway
# Ubuntu
sudo systemctl disable --now netchimes-admin-v2 netchimes-server-v2
```

## Reference documentation

- [Server README](https://github.com/nanofortran/netChimes2027/blob/main/servers/v2/README.md)
- [Server operator help](https://github.com/nanofortran/netChimes2027/blob/main/servers/v2/HELP.md)
- [Gateway README](https://github.com/nanofortran/netChimes2027/blob/main/gateways/v2/README.md)
- [Gateway operator help](https://github.com/nanofortran/netChimes2027/blob/main/gateways/v2/HELP.md)
- [Raspberry Pi configuration — SPI](https://www.raspberrypi.com/documentation/computers/configuration.html)
- [OpenSSL s_client verification options](https://docs.openssl.org/3.0/man1/openssl-s_client/)

**Status:** local tests have passed for substantial portions of the prototype;
installation on real machines, physical radio, actual deployed WSS, end-to-end
integration, sustained performance, and operational reliability remain
untested until demonstrated. No production migration is part of this test.


## Mixed CRC reception (gateway v0.2.1)

- [ ] Confirm the gateway is using local rfm9x 2.0.0-netchimes.1.
- [ ] Confirm the prototype Serial Monitor reports explicit header, TX CRC ON.
- [ ] Verify that repeated wind events and a heartbeat retain the same
  factory ID shown at startup, including after an ordinary power cycle.
  Host-side tests exercise fresh volatile register reads and replacement
  of corrupted temporary ID text; actual voltage faults are not simulated.
- [ ] Send valid wind/heartbeat data from CRC-on and known CRC-free transmitters
  using the same frequency, spreading factor and bandwidth. Confirm the
  gateway's crcVerified and crcUnchecked counters and both server records.
- [ ] Run the simulated receive-CRC-failure test in the gateway test suite.
  A real CRC failure observed during ordinary bench use or a controlled
  isolated RF test must increment crcFailures, produce rate-limited
  serendipity, never forward bytes as a sensor packet, and not prevent the
  next valid reception. No deliberate interference on the live network.
- [ ] Verify the 60-second gateway status log, optional RSSI/SNR calibration,
  and recovery after a receive error. Leave the new sensor CRC enabled.
