# Legacy LoRa gateway — source import pending

The earlier Raspberry Pi/Orange Pi gateway was discussed in development conversations, but the original JavaScript file is not present in the accessible saved files or repositories. This note records the recovered design, not a source-code backup or a replacement implementation.

The historical gateway uses the Node.js rfm9x package for LoRa reception and a WebSocket connection to forward sensor packets to the server. It parses incoming radio payloads as JSON, forwards decoded messages, reports undecodable receptions as serendipity messages, resumes listening after reception, and reconnects after WebSocket disconnection.

Import the original gateway source here after checking for credentials, private keys, real device IDs, and deployment-specific configuration. The destination endpoint and any authentication material should be supplied through local configuration, not committed.

See the [v2 protocol draft](../../docs/netChimes-Protocol-v2.0-Draft-0.3.md) for the revised gateway architecture.
