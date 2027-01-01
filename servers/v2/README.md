# netChimes server v2 — v0.3.0

Reference implementation of [netChimes Protocol v2.0 Draft 0.4](../../docs/netChimes-Protocol-v2.0-Draft-0.4.md)
and companion to [gateway v2](../../gateways/v2/). The legacy server
remains in [servers/legacy](../legacy/).

**Status:** staged near-real-time implementation with launch hardening; SQLite, worker-thread and simulated transport
tests pass. Real TLS/WebSocket integration is included as a test but was
not executed in the development environment because ws was unavailable.
No live netChimes service has been modified or deployed. Do not expose the
new server publicly before completing integration and operational testing.

## Architecture

```text
LoRa sensors -> authenticated gateways -> WSS / netchimes.v2
                                               |
                                      ingress validation
                                               |
                              normalized public events ------> bounded memory queue
                                               |                      |
                         independent sensor/channel subscriptions    background worker
                                               |                      |
                                   web, Pd and other clients        SQLite batch
```

One WSS endpoint, two distinct roles:

- A gateway authenticates during HTTP upgrade using its UUID and bearer
  key. Invalid, incomplete or revoked credentials are rejected before
  upgrade, never downgraded to a listener. No gateway ID is accepted from
  message payloads.
- A public listener connects with no credentials and initially receives
  no live events. It may request the manifest and choose explicit sensor
  IDs and independent event channels; it cannot publish or administer.

The server requires the negotiated subprotocol `netchimes.v2` and TLS.
All application messages are UTF-8 JSON text. The upgrade path is
`/` with no query string. Legacy radio payloads are supported through
explicit identity mappings; the old unauthenticated WebSocket protocol
is not exposed by this implementation.

## Install as systemd services (experimental)

The installer targets a systemd-based Linux server (for example Ubuntu).
It is not yet production- or field-tested. Use a staged host or alternate
port, retain the legacy service, and do not migrate existing data automatically.
The installer prompts for administrator password setup on the first install.
It never starts services, opens firewall ports, issues TLS certificates or
migrates legacy data. It never overwrites existing private state or configuration.

See [server operator help](HELP.md) for a quick reference to service commands,
password recovery, enrollment and bench testing. The installer also copies
this help file to `/opt/netchimes-server-v2/current/HELP.md`.

### 1. Prepare and install

Install system-wide Node.js **24 or newer** with `node:sqlite`, npm, Git
and OpenSSL. Node available only through a shell-local nvm setup is not
sufficient for these system services. For Ubuntu/Debian, install the
remaining prerequisites as needed:

```sh
sudo apt update
sudo apt install git openssl ca-certificates
node --version
npm --version
git clone https://github.com/nanofortran/netChimes2027.git
cd netChimes2027/servers/v2
bash install.sh --check
sudo bash install.sh
```

The installer installs dependencies and runs the tests as the invoking
non-root user, including the real loopback TLS/WebSocket integration test
with ws and OpenSSL installed. A failed build or test prevents release
activation. It installs versioned, root-owned application files under
`/opt/netchimes-server-v2/releases/`, selects a release through a
`current` symlink, and retains older releases.

On first install, enter and confirm your own unique administrator password
(at least 15 characters; spaces are allowed). The interactive terminal hides
both entries. To generate a random password instead, use
`sudo bash install.sh --generate-password` and save its one-time output
privately. Only the salted scrypt hash is stored. The installer requires a
private terminal for first-time setup, validates and preserves an existing
default auth file without prompting, and refuses to overwrite an invalid
one. Customized authentication paths are left unchanged for the operator to
manage. An interrupted initial setup can be retried by rerunning the installer.
No plaintext password is accepted through arguments, environment variables,
or piped input.

| Installed component | Path |
| --- | --- |
| WSS service | `netchimes-server-v2.service` |
| Admin HTTPS / optional enrollment service | `netchimes-admin-v2.service` |
| WSS settings | `/etc/netchimes-server-v2/server.env` |
| Admin settings | `/etc/netchimes-server-v2/admin.env` |
| Private SQLite database | `/var/lib/netchimes-server-v2/data/netchimes.sqlite` |
| TLS files | `/var/lib/netchimes-server-v2/tls/` |
| Administrator password digest | `/var/lib/netchimes-server-v2/auth/admin-auth.json` |

Both processes run as the dedicated unprivileged account
`netchimes-server-v2` because the existing SQLite store requires private
files owned by the process user. They are independent systemd processes,
not separate security principals. The musical router still broadcasts
before background SQLite writes. The admin service does not run in the
musical router's event loop. A compromised process sharing this account
could access the other process's credentials/state; stronger privilege
separation would require a redesigned database/authorization boundary.

### 2. Supply trusted TLS certificates

Obtain valid TLS certificates for the actual WSS and administrative
hostnames (or suitable privately trusted certificates for the test network).
Certificates must match the names/IPs used by gateways and browsers.
For each listener, the key must be a **regular file, service-owned,
mode 0600**. Copy certificate chains and keys into the private TLS
directory. Example paths below are placeholders for your existing files;
do not use real key contents in shell commands or Git:

```sh
sudo install -o netchimes-server-v2 -g netchimes-server-v2 -m 0600 \
  /path/to/wss-fullchain.pem /var/lib/netchimes-server-v2/tls/server-cert.pem
sudo install -o netchimes-server-v2 -g netchimes-server-v2 -m 0600 \
  /path/to/wss-private-key.pem /var/lib/netchimes-server-v2/tls/server-key.pem
sudo install -o netchimes-server-v2 -g netchimes-server-v2 -m 0600 \
  /path/to/admin-fullchain.pem /var/lib/netchimes-server-v2/tls/admin-cert.pem
sudo install -o netchimes-server-v2 -g netchimes-server-v2 -m 0600 \
  /path/to/admin-private-key.pem /var/lib/netchimes-server-v2/tls/admin-key.pem
```

Certificates and keys are not generated or renewed by this installer.
When renewing, securely replace the copies during a maintenance window
and restart the affected service. Never disable TLS verification.
Keep the private state directory outside the repository.

### 3. Review the configuration and first start

```sh
sudoedit /etc/netchimes-server-v2/server.env
sudoedit /etc/netchimes-server-v2/admin.env
```

The installer defaults to WSS on **127.0.0.1:7778** (an alternate
test port, to avoid intentionally replacing a legacy port 7777 service)
and admin HTTPS on **127.0.0.1:8443**. Both ports must be unused; choose
other unused ports if necessary. For a Pi on a separate machine, bind
WSS to the server's reachable staging-network IP and configure firewall
access only for the required test network. Use that port and the
certificate's trusted hostname in the gateway installation command.
Keep admin loopback/private; its exact configured HTTPS origin,
including port, must match the browser address. For remote admin,
use a private VPN or SSH tunnel with matching hostname and certificate
trust. Do not expose the admin listener to the public internet.

The enrollment-only listener is disabled by default. For remote invitation
enrollment uncomment the four enrollment settings in admin.env, choose an
appropriate private staging bind address and port, and install a suitable
certificate and private key at the configured paths. Enrollment and WSS
are distinct endpoints. Manual gateway registration can be used instead.

The default admin password was configured during installation. No separate
password setup command is needed for the systemd install. For manual
(non-systemd) setup, see the [admin web README](admin-web/README.md).

### Reset an existing administrator password

This is a local recovery procedure for a server administrator with sudo
access, not a public web reset endpoint. No old password is required.
Stop only the admin service, then supply and confirm the new password:

```sh
sudo systemctl stop netchimes-admin-v2.service
sudo -u netchimes-server-v2 /usr/bin/env node \
  /opt/netchimes-server-v2/current/admin-web/setup.mjs \
  --file /var/lib/netchimes-server-v2/auth/admin-auth.json --reset
sudo systemctl start netchimes-admin-v2.service
```

Only the valid existing authentication hash file is atomically replaced;
gateway keys, sensor records, collections, database and WSS router are
unchanged. Restarting the admin process loads the new hash and invalidates
all existing admin sessions. The optional enrollment listener is briefly
unavailable while admin is stopped. If confirmation or reset fails, resume
the admin service using the unchanged credentials (if disk I/O fails,
inspect the auth file privately before proceeding). If the auth file is
missing or invalid, investigate and recover it rather than silently
creating a new one. Never pass passwords via arguments, environment
variables, command history or logs. The interactive mode requires a
terminal and the Linux `stty` utility.

Start the services individually after the above setup:

```sh
sudo systemctl start netchimes-server-v2.service
sudo systemctl status netchimes-server-v2.service
sudo systemctl start netchimes-admin-v2.service
sudo systemctl status netchimes-admin-v2.service
sudo journalctl -u netchimes-server-v2.service -f
# In a second terminal:
sudo journalctl -u netchimes-admin-v2.service -f
```

The database is created on first start with private permissions, unless
a valid installed database already exists. Do not copy a live SQLite file
alone or import the legacy database without a separate migration plan.

Open the configured admin HTTPS URL, sign in, enroll the test Pi or manually
register its UUID/digest, confirm WSS connectivity, test wind and heartbeat
delivery, and check diagnostics. Verify the existing live service is
unaffected. Once ready for a boot test:

```sh
sudo systemctl enable netchimes-server-v2.service netchimes-admin-v2.service
```

Both services restart on failure after 10 seconds. To stop/disable this
test deployment, without deleting the private database or credentials:

```sh
sudo systemctl disable --now netchimes-admin-v2.service netchimes-server-v2.service
```

### 4. Local administration without the web interface

Use the installed service account and the same database:

```sh
sudo -u netchimes-server-v2 env NETCHIMES_DB=/var/lib/netchimes-server-v2/data/netchimes.sqlite \
  /usr/bin/env node /opt/netchimes-server-v2/current/admin.mjs gateway-list
```

For manual enrollment, use `gateway-register --file - --name "Test Pi"`
instead of `gateway-list`, paste the private gateway UUID/digest JSON
record into stdin and complete with Ctrl-D. Never paste a bearer key.

### 5. Upgrade

**Sensor identity migration (SQLite schema version 2).** Stop both v2
services before installing; the installer saves a verified private database
snapshot and retains the previous release before switching code.
See [HELP.md](HELP.md) for the migration procedure, diagnostics and rollback.
The gateway and listener wire protocol is unchanged.

Before upgrading back up the database consistently (including uncheckpointed
WAL transactions; use a proper SQLite backup or stop both services first)
and preserve the TLS/auth files and environment settings separately.
From the repository root:

```sh
git pull --ff-only
cd servers/v2
sudo systemctl stop netchimes-server-v2.service netchimes-admin-v2.service
# Optional additional full backup (if the backup unit is installed):
# sudo systemctl start netchimes-backup-v2.service
sudo bash install.sh
sudo systemctl start netchimes-server-v2.service netchimes-admin-v2.service
```

The installer builds and tests before switching the selected release;
it does not restart a running process or overwrite existing environment
files, database or credentials. Coordinate upgrades/restarts during
a maintenance window. For future schema changes, follow version-specific
migration instructions before restarting; selecting older code is not
a database rollback. For this revision, use:

```sh
sudo bash /opt/netchimes-server-v2/current/rollback.sh --restore-database
```

This restores both the previous installed release and its pre-upgrade DB.
Later database changes are retained separately in a recovery snapshot,
not in the restored database. See HELP.md for scope and recovery details.
Do not delete retained release directories or private rollback snapshots.

**Validation so far:** shell and service-unit syntax, local SQLite and
worker tests and loopback HTTPS tests. The installer, systemd lifecycle,
deployed TLS, actual WSS gateway integration, sustained latency/load and
field reliability still require testing on the target server.

## Manual development install and test

Node.js 24 or newer on a Linux server, with its built-in SQLite module:

```sh
cd servers/v2
npm install
npm test
```

The core tests use real SQLite and simulated sockets without installing
ws. With ws and OpenSSL available, the real integration test creates an
ephemeral local TLS certificate and exercises the actual WSS server.
It does not contact a production hostname. Dependency versions are
not yet lockfile-pinned; retain a tested lockfile before deployment.

## Configure and start a staged server

Run under a dedicated, nonprivileged service account. Prepare a private
data directory and a valid TLS certificate and private key for the
chosen hostname. The TLS key must be a regular file owned by the
service user, readable only by that user. Do not put the key or database
inside the checkout.

```sh
mkdir -p "$HOME/.config/netchimes-server/data"
chmod 700 "$HOME/.config/netchimes-server/data"
export NETCHIMES_DB="$HOME/.config/netchimes-server/data/netchimes.sqlite"
export NETCHIMES_TLS_CERT="$HOME/.config/netchimes-server/server-cert.pem"
export NETCHIMES_TLS_KEY="$HOME/.config/netchimes-server/server-key.pem"
export NETCHIMES_HOST=127.0.0.1
export NETCHIMES_PORT=7777
npm start
```

These are example paths, not installed credentials. The database is
created with mode 0600, in a user-owned private directory. The server
uses SQLite WAL, foreign keys, parameterized statements and a busy timeout.
Use a proper SQLite-consistent backup method rather than copying a live
database file alone. The default bind address is loopback for staged
testing. Choose a deployment-specific bind address and port only after
validating TLS, firewall, monitoring and access controls. The existing
network endpoint is not changed; keep this on a different test port/host
if that endpoint is already in use.

## Local administration

Use the same NETCHIMES_DB environment variable in a second shell as
the service user. The administration utility is local only; there is
no public administrative endpoint or built-in login.

### Register and manage a gateway

Use the gateway provisioning tool to generate a local UUID/key pair,
and privately transfer its enrollment **digest record** to the
administrator. The record contains only `gateway_id` and `key_hash`.

```sh
npm run admin -- gateway-register --file enrollment.json --name "Example gateway"
npm run admin -- gateway-list
```

The server stores SHA-256 of the exact UTF-8 64-character lowercase
hexadecimal bearer string, matching gateway v0.1.0. It compares digests
in constant time and never stores the original bearer. Duplicate gateway
IDs or digests are not accepted. Gateway listing omits hashes.

```sh
npm run admin -- gateway-status --id "$GATEWAY_ID" --status disabled
npm run admin -- gateway-status --id "$GATEWAY_ID" --status active
npm run admin -- gateway-status --id "$GATEWAY_ID" --status revoked
```

Disable/enable is reversible; revocation is terminal for that UUID in
this version. A changed status or key increments the connection's
authorization epoch, preventing old sessions from publishing again.
Idle revoked or rotated connections are closed by a periodic sweep
within about two seconds, or sooner on their next message/pong.

To replace a key while retaining an active/disabled gateway identity,
coordinate the new gateway-side key/configuration outside Git and
provide a new digest record for the same UUID:

```sh
npm run admin -- gateway-rotate --id "$GATEWAY_ID" --file enrollment-rotation.json
```

The separate [admin web service](admin-web/README.md) supports one-time invitations, remote HTTPS enrollment and the same manual registration workflow. No administrator routes are exposed by the WSS service.

### Sensor metadata

A validated, previously unknown native sensor ID is automatically
registered with a minimal public display name (`Unassigned <id>`).
Hardware identity is public identification, not RF authentication.
Unknown legacy packets are never auto-assigned an identity.

Set or update approved metadata with a JSON file:

```json
{
  "id":"nrf52840:0123456789abcdef",
  "name":"Example chime",
  "hardware_revision":"prototype",
  "firmware_version":"0.1.0",
  "latitude":42.8864,
  "longitude":-78.8784
}
```

```sh
npm run admin -- sensor-set --file sensor.json
npm run admin -- sensor-list
npm run admin -- history --id nrf52840:0123456789abcdef
```

In the dashboard choose **Sensors → Edit Metadata** to enter decimal
latitude (−90 to 90) and longitude (−180 to 180). Both coordinates are
optional but must be supplied as a pair; they are **public** in the
manifest, so enter an approved approximate location if needed. Leave both
blank in the dashboard (or send two JSON nulls) to remove them. Omitting
both JSON fields preserves the previously assigned location. A location
change increments the manifest revision and existing subscribers refresh
their map; RF packets, gateway enrollment and the live event array do not
change. For an existing database, startup creates the additive
`sensor_locations` table automatically without re-registering sensors or
discarding readings. Back up the database before upgrading both services.

Omit unknown firmware/hardware revision fields; they are private
maintenance metadata. The packet version is never interpreted as the
firmware release. History and sensor-list output are private.

### Map legacy sensors

A v1 packet has `{"data":[group,switch,sensor,temperature,humidity,lux,voltage]}`.
Map its numeric group and sensor number **for each receiving gateway**
to a known canonical sensor ID. If the sensor predates hardware-derived
IDs, explicitly register a namespaced ID such as `legacy:example-chime`
first; do not invent one during reception.

Example alias record (substitute your registered gateway UUID):

```json
{
  "gateway_id":"01234567-89ab-4cde-8f01-23456789abcd",
  "group":1,
  "sensor_number":1,
  "sensor_id":"legacy:example-chime",
  "profile":"legacy-v1-1based"
}
```

```sh
npm run admin -- alias-add --file alias.json
```

The first decoder uses switches 1–6. The additional explicitly chosen
`legacy-v1-0based` decoder maps 0–5 to 1–6. This is a provisional
compatibility choice: confirm actual deployed firmware before selecting.
There is no wildcard or implicit fallback; duplicate mappings are
rejected. Unresolved packets remain private diagnostics.

### Collections

Collections are overlapping administrative descriptions, not subscription
topics. Example:

```json
{
  "id":"example-site",
  "name":"Example site",
  "category":"place",
  "description":"Fictitious example",
  "members":["nrf52840:0123456789abcdef"]
}
```

```sh
npm run admin -- collection-set --file collection.json
npm run admin -- manifest
```

Optional parent_id, attribution and location are published only when
explicitly supplied. A collection must reference existing sensors and
parent collections. Membership updates replace the complete member set,
and do not change existing client subscriptions. Only changes to public
configuration increment the manifest revision; routine events and private
firmware metadata changes do not. The local utility currently supports
set/update, not deletion of collections or sensor records.

## Publisher and listener messages

Authenticated gateway sends individual messages:

```json
{"w":["0123456789abcdef",2,3,9.2,79,97.22,0]}
{"h":["0123456789abcdef",2,9.2,79,97.22,0]}
{"s":1}
```

Optional `r:[RSSI,SNR]` is private gateway metadata. The server validates
exact array lengths, identities, switch range, finite measurements,
format version and keys. Unusual but finite environmental values are not
rejected solely for being unusual. Ambiguous or unknown formats produce
private errors; they never become serendipity.

The separate experimental [public query service](README-query.md) supports full bounded history, latest and manifest on its own WSS port 7779, with subprotocol netchimes.query.v2. It is installed and started independently of the live router.

A public listener can request the latest saved observation for one to 16
registered sensor IDs (no wildcard), independently of its subscriptions:

```json
{"type":"request","request":"latest","sensors":["nrf52840:0123456789abcdef"],"request_id":"last1"}
```

The response is a separate message, not a live event:

```json
{"type":"latest","request_id":"last1","readings":[{"sensor_id":"nrf52840:0123456789abcdef","observation":{"type":"event","kind":"wind","received_at":"2026-12-26T15:00:00.000Z","data":["nrf52840:0123456789abcdef",3,9.2,79,97.22,3.84]}}]}
```

A registered sensor without a saved observation has `observation:null`.
Only already-public event fields are returned; never gateway identities,
credentials, radio diagnostics or raw packets. Indexed read-only lookups
are additionally throttled (2 requests/sec per listener, burst 6;
64/sec globally, burst 128). The result may lag live broadcasts because
persistence remains asynchronous. Clients must not replay historical
events or replace a newer live reading with an older saved reading.
This extension requires no schema change and does not change existing
manifest, subscription or live event formats.

A public listener requests a manifest:

```json
{"type":"request","request":"manifest","request_id":"m1"}
```

Then it chooses explicit sensors and channels, for example all sensors:

```json
{"type":"subscribe","mode":"set","sensors":["*"],"channels":["wind","heartbeat","serendipity"],"request_id":"s1"}
```

The server responds with a complete `subscriptions` acknowledgement.
For serendipity only, send empty sensors and `["serendipity"]`.
Invalid subscriptions are rejected atomically. Reconnects start with
empty subscriptions; clients must restore their own selections.

Normalized public sensor events look like:

```json
{"type":"event","kind":"wind","received_at":"2026-12-21T15:30:00.000Z","data":["nrf52840:0123456789abcdef",3,9.2,79,97.22,0]}
{"type":"event","kind":"heartbeat","received_at":"2026-12-21T16:00:00.000Z","data":["nrf52840:0123456789abcdef",null,9.2,79,97.22,0]}
{"type":"serendipity","received_at":"2026-12-21T15:33:12.000Z"}
```

All timestamps are server receipt time. No gateway identity, radio metrics
or credential data is included. Distinct receptions of equal payloads
remain distinct; there is no unsafe deduplication heuristic.

## Near-real-time priority and persistence

The live stream takes precedence over history. Every event is authenticated,
validated, and identity-resolved, then broadcast to matching subscribers
**without waiting for a SQLite write**. The main routing thread uses a
read-only WAL connection for authorization, legacy mappings and discovery;
the writer runs in a separate worker thread. Database reads are still
synchronous and can fail, so this is not a hard-real-time guarantee.
Authorization failures are fail-closed, never converted into live events.

The event, original received JSON and receipt timestamp enter a bounded
in-memory queue after broadcast. The worker groups up to 128 records
(512 KiB estimated) per transaction, normally dispatched every 250 ms.
It writes observations, connection/pong updates and private rejection
records, and prunes each history to the latest 100 **persisted** readings
or diagnostics. It preserves the acceptance-time identity and firmware
metadata even if a gateway is revoked before its previously accepted
reading is written. New traffic from revoked sessions is still rejected.

New native IDs can be broadcast to wildcard listeners immediately;
their public manifest registration becomes visible after successful
background persistence and the next manifest sweep (normally within
two seconds). Explicit subscriptions still require a registered ID.
If registry limits or storage faults prevent registration, wildcard
listeners can still receive otherwise valid native events.

The queue holds at most 4,096 items / 8 MiB estimated, including one
in-flight batch. On overflow, oldest queued items are dropped to
prioritize recent history; live events are unaffected. A record or
batch can also be lost on a storage fault or process crash. The writer
does not replay uncertain commits. It automatically restarts after
an interruption; live routing continues as long as authorization and
identity reads remain available. The server reports pending, dropped
and failed records and observation-only loss counters every 60 seconds.
Graceful shutdown allows up to five seconds to drain the queue before
discarding remaining work (worker termination can take longer).
No history is guaranteed to be complete; stored counts reflect
persisted observations, not necessarily every broadcast event.

Separate gateway serendipity and rejected-packet histories each retain
100 entries per gateway; persisted lifetime serendipity counters are
maintained separately.

The server stores the accepted JSON text it actually received from the
gateway (not an original RF byte capture), decoder and firmware metadata,
private radio metrics, and gateway attribution. Unresolved or rejected
packets store only timestamp and error code, not untrusted raw content.

```sh
npm run admin -- diagnostics --id "$GATEWAY_ID"
```

Pong updates gateway liveness only. Wind and heartbeat update their
distinct sensor timestamps. An authenticated gateway can be online while
its sensors are silent. The private dashboard exposes these timestamps and retained diagnostics. Automated 65-minute sensor alerts remain planned.

## Initial resource limits

- 512 simultaneous WebSocket sessions; one current socket per gateway UUID.
- Per-IP upgrade throttle: 2/sec, burst 20; 4,096 tracked addresses.
- Incoming messages: 64 KiB; no binary messages or compression.
- Publisher messages: 40/sec, burst 80; serendipity 2/sec, burst 8.
- Listener commands: 10/sec, burst 20; 512 explicit IDs per subscription.
- Outbound backlog: 512 KiB; disconnect slow consumers instead of queuing.
- Ping every 30 seconds; terminate an unresponsive connection.
- Up to 4,096 sensors and 512 collections, with a 480 KiB public manifest
  limit (reject configuration changes/new discovery that exceed it).
- Eight consecutive protocol violations close a socket.

These are provisional single-process limits, not measured deployment
capacity. Requests over the registry/manifest cap require operator review; native live messages can still be broadcast to wildcard subscribers.
Gateway identity authentication does not prevent a compromised gateway or
unauthenticated radio transmitter from inventing otherwise valid sensor
IDs; further RF provenance and operational admission controls are future work.
Test actual traffic, common NAT behavior, SQLite throughput, storage usage,
DoS controls, TLS certificate renewal and supervised restarts before
exposing the service. No real passwords, TLS keys, bearer keys, server
addresses or populated database are included.

## Testing

`npm test` checks packet shapes and duplicate keys, identity resolution,
auth/revocation/rotation, subscription isolation, separate serendipity,
rolling history across restart, transaction rollback, discovery revisions,
transport limits, real background-worker batches, blocked-write isolation,
queue overflow, failure recovery and graceful drain. The optional WSS integration test checks actual
TLS trust, upgrade/subprotocol, listener and publisher exchange, and
revocation on loopback.

Next: run that integration test with dependencies installed, connect the
v2 gateway to a staged server, validate mixed sensor traffic, test the administrative dashboard in the deployment environment, then develop public clients.

References: [Node SQLite API](https://nodejs.org/api/sqlite.html),
[ws documentation](https://github.com/websockets/ws).

## Production-readiness additions

The public listener pool is bounded separately from the authenticated
gateway reserve (448 listener slots and at least 64 gateway slots with
the 512 default total). A 32-listener per-IP cap, independently bounded
listener/gateway-header upgrade rate buckets, and TLS/HTTP pre-upgrade
timeouts supplement the existing message rate and output limits. A valid
gateway reconnect replaces its prior connection even at capacity. These
are application controls, not a guarantee against transport-level floods.
The administrative process refuses a non-loopback HTTPS binding.

Aggregate connection, admission and event counters are written to the
journal once per minute along with memory and persistence statistics.
The installer includes opt-in systemd daily online backups and a
Certbot deploy helper for refreshing the default TLS copies. See [HELP.md](HELP.md)
for configuration, maintenance commands, and public-launch checks. These
additions do not enable services, expose ports, change keys, move the
database, or alter the client/gateway protocol automatically. The backup
uses the shared SQLite database, not a raw copy of a running WAL database.
The production TLS integration test is required on the target installation;
the staged environment cannot verify the real public endpoint or systemd
certificate deployment.
