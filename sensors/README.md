# netChimes sensors

Embedded firmware for standalone solar-powered, wind-actuated sensor nodes.

This directory is intended for firmware, board configuration, sensor drivers, Hall-effect switch handling, environmental measurements, compact LoRa messages, heartbeat scheduling, persistent sensor identity and low-power operation.

The proposed v2 message formats and behavior are defined in the [protocol draft](../docs/netChimes-Protocol-v2.0-Draft-0.3.md). Electrical designs belong in [hardware](../hardware/); mechanical designs belong in [fabrication](../fabrication/).

## Implementations

- [`legacy/`](legacy/) — sanitized Particle Photon-era firmware and historical draft.
- Current LoRa sensor implementation: source import pending.

