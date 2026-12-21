# netChimes gateways

Gateway implementations receive LoRa sensor packets and relay them to the netChimes server using authenticated WSS. This directory is intended for receiver software, gateway configuration templates, diagnostics and deployment documentation.

The proposed v2 gateway identity, authentication, packet forwarding, reconnection and serendipity behavior are specified in the [protocol draft](../docs/netChimes-Protocol-v2.0-Draft-0.3.md).

Do not commit real gateway keys, credentials or deployment-specific private configuration. Include sanitized examples instead.

## Implementations

- [`legacy/`](legacy/) — sanitized original Node.js LoRa-to-WebSocket gateway source.
- [`v2/`](v2/) — gateway v0.1.0 implementing Draft 0.3 publishing, local provisioning, bounded reconnect and receive handling; simulated tests pass, hardware and live integration pending.

