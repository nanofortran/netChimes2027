# netChimes sensors

Embedded firmware for standalone solar-powered, wind-actuated sensor nodes.

The v2 message formats and behavior are defined in the [protocol draft](../docs/netChimes-Protocol-v2.0-Draft-0.4.md). Electrical designs belong in [hardware](../hardware/); mechanical designs belong in [fabrication](../fabrication/).

## Implementations

- [Native v2 firmware — hexNode v4.0](v2/) — staged RAK4631 LoRa sensor with hardware identity, wind and idle heartbeat; host-side protocol tests pass, board compilation and physical testing pending.
- [Legacy LoRa firmware — hexNode v3.5b](legacy/hexNode_v3_5b/hexNode_v3_5b.ino) — original user-supplied working baseline, preserved unchanged for rollback.
- [Historical Particle firmware](legacy/) — sanitized Particle Photon-era firmware and historical draft.
