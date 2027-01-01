# netChimes Protocol v2.0

**Working specification — Draft 0.4**  
**Date:** 2026-12-21  
**Status:** Working specification; near-real-time server reference implementation staged, deployment not yet validated

## 1. Purpose and design principles

netChimes is a distributed environmental sensing and musical infrastructure through which physical events and environmental conditions become publicly accessible, real-time data streams.

Version 2.0 separates the physical constitution of the network from its organizational, geographic, and compositional configurations.

- **Persistent identity:** each physical sensor has a globally unique, persistent identifier.
- **Provisional association:** sensors belong to overlapping server-managed collections; each listener may freely assemble local creative ensembles.
- **Centralized organization:** the server maintains authoritative physical-network metadata, firmware profiles, authorization and diagnostic records; creative mappings remain local.
- **Restricted publishing:** only authenticated gateways may introduce observations into the public stream.
- **Open listening:** anyone may discover and subscribe to the network.
- **Interoperability:** web, Pure Data and other clients implement the same public protocol.
- **Near-real-time priority:** authenticate, validate and normalize observations, then distribute them without waiting for historical storage. The network is primarily a musical instrument, not a guaranteed data archive.
- **Observability:** retain up to the latest 100 persisted readings (wind events and sensor heartbeats) per sensor for maintenance and troubleshooting. Persistence is best effort and may lag or omit live events.

The physical topology of netChimes is independent of its compositional topology.

In this draft, **MUST** denotes a proposed interoperability or security requirement, **SHOULD** a recommended behavior, and **MAY** an optional extension. The examples use hypothetical identities and records; they do not describe a verified deployment.

## 2. Architecture and roles

```text
 Physical sensors       LoRa          Authenticated gateways
 ┌─────────┐       ──────────────►     Raspberry Pi / Orange Pi
 │ sensor  │                            Node.js + rfm9x + ws
 └─────────┘                                  │
                                              │ WSS / publish
                                              ▼
                                      ┌──────────────────┐
 Administrator ── private interface ──►│ netChimes server │◄──► SQLite
                                      │ identity, routing │
                                      │ discovery, status │
                                      └──────────────────┘
                                              │ WSS / subscribe
                            ┌─────────────────┼─────────────────┐
                            ▼                 ▼                 ▼
                        web ncClient       Pd ncClient     other ncClients
```

| Entity | Responsibility |
|---|---|
| Sensor | Transmit uniquely identified chime events and environmental readings by LoRa. |
| Gateway | Receive LoRa packets from any number of sensors; relay them to the server over authenticated WSS. |
| Server | Authenticate publishers; validate, timestamp and route live data without waiting for storage; record history asynchronously; serve network metadata. |
| ncClient | Discover network configuration and collections; subscribe to individual sensors and event channels. |
| Administrator | Provision/revoke gateways, register deployment metadata, define organizational collections and inspect diagnostics. |

The current gateway hardware is Raspberry Pi / Orange Pi with a receive-only LoRa radio, using the Node.js `rfm9x` package. A gateway does not determine collection membership or require an individual registration for every sensor it receives.

| Permission | Public ncClient | Gateway | Administrator |
|---|---|---|---|
| Discover public configuration | Yes | Optional | Yes |
| Subscribe to public streams | Yes | Optional | Yes |
| Publish sensor data | No | Yes | No by virtue of admin role alone |
| Modify network configuration | No | No | Yes |
| View private diagnostics | No | No | Yes |
| Enroll/revoke gateways | No | Enrollment request only | Yes |

Public commands (discovery and subscription) do not confer publishing privileges and MUST NOT be broadcast to other listeners.

## 3. Network identity model

| Entity | Identifier | Meaning |
|---|---|---|
| Sensor | Hardware-derived canonical string | Persistent physical electronics identity |
| Gateway | Stable UUID or equivalent unique string | Authenticated gateway installation |
| Collection | Unique stable slug, e.g. `bled-lakeside` | Organizational association |
| Local ensemble | Client-local identifier | Creative selection, ordering and mapping |

### 3.1 Sensors and hardware identifiers

For sensors built with the Nordic nRF52840 (including relevant XIAO nRF52840 boards), use the factory-programmed 64-bit DEVICEID held in FICR. Nordic documents DEVICEID[0] as the lower word and DEVICEID[1] as the upper word. Encode both words as a fixed-width, lowercase 16-digit hexadecimal string, high word first:

```text
0123456789abcdef
```

The example is fictitious. Transmit this complete 16-character ID over LoRa without a hardware-family prefix. Illustrative Arduino/C++ extraction, to be checked against the board's selected core:

```cpp
char sensorId[17];
snprintf(sensorId, sizeof(sensorId), "%08lx%08lx",
         (unsigned long)NRF_FICR->DEVICEID[1],
         (unsigned long)NRF_FICR->DEVICEID[0]);
```

The server resolves the v2 radio ID into the canonical sensor ID `nrf52840:0123456789abcdef` used in its registry, public manifest, subscriptions and normalized client events. Packet format version 2 specifies the nRF52840 64-bit namespace. Other hardware families need a separately defined version/namespace or an explicit unambiguous identity mapping; do not truncate IDs or assume unrelated namespaces are collision-free.

Use strings for sensor IDs in JSON, SQLite and Pd symbols. Do not convert a full 64-bit ID to a JavaScript Number or Pd float. A display alias or locally assigned Pd voice number is separate.

Preserve identity through firmware reinstallation and relocation. Replacing the microcontroller creates a new hardware identity; an administrator can link old and replacement records to the same named installation without conflating the hardware. Check for collisions when registering. A hardware ID is public identification, not a secret or cryptographic proof of the sender's authenticity.

Reference: Nordic Semiconductor, nRF52840 Product Specification, FICR (DEVICEID registers): https://docs.nordicsemi.com/r/bundle/ps_nrf52840/page/ficr.html?section=register.INFO.VARIANT

### 3.2 Firmware and compatibility registry

For each sensor, retain hardware family/revision, firmware release (when known), last observed packet format version, optional calibration/decoder profile and firmware/profile history. The server normalizes supported incoming formats to one stable public event schema.

Hardware IDs do not themselves encode the running firmware. Native compact packets include only an integer packet format version, not a full firmware release string. Record or update full firmware version separately during provisioning, maintenance or a future infrequent metadata exchange; no such exchange is required in draft 0.3. An unconfirmed firmware release must remain unknown rather than be inferred from a packet version. A reflash that does not alter packet format need not change the wire version. An observed new packet version must trigger appropriate decoder selection and, where incompatible or unsupported, a diagnostic; do not guess a firmware release from that change.

An older packet lacking hardware identity or packet version must be explicitly mapped through a known legacy source identifier, scoped by deployment/receiving gateway as necessary. Where the mapping is ambiguous, mark the packet unresolved; do not attribute it to an arbitrary sensor.

### 3.3 Server-managed collections

A collection is a named organizational association and contains a set of physical sensor IDs. Collections may describe a place, geographic region, installation, chimekeeper, creator or other organizational principle. A collection has a stable ID, name, category, description and optional public attribution/location metadata. Any sensor may appear in multiple collections; no fixed size or exclusivity is required. Site/location is represented by geographic or installation collections, with optional parent relationships for browsing (not implicit inherited membership in this draft).

Examples: Bled (12 sensors), Bled Lakeside (4), Bled Woodland (3), Slovenia (regional collection), a chimekeeper's instruments (potentially cross-site). Rename or reorganize collections without changing the sensors themselves.

Collections are discovery metadata, not live subscription topics. Administrative changes DO NOT silently alter an ncClient's chosen ensemble. A client may explicitly select all current members of a collection once, or provide an opt-in local follow-collection behavior that updates its explicit sensor subscription after discovery.

### 3.4 Client-local creative ensembles

Anyone may form an ensemble of any physical sensors drawn from the global network, independently of server collections. No account, server registration, or editing privileges are needed. An ncClient may retain ensembles locally as reusable, shareable presets/patches, with ordered sensor slots, labels, routing or mappings to instrument parameters. The server sees only connection-local subscriptions, not the user's creative organization.

The same sensor may appear in multiple ensembles or multiple local voices. The client fans one received event out to any local mappings that reference its identity. Grouping, ordering and rearrangement are compositional operations.

## 4. Data plane: sensor packets

### 4.1 Current v1 format

```json
{"data":[1,3,1,9.2,79,97.22,0]}
```

The seven positions are legacy group, triggered switch, sensor number, temperature, relative humidity, illuminance and approximate voltage.

### 4.2 Native v2 compact LoRa formats

Use minified UTF-8 JSON with a single one-character event key. A LoRa packet has exactly one of the event keys `w` or `h`, with a positional array. The gateway-specific event key `s` is not a sensor packet (see section 5.3).

Wind-actuated packet, 45 payload bytes:

```json
{"w":["0123456789abcdef",2,3,9.2,79,97.22,0]}
```

Sensor heartbeat packet, 43 payload bytes:

```json
{"h":["0123456789abcdef",2,9.2,79,97.22,0]}
```

| Field | Wind array (w) | Heartbeat array (h) | Type / unit |
|---|---:|---:|---|
| Hardware ID | 0 | 0 | String, exactly 16 lowercase hexadecimal digits including leading zeros |
| Packet format version | 1 | 1 | Integer; 2 for this format |
| Switch activated | 2 | — | Integer 1–6; absent in heartbeat |
| Temperature | 3 | 2 | Finite number, proposed °C |
| Relative humidity | 4 | 3 | Finite number, % |
| Illuminance | 5 | 4 | Finite number, lx |
| Approximate battery voltage | 6 | 5 | Finite number, proposed V |

The exact examples occupy 45 and 43 UTF-8 payload bytes respectively, excluding any trailing newline and radio framing/protocol overhead. Real sizes vary with numerical values. The heartbeat omits the switch field entirely rather than sending a null placeholder. No hardware-family prefix, long field names, group, collection, gateway ID, firmware release or timestamp is transmitted by the sensor.

The server MUST validate the message key, supported integer packet version, hardware ID syntax, exact array lengths (7 for w, 6 for h), wind switch range and finite numeric readings. Do not mistake an unusual valid environmental measurement for malformed data. Temperature and voltage units and zero-voltage semantics remain to be verified. The proposed on-air encoding is now fixed for this draft; test actual packet airtime/length on the sensors.

The version is a wire decoder identifier, not the running firmware version. The server attaches its own UTC receipt timestamp and maps the compact payload to a stable public event format (section 8).

### 4.3 Sensor heartbeat — 30 minutes of inactivity

Each sensor MUST transmit a heartbeat if no wind-actuated message has been transmitted for 30 minutes. During continuing inactivity, transmit another heartbeat every 30 minutes. Every wind-actuated transmission resets the inactivity timer; any heartbeat restarts the interval. A heartbeat carries current environmental and voltage readings, but no triggered switch.

The timer is maintained at the sensor, not inferred from server receipt (a receive-only gateway cannot acknowledge delivery over LoRa). The implementation must preserve this behavior while sleeping; randomized initial phase or a small permissible scheduling tolerance may reduce synchronized transmissions, subject to confirmation. A sensor with active wind does not transmit redundant periodic heartbeats. Server and client distinguish the actual event type; a heartbeat cannot be mistaken for a chime strike. A client MAY use heartbeat environmental data compositionally without triggering a switch event.

This sensor heartbeat is distinct from the gateway WebSocket transport heartbeat in section 5.4.

### 4.4 Optional future transmission identity

A future explicitly versioned packet format MAY add a per-boot identifier and monotonically increasing sequence number; do not silently extend the fixed v2 arrays. Sensor ID + boot identity + sequence would identify one physical transmission and enable precise cross-gateway deduplication. Rollover and reboot behavior must be specified first. Until then, payload equality alone must not be treated as proof that two wind events are duplicates.

## 5. Transport and gateway authorization

The existing endpoint is:

```text
wss://mediatedspaces.net:7777
```

WSS and TLS certificate validation are required. Each v2 connection MUST explicitly negotiate the WebSocket subprotocol `netchimes.v2` so the server can distinguish new clients from existing raw-stream clients. A v2 client MUST verify that the selected subprotocol matches the requested one. This negotiation convention is proposed, not yet deployed.

Messages are UTF-8 JSON text. No compression, fragmentation semantics, binary payloads, or outbound queueing are required by the application protocol. WebSocket framing is handled by the underlying library.

### 5.1 Gateway authentication

Each gateway possesses a unique stable ID and a unique persistent, cryptographically random 256-bit bearer key. Generate the key once during enrollment. It is not regenerated on normal reconnect.

A Node.js gateway using `ws` presents the following during the WSS upgrade:

```text
Authorization: Bearer <gateway-key>
X-Gateway-ID: <gateway-id>
Sec-WebSocket-Protocol: netchimes.v2
```

The server MUST bind publisher privileges to the authenticated connection and derive the gateway ID from that connection, not from the message payload. No credentials means an ordinary public listener; incomplete, invalid or revoked credentials MUST be rejected, rather than silently becoming a listener. Use appropriate HTTP errors before upgrading.

Store the original key only in a restricted local gateway configuration file (e.g. `.env` with mode 0600). The server stores a SHA-256 digest of the uniformly random key and compares digests in constant time. Never log keys, place them in URLs or send them to public listeners. TLS certificate checks must remain enabled and credential-bearing requests must not follow redirects. Keys are bearer credentials; anyone who steals one can impersonate that gateway until it is revoked.

### 5.2 Remote enrollment (proposed)

The public software distribution contains no shared publishing secret. A remote operator can enroll a gateway without the administrator accessing the Pi.

1. The administrator creates a single-use, expiring invitation code.
2. The installation utility generates and durably saves a gateway UUID and random key locally.
3. The operator supplies the invitation code and optional gateway name/site information.
4. Over TLS, the enrollment service receives the invitation, gateway ID and key digest, verifies the invitation and atomically consumes it while creating the gateway record.
5. The gateway connects using its original bearer key. The server verifies the key against the stored digest.

Enrollment must reject attempts to overwrite existing identities. Invitation tokens must be unpredictable, stored as digests, rate-limited, and never included in public metadata. An interrupted enrollment needs an administrator-assisted recovery or safely verified retry, not generation of duplicate credentials. A manual pending-approval path may be added for unsolicited enrollment; identity must be verified independently of self-reported information.

Administrator operations: list, disable, enable, rotate key, revoke and issue invitation. The administration interface and enrollment transport endpoint are to be specified separately; the invitation mechanism is the recommended first approach, not yet a fixed API.

Revocation MUST prevent subsequent publication, including on already-connected sockets. The server SHOULD close active sessions associated with a revoked or rotated key.

### 5.3 Publisher messages and serendipity

Since the gateway connection is already authenticated, an additional publish envelope is not necessary. A gateway forwards the successfully parsed sensor JSON to the server as a compact text message, using the same `w` or `h` format as LoRa, for example:

```json
{"w":["0123456789abcdef",2,3,9.2,79,97.22,0]}
```

The server derives gateway identity from the authenticated connection and performs identity normalization and firmware-aware decoding. Gateways can also forward known legacy JSON without interpreting its group/sensor fields; the server consults explicit legacy mappings.

Optional radio diagnostics may be appended by the gateway (not the sensor) as a compact `r` array: [RSSI in dBm, SNR in dB]. Both values must be finite numbers or null for an unavailable metric; omit r when neither is available. Example:

```json
{"w":["0123456789abcdef",2,3,9.2,79,97.22,0],"r":[-91,7.5]}
```

A compact ingress event has exactly one event key (w, h or s) and at most optional r from the trusted gateway; reject ambiguous combinations. The server separately validates the role: an ordinary public ncClient cannot send publisher messages.

Serendipity is an intentional event generated **at the gateway** when radio reception produces a birdie, blip, malformed JSON or otherwise undecodable reception. Its canonical minimal JSON message is 7 bytes:

```json
{"s":1}
```

The value 1 signifies a single serendipity impulse, not a sensor ID or switch. Optional radio data can be appended using the same r convention. No gateway ID, reason string or timestamp is required in the minimum message. The server records gateway attribution and receipt time internally; the precise cause is unknown unless independently supplied through diagnostics.

Only an authenticated publisher can submit this event. A gateway should not generate it for WSS errors, administrative commands or arbitrary public messages. A genuinely undecodable radio reception or hardware-reported payload CRC failure can yield one rate-limited serendipity event; a CRC-failed payload must never be decoded as a sensor observation. Explicit LoRa headers allow CRC-enabled and CRC-free transmitters on the same gateway. CRC status is local radio diagnostics, not a new wire field. A SPI/GPIO adapter fault is not serendipity. A validly framed but unsupported sensor packet should instead be forwarded for server-side compatibility diagnosis. The gateway must not treat a radio packet containing an s key as an authenticated gateway-generated impulse.

The server retains private gateway attribution, counts, timestamps and optional radio metadata and routes a distinct public serendipity stream independent of sensor subscriptions. No fictitious sensor is created and serendipity does not consume any of a sensor's 100 readings. Use reasonable rate limits to handle sustained interference without eliminating isolated radio events.

### 5.4 Liveness and reconnection

The server sends WebSocket ping control frames at approximately 30-second intervals; responsive gateways and listeners return pong frames. A missed heartbeat results in termination and reconnect. Transport ping/pong is not a public JSON event. Authenticated pong, connection and accepted publisher activity (including serendipity) update gateway status.

Gateways reconnect with delay and jitter, initially approximately 5 seconds with a bounded backoff for prolonged failures. The server or gateway SHOULD enforce bounded message sizes, inbound rate limits and outbound buffers; implementations may set numerical limits appropriate to deployment. Live events received while offline are discarded rather than replayed in a burst. A send callback is not an end-to-end delivery acknowledgement. The protocol initially offers best-effort live delivery, not durable or exactly-once delivery.

## 6. Control plane: discovery

An ncClient connects and requests the authoritative public network manifest.

```json
{"type":"request","request":"manifest","request_id":"m1"}
```

Example server response (illustrative):

```json
{
  "type":"manifest","request_id":"m1","protocol":"2.0","version":42,
  "sensors":[
    {"id":"nrf52840:0123456789abcdef","name":"Chime 1"},
    {"id":"nrf52840:0123456789abcdf0","name":"Chime 2"},
    {"id":"nrf52840:0123456789abcdf1","name":"Chime 3"}
  ],
  "collections":[
    {"id":"bled","name":"Bled, Slovenia","category":"place","members":["nrf52840:0123456789abcdef","nrf52840:0123456789abcdf0","nrf52840:0123456789abcdf1"]},
    {"id":"bled-lakeside","name":"Bled Lakeside","category":"installation","parent_id":"bled","members":["nrf52840:0123456789abcdef","nrf52840:0123456789abcdf0"]},
    {"id":"chimekeeper-a","name":"Chimekeeper A","category":"chimekeeper","members":["nrf52840:0123456789abcdef","nrf52840:0123456789abcdf1"]}
  ]
}
```

The manifest describes public sensor identities, names and organizational collections, not local ensembles, confidential gateway credentials or private maintenance records. Only publish approved location and attribution information. Firmware information is retained privately by default.

Optional sensor fields `latitude` and `longitude` are approved public
decimal-degree coordinates, provided together as finite numbers in
[-90, 90] and [-180, 180] respectively. Omit both for an unlocated sensor.
Only the administrator sets or clears these fields; no RF or gateway data
is interpreted as geographic location. Location changes increment the
manifest revision without changing the sensor identity, live event
format or subscriptions. Listeners should avoid inventing positions for
unlocated sensors.

The version is a persistent monotonically increasing configuration revision. Public metadata or collection changes increment it; routine sensor readings, heartbeats and private firmware observations do not unless public metadata changes.

```json
{"type":"manifest_updated","version":43}
```

Clients refresh the manifest and their discovery interface. Their explicit sensor subscriptions remain unchanged unless the client chooses to revise them. A retired/unavailable sensor can be shown as such; a local ensemble must not silently acquire a replacement hardware identity. An optional future HTTP API can provide the same manifest.

## 7. Control plane: subscriptions

Each v2 listener starts with no sensor subscriptions or event channels. An ncClient can restore its preferred local ensemble after reconnect. The server routes by explicit sensor ID, not collection or ensemble names.

A subscription contains a set of sensor IDs (or the all-sensors wildcard) and independently selected event channels: wind, heartbeat and serendipity. Wind and heartbeat are sensor-scoped; serendipity is a global, sensor-independent radio-reception stream.

Example request to receive wind events for two sensors plus serendipity:

```json
{"type":"subscribe","mode":"set","sensors":["nrf52840:0123456789abcdef","nrf52840:0123456789abcdf1"],"channels":["wind","serendipity"],"request_id":"s1"}
```

Example request for all data:

```json
{"type":"subscribe","mode":"set","sensors":["*"],"channels":["wind","heartbeat","serendipity"],"request_id":"s2"}
```

The server acknowledges the complete subscription:

```json
{"type":"subscriptions","request_id":"s1","sensors":["nrf52840:0123456789abcdef","nrf52840:0123456789abcdf1"],"channels":["wind","serendipity"],"manifest_version":42}
```

An ncClient may inspect its current subscription:

```json
{"type":"request","request":"subscriptions","request_id":"s3"}
```

Set with empty sensors and channels clears all listening. Empty sensors plus a serendipity channel is valid and listens only to serendipity. The wildcard must not be mixed with explicit IDs. Reject invalid identifiers and channel names atomically; no partial subscription change. Clients implement add/remove as a new complete set, coordinating acknowledgements in order. Subscription state is connection-local and does not require server accounts.

The server delivers an accepted event at most once per matching connection, regardless of client-local ensemble membership; separate radio receptions may still be duplicate physical transmissions. Publishers do not automatically receive broadcasts. A client can dynamically change its ensemble mappings without necessarily changing its wire subscription.

## 8. Public live event format

Every decoded compact sensor reception is normalized at the server, regardless of the firmware that produced it. The compact transmission format in sections 4–5 is distinct from this public client-facing format: internet clients receive a canonical sensor ID, event kind, UTC timestamp and standardized sensor data. Illustrative wind message:

```json
{"type":"event","kind":"wind","received_at":"2026-12-21T15:30:00.000Z","data":["nrf52840:0123456789abcdef",3,9.2,79,97.22,0]}
```

Illustrative heartbeat message:

```json
{"type":"event","kind":"heartbeat","received_at":"2026-12-21T16:00:00.000Z","data":["nrf52840:0123456789abcdef",null,9.2,79,97.22,0]}
```

The normalized array is canonical sensor ID, switch (null for heartbeat), temperature, relative humidity, illuminance, approximate voltage. For heartbeat, the server inserts the null placeholder during normalization; no null travels over LoRa. The explicit kind differentiates wind activity from heartbeat. Collections are not carried as a positional field.

Illustrative serendipity message:

```json
{"type":"serendipity","received_at":"2026-12-21T15:33:12.000Z"}
```

No sensor identity, wind switch or fabricated environmental reading is implied. The public event is a compositionally usable impulse; optional public source aliases may be considered later if a listener needs geographic routing of such events.

Receipt timestamps are generated by the server in ISO 8601 UTC with millisecond precision. They represent receipt time, not guaranteed measurement time. Keep the server clock synchronized; use insertion IDs for retention ordering if the clock changes. Private gateway IDs and radio metrics are not included in public sensor events by default.

### 8.1 Errors

Private command rejection example:

```json
{"type":"error","request_id":"s1","code":"unknown_sensor","message":"Unknown sensor identity."}
```

Suggested codes: bad_json, invalid_message, invalid_packet, unknown_sensor, unknown_channel, forbidden, rate_limited, unsupported_version, internal_error. Control errors are never converted into public serendipity. Repeated violations may result in disconnect. Do not reveal internal credentials or traces. Optional request_id is connection-scoped and echoed on originating command responses.

## 9. Server persistence and diagnostics

Use SQLite on Node.js: foreign keys, parameterized statements, transactions, WAL mode where suitable, and secured backups.

| Table | Primary key | Principal fields |
|---|---|---|
| sensors | sensor_id TEXT | name, hardware_family, hardware_revision, firmware_version, packet_version, decoder_profile, first_seen, last_seen, last_wind, last_heartbeat, last_gateway_id, total_readings |
| sensor_locations | sensor_id | optional approved public latitude and longitude |
| collections | collection_id | name, category, description, optional parent_id, approved public attribution/location |
| collection_members | collection_id + sensor_id | membership |
| sensor_firmware_history | record_id | sensor_id, observed_at, firmware_version (nullable), packet_version, decoder_profile |
| legacy_sensor_aliases | scoped legacy identity | sensor_id, decoder_profile, optional legacy output mapping |
| gateways | gateway_id | name, key_hash, status, registered_at, last_connected, last_seen, last_packet, last_serendipity, serendipity_count |
| sensor_gateways | sensor_id + gateway_id | first_seen, last_seen, packet_count, last_rssi, last_snr |
| sensor_readings | reading_id | sensor_id, gateway_id, received_at, kind, chime_number (nullable), temperature, humidity, lux, voltage, raw_json, firmware_version (nullable, registry metadata), packet_version, optional rssi/snr |
| gateway_serendipity | event_id | gateway_id, received_at, reason (nullable), optional rssi/snr |
| invitations | invitation_id | token_hash, expires_at, consumed_at, optional intended operator |
| network_metadata | singleton key | current manifest revision |

Proposed bounded serendipity history: most recent 100 persisted gateway-generated events per gateway, plus persisted count/last event. This is separate from per-sensor readings; the user-specified 100-reading limit applies to sensors, and the serendipity limit is a proposed maintenance policy.

### 9.1 Rolling sensor history

Retain up to the last 100 persisted readings (wind + heartbeat together) per physical sensor. Store normalized readings plus original received JSON where available, gateway attribution, packet/firmware profile and receipt timestamp. Do not claim byte-for-byte raw capture when the gateway reserializes.

**Live distribution takes precedence over historical persistence.** On receipt, verify the gateway's current authorization, validate, resolve the identity/decoder, normalize and timestamp. Broadcast to matching listeners immediately, without awaiting a database write or commit. Enqueue the accepted observation for a separate background persistence worker. Auth/identity lookups remain required, and their failure must prevent unauthorized or unresolved publication.

The worker batches queued records, updating gateway and sensor status, sensor-gateway relationships and observed packet format, inserting readings and pruning history in SQLite transactions. Connection and pong status, serendipity and rejection diagnostics are also recorded asynchronously. The history uses the receipt-time identity and timestamp even if authorization changes after acceptance; future messages from revoked sessions must still be rejected. New native IDs may reach wildcard listeners before background registration makes the ID available in the public manifest. Explicit subscription continues to require a registered sensor ID; unresolved legacy packets never invent identities.

Use a bounded in-memory queue and bounded batches, with no offline re-broadcast or replay of uncertain database commits. If the queue fills or storage fails, drop historical records rather than delaying live circulation. Count and report dropped/failed observations privately; stored counts represent persisted records, not all live events. A process crash can lose queued records. The v0.2.0 server uses a separate writer thread with a nominal 250 ms batch interval and a read-only WAL connection on the routing thread. The interval is a starting point, not a guaranteed latency. The design is near-real-time, not hard-real-time.

Use index (sensor_id, reading_id DESC), then bind the same sensor ID to both placeholders:

```sql
DELETE FROM sensor_readings
WHERE sensor_id = ?
  AND reading_id NOT IN (
    SELECT reading_id FROM sensor_readings
    WHERE sensor_id = ?
    ORDER BY reading_id DESC LIMIT 100
  );
```

On a serendipity event: route immediately to serendipity listeners; asynchronously update gateway last_seen, serendipity counter/time and insert/prune its separate diagnostic history. Do not update a sensor record or last valid sensor-packet time.


**Independent public query service (implementation supplement).** The same public event fields may be retrieved from a distinct WSS endpoint (proposed port 7779), subprotocol netchimes.query.v2. The live router rejects full history requests. The query process handles manifest, latest and history; it rejects subscriptions and publishing. History selects up to 100 most recent matching retained observations per sensor, up to four registered sensors per request, oldest-first with duplicates preserved. See [Query service](../servers/v2/README-query.md) for the request/response schema and deployment limits. Retention is unchanged and the database is never exposed.

### 9.2 Operational status

The following database fields reflect the most recent successfully persisted activity. Because writing is asynchronous, they may lag live activity or omit observations lost from the bounded queue.

- Gateway last_connected: last successful authenticated handshake.
- Gateway last_seen: last confirmed network activity including WSS pong and accepted serendipity.
- Gateway last_packet: last accepted sensor packet relay (wind or sensor heartbeat).
- Sensor last_seen: last accepted wind or heartbeat reception.
- Sensor last_wind: last wind-actuated reception.
- Sensor last_heartbeat: last sensor-generated health message.
- Sensor–gateway last_seen: last valid reception through that gateway.

With a 30-minute inactivity heartbeat, prolonged absence of both wind and heartbeat is now diagnostically meaningful. Proposed starting alert threshold is 65 minutes (approximately two missing heartbeat intervals plus tolerance), configurable for deployment and radio loss; it indicates possible unavailability, not proof of failure. Legacy sensors without heartbeat use a different status policy. A responsive gateway can still have a radio or sensor reception problem.

The private dashboard shows firmware/profile, battery voltage, readings, wind-switch distribution (exclude heartbeat and serendipity), gateway connectivity, last-seen, radio quality when available and serendipity counts. Raw history and gateway attribution remain private maintenance data. Bounded public observations may be retrieved through the separate read-only query service; it is not a complete archive. Keep per-gateway reception counters even if future physical-transmission deduplication is enabled.

## 10. Client interfaces

All ncClients use discovery, subscriptions and normalized event types. Clients locally retain creative ensembles and mappings, not authoritative copies of server organization. Refresh manifest after reconnect/revision changes; restore subscriptions and flag disappeared identities.

### 10.1 Web ncClient

Connect publicly, browse server-managed collections (places, installations, regions, chimekeepers/creators), select individuals or bulk-select current members, combine sensors across collections, reorder them locally and save/import/export ensemble presets. Show separate wind, heartbeat and serendipity channels. Selection changes send the union of explicit IDs; group renames or membership edits do not change a saved ensemble. An optional explicit follow-collection mode can be implemented locally. Administrative authentication is required for collection editing, provisioning and private maintenance.

### 10.2 Pure Data ncClient

Proposed messages:

| Pd message | Behavior |
|---|---|
| connect / disconnect | Manage connection |
| manifest / collections / sensors | Request or report discovery metadata |
| subscribe sensor nrf52840:0123456789abcdef | Add sensor to local subscription |
| unsubscribe sensor nrf52840:0123456789abcdef | Remove sensor |
| subscribe all | Select all sensors |
| channels wind heartbeat serendipity | Select desired event kinds |
| clear / subscriptions | Clear or inspect current subscription |

Proposed data outlet selector: wind <sensor-symbol> <switch> <temperature> <humidity> <lux> <voltage>; heartbeat <sensor-symbol> <temperature> <humidity> <lux> <voltage>; serendipity as a distinct message/bang. Pd does not need to represent JSON null as a float. Full IDs are symbols, and local voice assignments can use convenient small integers. Separate outlets for discovery/configuration and connection status; server receipt timestamps can be reported as metadata.

Max/MSP, openFrameworks, Python and other clients can adopt the same underlying wire protocol.

## 11. Migration and compatibility

Backward compatibility is principally **server-side normalization by sensor identity and packet/firmware version**, not permanent emulation of every legacy public data format.

1. Inventory deployed sensors, hardware IDs, legacy source addresses and known firmware versions.
2. Register per-sensor decoder profiles and explicit scoped legacy mappings where hardware ID is absent from the old packets. Gateway identity can help disambiguate legacy aliases but is not itself sensor identity.
3. Updated gateways forward versioned/native and legacy sensor packets without hard-coded field interpretation where possible.
4. Server selects decoder by explicit packet version and hardware identity; for older payloads without version, consult the registry and explicit legacy mapping. Track observed packet versions and separately maintained firmware revisions; reject ambiguous/incompatible packets and normalize supported sources into one public v2 event schema.
5. Legacy sensors without heartbeat remain distinguishable in the registry and maintenance interface.
6. Provision gateways before disabling unauthenticated publishing.
7. If needed during transition, maintain a separately negotiated v1 listener representation with explicit legacy output mappings, no v2 control traffic and the existing serendipity message. Do not invent old group/sensor values for new hardware. This optional legacy **client compatibility** layer is separate from the required support for mixed sensor firmware. Its duration remains open.

The live network is not modified by this document.


## 12. Implementation sequence

1. Verify hardware ID extraction, existing board inventory and compact packet size; implement wind and 30-minute idle heartbeat in sensor firmware.
2. Implement authenticated gateways, enrollment/revocation and gateway-generated serendipity.
3. Implement SQLite metadata, firmware decoder registry, asynchronous transactional rolling histories and liveness, with near-real-time routing ahead of storage.
4. Implement manifest, organizational collections, explicit sensor/channel subscriptions and normalized event delivery.
5. Build secure administrative web interface.
6. Build public web ncClient with local ensembles; implement Pd ncClient and other clients.
7. Test mixed firmware, real gateways, radio reception, reconnect, collection edits, revocation, malformed packets and inactivity.

### Initial acceptance tests

- Public listener cannot publish or modify organizational collections; invalid/revoked gateway sessions cannot publish.
- One gateway relays multiple sensors with hardware identities; full 64-bit IDs remain exact through JSON, SQLite and Pd symbols. Verify the exact example packet lengths (45, 43, 7 bytes) and reject incorrect wire array lengths, missing IDs, unsupported versions, malformed switch values and multiple event keys.
- A sensor reflash preserves hardware ID; observed packet versions are decoded correctly, and firmware release metadata is updated separately when known. Ambiguous legacy aliases do not get assigned arbitrarily.
- A sensor generates wind events immediately and a heartbeat after 30 minutes of inactivity; continued inactivity produces subsequent heartbeats; wind resets the timer; heartbeat cannot trigger a chime switch.
- A sensor appears in multiple collections without receiving duplicated network events. Changing collection membership does not silently alter a client's locally saved ensemble.
- Listener can select wind, heartbeat and independent serendipity; malformed radio reception produces gateway-attributed serendipity, not a fake sensor reading.
- A reconnecting client refreshes manifest and restores chosen IDs/channels.
- Under normal storage conditions, each sensor retains its latest 100 persisted combined wind/heartbeat records across server restart; gateway serendipity history is separate. A blocked or failed writer must not prevent otherwise authorized live distribution; queue overflow must stay bounded and report lost history.
- Gateway pong updates gateway liveness, not sensor liveness. Sensor heartbeats update sensor last_seen/last_heartbeat, not last_wind.
- TLS validation failure stops publication. Revocation applies to active publisher sessions.

## 13. Decisions remaining for review

- Verify nRF52840 board/core extraction and other existing sensor hardware ID strategies, separately maintained firmware metadata and legacy alias mappings.
- Test the agreed compact on-air encoding against payload size/airtime budget; confirm environmental units and missing-reading semantics.
- Confirm heartbeat tolerance/initial phase and low-power implementation.
- Confirm invitation workflow, enrollment API, administrative authentication, and precise transport limits.
- Decide public collection attribution/location policy and whether public gateway aliases are useful for geographic serendipity selection.
- Confirm rfm9x RSSI/SNR metadata on the supported gateway boards and serendipity behavior under sustained interference.
- Decide on transmission sequence/boot identity for cross-gateway deduplication.
- Determine if temporary v1 listener compatibility or historical query/replay is needed.

**Core principle:** hardware identifies sensors; collections describe the network; ensembles are fungible local creative configurations; subscriptions connect the two without prescribing how the data is used. Near-real-time event distribution takes precedence over historical data persistence.
