# netChimes v2 public query service (experimental)

A separate credential-free WSS process for the public **committed**
memory of netChimes. It has an independent release directory and
systemd service. It never subscribes to live events, accepts gateway
publishing, or starts a persistence worker. It opens the existing v2
SQLite database read-only with query_only enabled; the systemd sandbox
also keeps the data filesystem read-only. The live service on port 7778
retains its existing subscriptions, manifest and latest requests.
History requires the separate query socket.

## Protocol

Default port **7779**, if available. WSS path `/`, subprotocol
**netchimes.query.v2**. Normal TLS verification; no listener login
or gateway credentials. Gateway authentication headers are rejected.

```json
{"type":"request","request":"history","sensors":["nrf52840:0123456789abcdef"],"channels":["wind"],"limit":100,"request_id":"h1"}
```

The shorthand `"type":"history"` without `"request"` is also accepted.
Explicit registered sensor IDs only (one to four, no wildcard), wind
and/or heartbeat channels, limit 1–100 per sensor; defaults are both
channels and 100. Select the most recent matching records, return oldest
first by UTC receipt timestamp, with persistent row ID as a tie-breaker.
Same-time repeated strikes are preserved. All requested sensors share
one read transaction. Global row IDs are not exposed.

```json
{"type":"history","request_id":"h1","limit":100,"channels":["wind"],"readings":[{"sensor_id":"nrf52840:0123456789abcdef","observations":[{"type":"event","kind":"wind","received_at":"2027-01-01T12:00:00.000Z","data":["nrf52840:0123456789abcdef",3,9.2,79,97.22,3.84]}]}]}
```

Known sensor without matching observations: `observations:[]`.
Unknown identity: correlated `unknown_sensor` error.
Retention remains 100 persisted wind+heartbeat observations combined.
A wind-only result may be smaller; live events may precede persistence
or be omitted by the best-effort writer. No completeness guarantees.

Only already-public event fields are returned. No gateway identities,
keys, raw packets, administrative or radio diagnostics.

Also accepts `{"type":"request","request":"manifest","request_id":"m1"}`
and `{"type":"request","request":"latest","sensors":[...],"request_id":"l1"}`
with existing reply shapes. No subscription, publishing or admin operation.

History rate limit: one request/sec per connection, burst two;
eight/sec globally, burst eight. All-query limits: five/sec per
connection and 32/sec globally, bursts 10 and 32. Incoming frame
max 16 KiB; outgoing frame and queued bytes max 512 KiB. Default
128 connections and eight per source IP; bounded connection attempt
buckets and slow-client termination. These are provisional limits.

## Deploy separately (Linux)

Existing v2 live server installation and service account required;
Node.js 24+, ws, OpenSSL, systemd. From checkout's servers/v2:

```sh
bash install-query.sh --check
sudo bash install-query.sh
```

This builds/tests and installs a separate query release in
`/opt/netchimes-query-v2/current` and creates the root-owned
`/etc/netchimes-server-v2/query.env` if absent. No live restart,
database migration, firewall change, service start or enable.
For query-only upgrades, stop only netchimes-query-v2.service first.

The query service inherits DB and TLS settings from existing server.env,
then applies query.env's host, port and capacity. Default binds loopback.
Test locally before setting NETCHIMES_QUERY_HOST=0.0.0.0 (or the selected
public interface). Confirm port 7779 is free, then explicitly permit it
through the existing server firewall if public access is desired.

```sh
sudo systemctl start netchimes-query-v2.service
sudo systemctl status netchimes-query-v2.service
sudo journalctl -u netchimes-query-v2.service -f
sudo systemctl enable netchimes-query-v2.service
```

The existing certificate must be valid for the hostname; do not disable
verification. The query process reads the committed v2 DB while its
writer supplies readable WAL/shared-memory files. If the writer has
stopped and the WAL/SHM files are absent, a database open may fail under
the systemd read-only filesystem sandbox; start the live service first
if needed. Never use immutable mode or loosen DB permissions.
Stop query during any shared DB migration or restore; restart only after
confirming compatible schema. The updated certificate renewal hook
restarts query if active; if using an older custom hook, arrange the
query service restart yourself after certificate replacement.

Testing: `node --test test/query.test.mjs` after installing ws.
Actual Linux systemd deployment, TLS paths and firewall remain untested.
