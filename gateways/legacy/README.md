# Legacy LoRa gateway

Archival snapshot of the Node.js gateway supplied by the project author. This
is the earlier receiver/forwarder, not the proposed netChimes2027 v2 gateway.

## Behavior

- Uses the rfm9x Node.js package to receive LoRa packets.
- Connects to a configured WebSocket server and sends a greeting on connection.
- Parses radio payloads as JSON and forwards them when the socket is ready.
- Sends a serendipity event when parsing fails.
- Restarts reception after a packet and attempts to reconnect after a five-second disconnection.

The original radio settings, GPIO assignments and forwarding behavior are retained.

## Local configuration

The archived source uses ES modules and the runtime's global WebSocket implementation.
It requires a compatible Node.js runtime, the original rfm9x dependency and compatible
LoRa hardware. Dependency versions are not pinned in the supplied source.

Set NETCHIMES_WS_URL to the existing server URL in your local environment.
Do not commit actual endpoints containing credentials, authentication material,
private keys or deployment-specific configuration.

```sh
export NETCHIMES_WS_URL='wss://gateway.example.invalid'
node gateway.mjs
```

The example address is deliberately nonfunctional.

## Sanitization and status

The original deployment URL was replaced by an environment variable. The missing
initial letter in the import statement and two truncated comments were corrected.
No passwords, access tokens, private keys or device identifiers were present in
the submitted code. Syntax checked; hardware and live server testing were not performed.

This is an archival import, not a production-ready implementation. Existing
limitations include disabled radio CRC checking, no authenticated publishing,
a socket-ready flag that is not immediately cleared on disconnection, and an
unguarded serendipity send. The latter can fail while disconnected. These behaviors
are retained for historical fidelity. Check radio parameters against the actual
hardware and local requirements before reuse.

See the [v2 protocol draft](../../docs/netChimes-Protocol-v2.0-Draft-0.3.md)
for the revised authentication and transport design.
