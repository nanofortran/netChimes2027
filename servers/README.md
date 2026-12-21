# netChimes servers

Server implementations for accepting authenticated gateway traffic and distributing normalized public events to listeners.

This directory is intended for the event service, sensor registry and collections, discovery and subscription endpoints, private rolling history, administrative tooling, tests and deployment documentation.

The [protocol v2.0 draft](../docs/netChimes-Protocol-v2.0-Draft-0.3.md) defines the planned wire formats, authentication, data model and migration behavior.

Do not commit real server credentials, keys, production databases or private deployment configuration. Include sanitized examples instead.

## Implementations

- [`legacy/`](legacy/) — sanitized archival copy of the original Spark/Particle-era server.
- [`v2/`](v2/) — reference server v0.1.0: authenticated WSS, SQLite registry and histories, normalization, manifest and subscriptions, local administration; simulated tests pass, real WSS integration pending.

