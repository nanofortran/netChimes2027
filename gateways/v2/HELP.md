# netChimes v2 — gateway operator help

**Experimental software.** The Raspberry Pi installer, native LoRa driver,
physical radio and actual WSS connection still require bench testing. Keep
the working legacy gateway available. Do not run both applications against
the same radio at the same time. This guide contains no real credentials.

## Install or update

Requirements: Raspberry Pi OS/Debian Linux with systemd, system-wide Node.js
22 or newer, npm, Git, native build tools, Python, and a wired LoRa receiver.
Enable SPI in Raspberry Pi configuration and reboot if required. Verify
that /dev/spidev* exists and the OS GPIO/SPI groups allow the service account
to access the hardware. Do not run the application as root.

From the repository root:

```sh
cd gateways/v2
bash install.sh --check
sudo bash install.sh --url wss://gateway.example.invalid:7778 --frequency 915
```

Substitute the actual reachable staging v2 WSS URL (7778 is the default
test-server port, not a required port) and the correct RF frequency for
your hardware and region. Do not send v2 traffic to an unmodified legacy
server. Node/npm and OS prerequisites must already be installed; see
[README.md](README.md) for preparation details.

The installer creates a dedicated service account, installs dependencies,
runs tests, provisions the gateway UUID and key locally, and selects a
root-owned release. It does **not** start or enable the service. Enroll
the gateway first. To update an installed gateway:

```sh
git pull --ff-only
readlink -f /opt/netchimes-gateway/current  # record the known-good path
sudo bash install.sh
sudo systemctl restart netchimes-gateway.service
```

Run from the gateways/v2 checkout. Upgrades preserve the existing identity,
key, URL, radio frequency and other settings. Previous releases are kept.
Never copy one gateway's identity to a different Pi.

## Rollback an installed gateway

Before updating, record the resolved current release path and keep the prior
working build and its dependencies. The CRC installer atomically records it
as `/opt/netchimes-gateway/previous` when selecting a new release.
If the new build fails, use the repository checkout (or the script installed
with the new release):

```sh
sudo bash rollback.sh                  # from gateways/v2 in the new checkout
# or:
sudo bash /opt/netchimes-gateway/current/rollback.sh
sudo systemctl status netchimes-gateway.service
sudo journalctl -u netchimes-gateway.service -n 50 --no-pager
```

The script stops the service, selects the previous root-owned release under
the installer lock, remembers the displaced release, and starts the service.
It makes **no changes** to the gateway UUID, key, persistent configuration or
server/database. Do not repeat the command unless you intend to swap back.
The current and previous directories must remain intact. If no previous
release exists, the script refuses to change anything; use the separately
preserved source branch to rebuild after confirming hardware compatibility.

The CRC change uses the same wire protocol, so there is no database migration
or server rollback requirement. Sensor firmware can be rolled back separately
by reflashing the known-good v4.0 build (see sensors/v2/README.md).
The GitHub branch `rollback/pre-mixed-crc-2027-01-01` preserves the
pre-CRC-revision source; a Git commit revert is optional and does not itself
change a running gateway or flashed sensor. Do not force-reset main.


## Service commands

| Task | Command |
| --- | --- |
| Start gateway for testing | `sudo systemctl start netchimes-gateway` |
| Check status | `sudo systemctl status netchimes-gateway` |
| Follow logs | `sudo journalctl -u netchimes-gateway -f` |
| Read recent logs | `sudo journalctl -u netchimes-gateway -n 100 --no-pager` |
| Restart | `sudo systemctl restart netchimes-gateway` |
| Stop | `sudo systemctl stop netchimes-gateway` |
| Enable at boot after testing | `sudo systemctl enable netchimes-gateway` |
| Disable and stop | `sudo systemctl disable --now netchimes-gateway` |

The systemd service starts after network-online.target, runs as
netchimes-gateway (not root), and restarts after process failure with a
10-second delay. The gateway retries disconnected WebSockets independently.
Reception continues during connection loss; offline observations are
dropped rather than replayed in a burst.

## Identity and enrollment

Only the **gateway** authenticates with the server. Native sensors identify
themselves using their unique hardware IDs and may be received by any
nearby gateway. No individual sensor enrollment is needed.

### Manual registration (simplest bench test)

Show the gateway UUID and SHA-256 key digest, never the private bearer:

```sh
sudo -u netchimes-gateway /usr/bin/env node \
  /opt/netchimes-gateway/current/provision.mjs \
  --file /var/lib/netchimes-gateway/gateway.local.json --record
```

Privately supply this record to the server administrator. In the admin
interface use Gateways → Manual registration. Once the gateway is active,
start the service. The digest record is not the bearer key.

### Invitation enrollment

If the server's optional enrollment listener is configured, obtain a
one-time invitation from the administrator. In a private terminal, save it
without echoing or placing it on the command line:

```sh
sudo -u netchimes-gateway bash -c 'umask 077; IFS= read -rs -p "Invitation: " token; printf "\n" >&2; printf "%s\n" "$token" > /var/lib/netchimes-gateway/invitation.txt'
sudo -u netchimes-gateway /usr/bin/env node \
  /opt/netchimes-gateway/current/enroll.mjs \
  --file /var/lib/netchimes-gateway/gateway.local.json \
  --url https://enrollment.example.invalid:8444/enroll \
  --invitation-file /var/lib/netchimes-gateway/invitation.txt \
  --name "Test Pi" --site "Bench test"
```

Use the actual trusted HTTPS enrollment URL; this is separate from WSS.
If enrollment succeeds, remove the invitation file:

```sh
sudo -u netchimes-gateway rm /var/lib/netchimes-gateway/invitation.txt
```

If enrollment fails, confirm the endpoint, TLS trust, invitation expiry,
and the existing gateway identity with the administrator. Do not recreate
the local config or generate a different identity just to retry.

## Files and configuration

| Path | Purpose |
| --- | --- |
| /opt/netchimes-gateway/current | Selected installed release |
| /opt/netchimes-gateway/releases/ | Current and previous releases |
| /opt/netchimes-gateway/previous | Saved release for rollback |
| /opt/netchimes-gateway/current/HELP.md | This help file |
| /var/lib/netchimes-gateway/gateway.local.json | Private identity, key and gateway settings |
| /etc/systemd/system/netchimes-gateway.service | Service unit |

The configuration file is owned by the service account and mode 0600;
its parent directory is mode 0700. It contains the WSS URL, UUID,
private key, radio frequency, CRC and radio diagnostic settings.
Never print, post or commit the config file. Back it up securely and
preserve permissions. Do not delete it to troubleshoot a connection.

Changes to server URL or radio settings are local configuration changes,
not re-enrollment. Stop the gateway before editing, preserve the UUID
and private key, validate the configuration, and restart when ready.
Coordinated key rotation requires a server-side digest update as well.
A gateway ID revoked on the server cannot simply be re-enabled.

## Mixed CRC reception

The release uses the bundled rfm9x adapter, explicit headers and automatic
per-packet CRC checking. Existing configurations remain valid, even with
`enableCrcChecking: false`; the transmitter's header controls CRC presence.
No new sensor registration or gateway enrollment is needed.

After installation check `npm list rfm9x` from the selected release: it
should resolve `2.0.0-netchimes.1`. Observe the radio counters in
`sudo journalctl -u netchimes-gateway.service -f` (status every 60 seconds).
Use one known CRC-free transmitter and one CRC-enabled transmitter with
matching P2P parameters. Verify crcUnchecked and crcVerified both grow,
both valid payloads arrive at the server, and the listener remains active.
A failed hardware CRC increments crcFailures and generates at most one
rate-limited serendipity event; its payload must never enter the registry.
Do not deliberately jam or interfere with the live network to cause errors.
Use the simulated failure regression test, or a controlled RF bench setup.

Diagnostics are opt-in; if you enable `radioDiagnostics`, retain the
existing config permissions and key. Do not post the private config.
CRC presence and pass/fail are local counters, not additional sensor JSON
or server database fields. Refer to the vendor README for RSSI calibration
and the changed driver's receive/rearm behaviour.

## Initial bench test

1. Record Pi model, OS and system-wide Node/npm versions.
2. Confirm SPI/GPIO access, correct radio wiring and compatible LoRa settings.
3. Install, enroll the gateway, and start the v2 service without enabling boot.
4. Check logs for gateway_started and publisher_connected.
5. Produce a wind event and confirm it reaches a subscribed listener.
   Verify heartbeat reception and the sensor/gateway diagnostic records.
6. Disconnect/reconnect the network; check recovery and confirm no offline
   events are replayed.
7. Restart and reboot after enabling the service; verify the same gateway
   UUID remains registered.

## Troubleshooting

- **Installer fails:** check system-wide Node/npm, native dependency build,
  SPI configuration, the installer output and available disk space.
- **gateway_start_failed / radio_adapter_failure:** inspect SPI/GPIO
  device access, configuration validity, driver compatibility and wiring.
  Do not grant root access or loosen the private key permissions.
- **socket_error / reconnect_scheduled:** check internet or LAN reachability,
  correct staged WSS address and port, trusted certificate and hostname,
  gateway enrollment and status on the server.
- **subprotocol_rejected:** confirm the target is a v2 endpoint that accepts
  the netchimes.v2 WebSocket subprotocol.
- **No sensor events:** inspect the periodic status record (about every
  minute) for radio received, sensor, invalidDrops, rateDrops, transport sent
  and offlineDrops. Confirm the subscriber selected the relevant sensor
  and event type. Legacy packets may need an alias on the server.
- **Radio watchdog:** inspect `radio_receive_rearmed`,
  `radio_missed_interrupt_recovered`, `radio_repeated_missed_interrupts`,
  `radio_health_failure`, `radio_rearm_failure` and
  `radio_start_failure` in the service journal. Status includes
  lastReceivedAt and lastHealthyAt. A healthy radio does not require
  sensor traffic. Repeated faults can indicate power, wiring, SPI/GPIO
  driver or radio hardware issues. If needed, restart only the gateway
  service; no Pi reboot is required by the watchdog.
- **Rollback:** `sudo bash /opt/netchimes-gateway/current/rollback.sh`
  restores the previous installed release and restarts the service without
  changing private enrollment/configuration.
- **Diagnostic data missing or delayed:** database persistence is asynchronous;
  successful live transmission does not guarantee every event was stored.
  Radio metrics are optional and depend on verified driver support.

Do not include credentials or invitation codes when sharing logs. The
existing simulated tests are not a substitute for hardware, TLS, load,
latency, and end-to-end validation.
