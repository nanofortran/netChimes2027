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
chime or animated circle. No new sounds are added. The transparent canvas
tracks the Leaflet map container (HTTPS tiles). Wind pulses use the
sensor's public latitude and longitude from the manifest, reprojected as
the visitor pans, zooms or resizes. Each located site also has a small
continuous silent pulsing marker, visible even with no wind observations.
Sensors sharing exactly the same location share one idle marker. These
markers denote configured sites, not sensor liveness. Hover or tap a
site marker to inspect the most recently saved temperature (°C),
relative humidity (%), light (lux), battery voltage (V), event type,
and server receipt time (visitor's local time). Readings appear as a
small 12px line immediately beneath the map, not over it. Hover or focus
shows the line; leaving clears it, and a click/tap pins it until a
map-background click (or Escape). The data strip updates on live
wind/heartbeat events without replaying the saved observation.
For co-located sensors, up to 16 readings share the horizontally
scrollable strip, with an explicit count if more sensors share the site.
On narrow screens the readings wrap within a bounded-height strip. An older or
unavailable server is handled without interrupting live listening.
The feature requires the server's new read-only `latest` request;
upgrade the server before deploying the site. No new ports, schema,
firmware, gateway software or administrator access are needed.
 Every reload fits the entire world
to the map viewport regardless of sensor locations; manifest updates
never reset the visitor's view. An
unlocated sensor still sounds but does not draw a geographically
misleading pulse. Map clicks only interact with the map; they never
generate an artificial chime or visual pulse.

Set coordinates in the admin dashboard (**Sensors → Edit Metadata**).
They are public: use approved approximate coordinates for private sites.
No firmware or Pi change is required. Both v2 server services and this
website must be updated for the location feature. The existing database
is upgraded additively; back it up before restarting the services.

The status indicator distinguishes a subscribed live connection from
connecting/retrying. Click **Enable sound** to unlock browser audio and load/decode the six
original MP3 samples using the browser’s native HTML audio player. The button changes to **Mute sound**
only once the media elements have initialized. Each switch has four
reusable voices for overlapping strikes. On the explicit enable click,
each media element plays a short, silent PCM file with mute off; the same
element then switches to its chime sample. This is intended to respect
Safari’s per-element playback permission without making a sound on click.
The browser may still deny playback by policy; report and retry rather
than silently fail. The live Safari/Firefox test remains necessary. **Retry sound** indicates a load or playback
error (browser console includes the reason). Earlier arrivals are not
replayed when audio is enabled. Mute sound does not stop visual events
or network reception.

## Visual performance

The wind animation uses a real-time 3.3-second lifetime, independent of
the frame rate. It retains the newest eight rings at any one site (even
when several sensors share those coordinates), with a global maximum of
48 wind rings. Under heavy activity older visuals are retired first;
the existing audio handler receives every live wind message, subject to
its existing four-voice-per-sample playback policy.

The canvas targets 30 fps at one pixel per CSS pixel, skips offscreen
circles, and caches one projection per site until the map moves, zooms,
resizes or the manifest changes. Leaflet handles normal marker movement;
the transparent hover targets are reassigned only when their world copy
changes. The pulsing site dots retain their two-second cycle, and open
sensor reading strips coalesce live reading updates to five per second. Saved
reading requests, network events and audio dispatch are unchanged.

The tests exercise a 1,000-event burst, co-located sensors, global bounds,
wall-clock expiry, map panning, viewport culling and reading strip updates. Actual
GPU/CPU performance and motion smoothness require a browser test.

## Deploy (static HTML, no backend/build required)

1. Preserve a backup of the current website document root.
2. Copy the **contents** of `v2/` into a private preview folder on the
   existing web host for testing. Keep the index and assets directory
   structure intact; do not upload the entire Git repository as a site.
3. Open the preview from an allowed test network. Expect **Live** after
   subscription; click **Enable sound**, trigger each switch on the
   sensor and observe the matching color/sample at the configured sensor location. Try a heartbeat, map click (no sound or pulse),
   resize, reload and reconnect.
4. After successful tests, replace the public site files with the
   validated v2 files. Restore the legacy backup if needed.

The browser connects directly to the WSS server; if 7778 remains limited
to the bench-test IP, a public visitor will not connect. Coordinate a
public launch and review the WSS firewall/listener and deployment
security first. Do not expose the private admin listener (8443) or
optional enrollment endpoint just to make the public website work.
A Mac hosts-file override that resolves mediatedspaces.net to loopback
for the admin SSH tunnel will also affect this website's WSS requests.
Use a preview browser/device with normal hostname resolution or keep a
separate SSH forwarding rule for local port 7778 during the bench test.

## Local testing

From the repository root:

```sh
node --test clients/web/tests/*.test.mjs
python3 -m http.server 8080 --directory clients/web/v2
```

Open http://localhost:8080 in a browser on an allowed test network.

The automated tests exercise the real v2 server decoder against the
browser client, subscription/reconnect behavior, all six original
sample selections, silent heartbeat/serendipity, location changes,
map reprojection, removal of local click previews, and audio unlock/load failure using mocked browser libraries. Real CDN loads, the
deployed TLS/WebSocket, browser audio playback and physical RF inputs
still require live testing. The original p5 and Leaflet CDN versions and the Blinker font are retained;
Native HTML audio playback avoids the silent Web Audio output observed on
the bench-test browser, without adding a library dependency. No new music is generated.
