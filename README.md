# netChimes2027

*A new take on an old idea: netChimes for a newer generation.*

[netChimes](https://netchimes.org) is a globally distributed, wind-actuated musical instrument and environmental sensing network. It makes the ambient motion of the wind available as a stream of real-time data that can animate sound, imagery, objects, installations and other generative processes.

Rather than prescribing how the wind is to be heard or represented, netChimes provides a common infrastructure through which artists and other participants can form their own instruments, ensembles and relationships with the environment.

This repository documents the next generation of netChimes. The version 2.0 protocol is currently a working design specification, not a statement that the existing network already implements these features.

## Repository layout

| Directory | Purpose |
|---|---|
| [`clients/`](clients/) | ncClient implementations and examples for consuming the public event stream. |
| [`gateways/`](gateways/) | LoRa receiver and authenticated gateway publishing implementations. |
| [`servers/`](servers/) | Server implementations, registry, public subscriptions and administrative tooling. |
| [`sensors/`](sensors/) | Embedded wind-chime sensor firmware, sensing, LoRa transmission and power management. |
| [`hardware/`](hardware/) | Electrical schematics, PCB designs, bills of materials and prototype testing. |
| [`fabrication/`](fabrication/) | Mechanical drawings, 3D-printable parts, enclosures and assembly instructions. |
| [`docs/`](docs/) | Shared protocol specifications and design documentation. |

The implementation directories contain preserved legacy code and staged v2 implementations. The existing network and the proposed v2 architecture remain distinct.

## System architecture

```text
Solar-powered wind chime sensors
              │ LoRa
              ▼
       Local gateways
              │ Authenticated WSS
              ▼
        netChimes server
              │ Public WSS
              ├── Web clients
              ├── Pure Data clients
              └── Installations and other creative applications
```

The system consists of four principal components:

| Component | Function |
|---|---|
| Wind chime sensor | Translates wind movement into discrete events alongside environmental measurements. |
| Gateway | Receives LoRa transmissions from nearby sensors and relays them to the internet. |
| Server | Authenticates gateways, identifies sensors, normalizes messages, tracks network status and distributes live data. |
| ncClient | Discovers sensors, subscribes to selected events and uses the data in a locally defined creative process. |

## Wind chime sensors

Each sensor is a standalone, solar-powered device. A hanging sail catches the wind and moves relative to the sensor body. Magnets and six Hall-effect sensors translate this motion into discrete switch events. A 3D-printable neck and collar connect the sail assembly to a weather-resistant enclosure housing the electronics.

In addition to the triggered switch, each wind event carries temperature, relative humidity, illuminance and approximate battery voltage.

### Reference hardware

The following is the existing prototype component selection. It is a starting point for development, not a finalized bill of materials or a requirement for every future sensor.

| Component | Purpose |
|---|---|
| RAKwireless RAK4631 WisBlock Core | nRF52840 microcontroller with LoRa and Bluetooth |
| RAKwireless RAK19003 base board | Programming, battery connectivity, solar charging and GPIO |
| [AHT20](https://www.adafruit.com/product/4566) | I²C temperature and humidity sensor |
| [VEML7700](https://www.adafruit.com/product/4162) | I²C illuminance sensor |
| [MCP23008](https://www.adafruit.com/product/593) | I²C digital I/O expander for the switch inputs |
| Six non-latching, omnipolar Hall-effect sensors (e.g. AH1815) | Detect movement of the sail's magnet; momentary active-low operation |
| Solar panel and rechargeable battery | Standalone power |
| Frequency-matched LoRa antenna | Radio communication with the gateway |
| [Protoboard](https://www.adafruit.com/product/1609) | Prototype electrical interconnection |
| 3D-printable neck and collar | Mechanical connection between sail and enclosure |
| Weather-resistant enclosure (approximately 100 × 100 mm) | Protects the electronics; incorporates a light-transparent window and a breather vent |

The board/core, antenna and LoRa configuration must suit the deployment region and its applicable radio regulations. Antenna selection, enclosure material, illuminance window, venting, winter operation and a future custom PCB remain areas for prototype development.

## Gateway

A local gateway receives packets from any number of sensors within radio range. The current hardware approach uses a Raspberry Pi or Orange Pi, a receive-only LoRa radio, and Node.js with the `rfm9x` and `ws` packages.

Native sensors need only a unique identifying string and valid packet format; they do not authenticate with a gateway or require gateway-specific enrollment. The gateway does not define sensor identity or collection membership. Its role is to relay incoming packets to the server, with optional radio diagnostics. Under the proposed v2 protocol, each gateway has a unique ID and persistent authentication key, while public clients can listen without publishing credentials.

## Events and data

The revised protocol distinguishes three kinds of events:

| Event | Meaning |
|---|---|
| **Wind** | A wind-actuated switch event, accompanied by environmental measurements. |
| **Heartbeat** | An environmental status message sent after 30 minutes without a wind event, and every 30 minutes during continuing inactivity. |
| **Serendipity** | A gateway-generated impulse arising from an undecodable radio reception, rather than a particular physical sensor. |

Heartbeats allow quiet sensors to remain observable without introducing artificial wind events. Serendipity retains the possibility that otherwise extraneous radio activity becomes compositional material.

### Compact transmission examples

The proposed v2 formats use brief JSON messages to reduce the amount of data sent over LoRa and relayed by the gateway. These examples use a fictitious hardware identifier and illustrative measurements.

Wind (sensor):

```json
{"w":["0123456789abcdef",2,3,9.2,79,97.22,0]}
```

Heartbeat (sensor):

```json
{"h":["0123456789abcdef",2,9.2,79,97.22,0]}
```

Serendipity (gateway):

```json
{"s":1}
```

Wind and heartbeat arrays contain the hardware ID, packet format version, and environmental readings; wind additionally includes the triggered switch (1–6). The server converts incoming packets into a consistent public event format with a canonical sensor ID and receipt timestamp. The complete field definitions, units, validation and legacy compatibility rules are in the [protocol specification](docs/netChimes-Protocol-v2.0-Draft-0.4.md).

## Physical network and compositional network

A central principle of netChimes2027 is that **the physical topology of the network is independent of its compositional topology.**

- **Sensors** have persistent identities derived from their hardware. Relocating or reflashing a sensor does not change its identity.
- **Collections** are server-managed organizational associations: for example, an installation, a city, a region or a chimekeeper's instruments. A sensor may belong to multiple collections.
- **Ensembles** are creative configurations assembled locally by a listener. An ensemble can incorporate sensors from different places and collections, in any order, with mappings specific to that work.

Collections help participants discover the network; they are not fixed subscription groups. Listeners subscribe to individual sensor identities (or all sensors) and choose which event types to receive. Changing a collection does not silently change a locally saved ensemble.

## Server and clients

The proposed v2 server provides:

- Secure WebSocket transport and authenticated gateway publishing.
- Public discovery and subscription without a listener account.
- A versioned network manifest, including sensors and collections.
- Normalization of supported legacy and current sensor packet formats.
- SQLite-based identity, metadata and status records.
- A best-effort rolling history of the latest 100 persisted wind events and heartbeats combined per sensor, accessible as public observation fields through an independently deployed read-only query service. Live near-real-time distribution takes precedence over database writes.
- Administrative controls for gateway enrollment, revocation, collections and diagnostics.

The public event stream is intended for use by web applications, Pure Data, Max/MSP, openFrameworks, Python and other environments. A client determines how the data is mapped to its own instruments and processes; the server does not prescribe musical or visual mappings.

Creative uses might include distributed wind instruments, environmentally actuated granular synthesis, generative audiovisual systems, networked installations and live performance.

The experimental [public query service](servers/v2/README-query.md) uses WSS port 7779 (if available) and subprotocol netchimes.query.v2, independent of the live event service. It supports history, latest and manifest without an account. It must be installed and explicitly enabled separately.

## Development status and roadmap

> **Experimental infrastructure — not production-ready.** Much of netChimes2027 remains untested. Passing unit, simulated transport, SQLite and local HTTPS tests does not establish that the complete system works in the field. End-to-end gateway/server/client integration, physical radio hardware, mixed sensor firmware, browser usability, TLS deployment, load, latency, power and long-running reliability remain to be validated. The existing live network has not been migrated to this implementation.

Version 2.0 is under design and development. The [v2 gateway v0.2.0](gateways/v2/) implements authenticated publishing, persistent local provisioning, compact/legacy forwarding, serendipity, and reconnect handling. Its dependency-free simulations pass; real radio, TLS and server integration remain untested. It includes an optional HTTPS invitation enrollment utility; the gateway generates and retains its own key.

The [v2 server v0.3.0](servers/v2/) now broadcasts validated observations before background SQLite persistence. It implements authenticated publishing, bounded batched retention and diagnostics, mixed-format decoding, public discovery/subscriptions, a local administration CLI, and a separate private HTTPS [administrative interface](servers/v2/admin-web/README.md) for gateway enrollment, sensor metadata, collections and diagnostics. Real loopback HTTPS administration tests pass. SQLite, background worker and simulated transport tests pass; real WSS and gateway integration remain to be verified. The legacy service is unaffected.

The initial implementation sequence is:

1. Validate hardware identities, compact packets and low-power heartbeat behavior.
2. Bench-test the implemented v2 gateway and HTTPS invitation enrollment.
3. Stage-test the implemented server registry, firmware compatibility and rolling histories.
4. Integration-test public discovery, collections and sensor/event subscriptions.
5. Validate the implemented administrative interface; develop public web and Pure Data clients.
6. Test mixed sensor firmware, radio conditions, reconnection and real deployments.

The existing netChimes network and the proposed 2027 architecture should not be conflated. Implementation details, compatibility, power performance and operational behavior still require testing.

## Documentation

- [First v2 bench-test checklist](docs/netChimes-v2-Bench-Test-Checklist.md): step-by-step Ubuntu server and Raspberry Pi gateway installation, enrollment, live event tests and recovery checks.

- [Administrative web service](servers/v2/admin-web/README.md): setup, invitation workflow, registry and diagnostics.
- [Gateway enrollment API](docs/gateway-enrollment.md): implementation supplement to protocol Draft 0.4.

- [netChimes Protocol v2.0 — Draft 0.4](docs/netChimes-Protocol-v2.0-Draft-0.4.md): current working specification, including near-real-time priority, wire formats, authentication, data model, client behavior, migration and acceptance tests. [Draft 0.3](docs/netChimes-Protocol-v2.0-Draft-0.3.md) is preserved for comparison.
- [Original netChimes repository](https://github.com/nanofortran/netChimes): earlier development.
- [Pure Data tools](https://github.com/nanofortran/Pure_Data): related reusable externals and instruments; the generic WebSocket external is a foundation for, not yet a completed implementation of, the proposed v2 ncClient.

## Project website

[netchimes.org](https://netchimes.org)
