# Legacy netChimes sensor firmware

Sanitized archival copy of the Spark/Particle Photon-era netChimes firmware, from the original repository's application sources and raw draft. Not the proposed LoRa sensor firmware for netChimes2027.

| Source | Historical function |
|---|---|
| netChimes1.0/ | Generic six-switch sensor, debounce, Particle data and JSON events. |
| Bournemouth/ and Chicago/ | Historical v1.0 deployment variants; site coordinates and city values replaced with neutral placeholders. |
| netChimes2/ | Later Photon firmware with stored configuration, serial setup, sensor events, IP/geolocation lookup and cloud-exposed variables/functions. Includes original HttpClient helper. |
| raw/netChimes2016.txt | Earlier working source draft; the second original raw file was byte-identical and is not duplicated. |

## Archival changes and limitations

- No passwords, access tokens, Wi-Fi credentials or private keys were identified in the imported application sources.
- Hard-coded geographic coordinates and location values in v1.0 were neutralized. The v2-era lookup hostnames were replaced with reserved example.invalid placeholders to avoid contacting historical endpoints.
- Historical runtime handling of IP/MAC, geographic metadata, EEPROM configuration and Particle cloud variables is retained for reference. Review privacy, bounds checking, provisioning, cloud exposure and transport before reusing any code.
- Original copyright headers and the accompanying historical license text are included. The large Particle firmware SDK, build binaries, spreadsheets and device-specific data are not imported.
- No board compilation, flashing or runtime testing was performed; the archive is not a production-ready firmware release. The legacy HTTP lookup will not work with the placeholder hosts.

The new sensor implementation is specified separately in the [v2 protocol draft](../../docs/netChimes-Protocol-v2.0-Draft-0.3.md).
