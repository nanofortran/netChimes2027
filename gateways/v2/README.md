# netChimes gateway v2 — v0.2.0

Receive-only LoRa-to-WebSocket gateway for Raspberry Pi / Orange Pi,
implemented against [netChimes Protocol v2.0 Draft 0.3](../../docs/netChimes-Protocol-v2.0-Draft-0.3.md).
The [legacy gateway](../legacy/) remains unchanged.

**Status:** implementation and dependency-free simulated tests pass.
Actual rfm9x hardware, the installed ws package, TLS handshake and a v2
server have not been integration-tested. The existing public endpoint
is not presumed to support v2 yet. Do not replace a working legacy
gateway until the new server and gateway have been tested together.

## Responsibilities

- Receive and relay compact native wind (`w`) and heartbeat (`h`)
  JSON, plus legacy `data` packets. Preserve 64-bit sensor identifiers
  as strings; no local identity assignment, grouping, deduplication or
  sensor-heartbeat generation.
- Use authenticated WSS with the `netchimes.v2` subprotocol. The
  gateway ID and bearer key are sent only in the upgrade headers.
- Generate `{"s":1}` from undecodable radio payloads, not network errors.
  Drop RF packets containing a reserved gateway `s` or control key.
- Forward unsupported but parseable sensor objects to the server for
  diagnosis. The server remains responsible for complete schema,
  version, authorization, decoder and identity validation.
- Optionally append trusted driver RSSI/SNR as `r`. Discard any
  sensor-supplied radio metadata.

## Install on the gateway

Use a current maintained Node.js release (22 or newer), a compatible
rfm9x installation and the appropriate LoRa radio attached to the Pi.

```sh
cd gateways/v2
npm install
npm test
```

The package uses ws 8.x (8.18 or newer) and the rfm9x package/API
already used by the original gateway. The exact deployed rfm9x version
is not yet known; the manifest leaves it unpinned. Verify the installed
version and native hardware build on the target board, and retain the
generated lockfile once a compatible installation is established.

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

The init settings are derived from the supplied legacy gateway. Frequency
is explicitly provisioned; CRC checking defaults to false for compatibility
with old sensors. Review radio frequency, wiring, packet configuration and
CRC behavior on the actual hardware before changing them. There is no
radio transmission in this application.

The config file also holds `radioDiagnostics: false`. If the installed
rfm9x driver is verified to expose numeric `packet.rssi` (dBm) and
`packet.snr` (dB), enable this locally to append the optional diagnostics
array. Missing metrics become null; omit the array if neither is available.
The driver API and units have not yet been verified on hardware.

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
A radio adapter/rearm failure is fatal, so a process supervisor may restart
it rather than allow silent radio failure.

## Tests and next steps

Run `npm test` to check credentials and file permissions, exact wire
examples, legacy/unsupported packets, spoofing, diagnostics, rate limits,
reconnect/backpressure, the requested TLS/subprotocol settings and radio
receive rearming. Tests use Node's built-in test runner.

Still to validate on the target Pi and a staged v2 server:

1. Dependency versions and hardware init, reception and rearm.
2. Actual authenticated WSS upgrade; wrong/expired certificate,
   wrong subprotocol, invalid/revoked key and redirect rejection.
3. Server ping/pong, reconnect, no offline replay and active revocation.
4. Native and legacy sensor packets, interference and diagnostics.
5. Manual registration and invitation workflow with the staged server.
6. Long runs with radio and server faults, logging and supervised restarts.

References: [ws API documentation](https://github.com/websockets/ws/blob/master/doc/ws.md).
