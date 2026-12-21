# Legacy netChimes server

Sanitized archival snapshot of the earlier Spark/Particle-era server implementation. It is preserved for historical reference and as a starting point for understanding the original event-stream forwarding architecture, not as the netChimes2027 v2 server.

| File | Historical purpose |
|---|---|
| ncSpark.js | Receives the Particle/Spark 'data' event stream and broadcasts messages to WebSocket clients (port 4000). |
| ncSparkJSON.js | Receives 'json' events and rebroadcasts them to WebSocket clients (port 4040). |
| test.js | Retrieves device registry output and writes a local devices.json. |
| devices.example.json | Synthetic example of the original double-encoded JSON registry format. No real device records are included. |

## Sanitization

Embedded access-token and device-ID fields, credential-bearing URLs, and private endpoint examples were removed. The unused insecure TLS options were also removed. The original device registry is not copied; the example is fictional.

To configure an isolated historical test, provide the corresponding event-stream URL via the NETCHIMES_PARTICLE_EVENT_URL environment variable, or a device-list URL via NETCHIMES_PARTICLE_DEVICE_LIST_URL for test.js. Set these outside Git; the values may contain credentials. Do not commit them, real device records, or private keys.

The original scripts used Node.js packages express, logfmt, eventsource, ws, request and jsonfile. Their versions were not recorded in these scripts. No compatibility or live integration testing has been performed for this archival import.

**Do not deploy these scripts as a public or production server.** The historical WebSocket broadcast code does not authenticate publishers, authorize messages, or implement the v2 protocol. The original broadcast behavior is retained as historical source.

See the [v2 protocol draft](../../docs/netChimes-Protocol-v2.0-Draft-0.3.md) for the replacement architecture.
