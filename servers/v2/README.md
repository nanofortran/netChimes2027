# netChimes server v2 — v0.3.0

Reference implementation of [netChimes Protocol v2.0 Draft 0.4](../../docs/netChimes-Protocol-v2.0-Draft-0.4.md)
and companion to [gateway v2](../../gateways/v2/). The legacy server
remains in [servers/legacy](../legacy/).

**Status:** staged near-real-time implementation; SQLite, worker-thread and simulated transport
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

## Install and test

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
  "firmware_version":"0.1.0"
}
```

```sh
npm run admin -- sensor-set --file sensor.json
npm run admin -- sensor-list
npm run admin -- history --id nrf52840:0123456789abcdef
```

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
