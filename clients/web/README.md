# netchimes.org — public browser listener

- `legacy/`: user-supplied October 2026 website source, unmodified apart from omission of macOS metadata.
- `v2/`: revised static site, including the original six MP3 files byte-for-byte, using the v2 public listener.
- `tests/`: simulated browser client and visual/audio dispatch tests (Node.js standard library).

## What changed

The website connects to `wss://mediatedspaces.net:7778/` with WebSocket
subprotocol `netchimes.v2`. It requests the manifest, subscribes to all
sensors and the wind, heartbeat and serendipity channels, refreshes the
manifest on changes, and reconnects after 5 seconds if disconnected.
A missing subscription acknowledgement is treated as a failed connection.
No publisher credentials or administrator authentication are sent.

The six original samples retain their color mappings; v2 public switch
1 plays chime0.mp3, 2 plays chime1.mp3, through 6 playing chime5.mp3.
Heartbeats and serendipity are received separately but do not trigger a
chime or animated circle. No new sounds are added. The canvas stays
centered over the existing map (Leaflet with HTTPS tiles); its dimensions
track the map container. The previous nonfunctional placeholder locations
and undefined coordinate references were removed; v2 sensor metadata
does not currently expose geographic coordinates. A map click is still a
local random-chime preview, not a network observation.

The status indicator distinguishes a subscribed live connection from
connecting/retrying. Enable sound by clicking the button or map, as
browsers may require a visitor gesture before playback. Earlier arrivals
are not replayed when audio is enabled. Mute sound does not stop visual
events or network reception.

## Deploy (static HTML, no backend/build required)

1. Preserve a backup of the current website document root.
2. Copy the **contents** of `v2/` into a private preview folder on the
   existing web host for testing. Keep the index and assets directory
   structure intact; do not upload the entire Git repository as a site.
3. Open the preview from an allowed test network. Expect **Live** after
   subscription; click **Enable sound**, trigger each switch on the
   sensor and observe the matching color/sample. Try a heartbeat, local
   map click, resize, reload and reconnect.
4. After successful tests, replace the public site files with the
   validated v2 files. Restore the legacy backup if needed.

The browser connects directly to the WSS server; if 7778 remains limited
to the bench-test IP, a public visitor will not connect. Coordinate a
public launch and review the WSS firewall/listener and deployment
security first. Do not expose the private admin listener (8443) or
optional enrollment endpoint just to make the public website work.
A Mac hosts-file override that resolves mediatedspaces.net to loopback
for the admin SSH tunnel will also affect this website's WSS requests.
Use a preview browser/device with normal hostname resolution.

## Local testing

From the repository root:

```sh
node --test clients/web/tests/*.test.mjs
python3 -m http.server 8080 --directory clients/web/v2
```

Open http://localhost:8080 in a browser on an allowed test network.

The automated tests exercise the real v2 server decoder against the
browser client, subscription/reconnect behavior, all six original
sample selections, silent heartbeat/serendipity, and centered circle
coordinates using mocked browser libraries. Real CDN loads, the
deployed TLS/WebSocket, browser audio playback and physical RF inputs
still require live testing. The original p5, Howler and Leaflet CDN
versions and the Blinker font are retained; no new music is generated.
