// Existing netChimes map, six chime samples and expanding-circle visual.
// Public v2 events use switch numbers 1–6, unlike the original 0–5 samples.
const tracks = Array.from({length:6}, (_, i) =>
    new Howl({src:[`./assets/audio/chime${i}.mp3`],preload:true}));
const palette = [[100,0,0],[0,100,0],[0,50,100],
    [100,50,0],[0,100,50],[50,100,0]];
const MAX_ICONS = 128;
let icons = [];
let locations = new Map();
let initialViewSet = false;
let map, canvas, client, resizeObserver;
let ready = false, soundEnabled = false;
let sensorCount = null, connectionStatus = 'connecting';

function showStatus(status) {
    connectionStatus = status;
    const el = document.getElementById('connection-state');
    const labels = {connecting:'Connecting…',retrying:'Disconnected · retrying',
        disconnected:'Disconnected',live:'Live'};
    const count = status === 'live' && sensorCount !== null
        ? ` · ${sensorCount} sensor${sensorCount === 1 ? '' : 's'}` : '';
    el.textContent = (labels[status] || 'Disconnected') + count;
    el.dataset.status = status;
}

function setup() {
    const frame = document.getElementById('map-frame');
    // The first located sensor manifest frames the network; later updates
    // do not interrupt visitors who are panning or zooming.
    map = L.map('map',{zoomAnimation:false}).setView([15,0],2);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
        maxZoom:19, attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }).addTo(map);

    canvas = createCanvas(frame.clientWidth,frame.clientHeight);
    canvas.parent('visual-overlay');
    colorMode(RGB,100);
    ready = true;
    resizeObserver = new ResizeObserver(resizeVisual);
    resizeObserver.observe(frame);
    map.on('click', async () => {
        await enableSound();
        strike(Math.floor(Math.random()*6)+1);
    });
    document.getElementById('sound-toggle').addEventListener('click',async () => {
        if (soundEnabled) {
            soundEnabled = false;
            Howler.mute(true);
            updateSoundLabel();
        } else {
            await enableSound();
        }
    });

    client = new NetChimesV2.NetChimesClient({
        onStatus:showStatus,
        onManifest:manifest => {
            sensorCount = manifest.sensors.length;
            updateLocations(manifest.sensors);
            showStatus(connectionStatus);
        },
        onWind:event => strike(event.data[1],event.data[0]),
        // Heartbeat and serendipity are intentionally silent, preserving the
        // artwork's six-sample mapping to physical wind switches only.
        onHeartbeat:() => {},
        onSerendipity:() => {}
    });
    client.start();
}

async function enableSound() {
    if (soundEnabled) return;
    try {
        // Only create/resume audio in response to a real visitor gesture.
        // Do not queue wind events received before audio was enabled.
        if (Howler.ctx && Howler.ctx.state !== 'running') await Howler.ctx.resume();
        Howler.mute(false);
        soundEnabled = true;
        updateSoundLabel();
    } catch {
        document.getElementById('sound-toggle').textContent = 'Enable sound';
    }
}
function updateSoundLabel() {
    const button = document.getElementById('sound-toggle');
    button.textContent = soundEnabled ? 'Mute sound' : 'Enable sound';
    button.setAttribute('aria-pressed',String(soundEnabled));
}
function updateLocations(sensors) {
    locations = new Map();
    for (const sensor of sensors) {
        if (!sensor || typeof sensor.id !== 'string') continue;
        const {latitude,longitude}=sensor;
        if (Number.isFinite(latitude) && Math.abs(latitude)<=90 &&
            Number.isFinite(longitude) && Math.abs(longitude)<=180) {
            locations.set(sensor.id,[latitude,longitude]);
        }
    }
    if (!initialViewSet && locations.size) {
        initialViewSet = true;
        const points = [...locations.values()];
        if (points.length === 1) map.setView(points[0],4,{animate:false});
        else map.fitBounds(points,{padding:[35,35],maxZoom:4,animate:false});
    }
}
function strike(switchNo,sensorId=null) {
    if (!ready || !Number.isInteger(switchNo) || switchNo < 1 || switchNo > 6) return;
    // True live sound is independent of whether the public position is set.
    // No invented geographic position for an unlocated sensor.
    if (sensorId===null || locations.has(sensorId)) {
        if (icons.length >= MAX_ICONS) icons.shift();
        icons.push({size:1,rgb:palette[switchNo-1],sensorId});
    }
    if (soundEnabled) tracks[switchNo-1].play();
}
function pulsePoint(icon) {
    // Local click preview is not a physical sensor.
    if (icon.sensorId===null) return {x:width/2,y:height/2};
    const location=locations.get(icon.sensorId);
    if (!location) return null;
    const [latitude,longitude]=location;
    // Leaflet repeats the world horizontally. Draw on the copy nearest
    // the current view, including after a visitor pans across the dateline.
    const lng=longitude+360*Math.round((map.getCenter().lng-longitude)/360);
    return map.latLngToContainerPoint([latitude,lng]);
}
function draw() {
    if (!ready) return;
    clear();
    for (let i=icons.length-1; i>=0; i--) {
        const icon=icons[i], [r,g,b]=icon.rgb;
        const point=pulsePoint(icon);
        if (point) {
            const opacity=Math.max(0,200-icon.size);
            fill(r,g,b,opacity*0.05);
            stroke(r,g,b,Math.min(100,opacity));
            strokeWeight(2);
            circle(point.x,point.y,icon.size);
        }
        icon.size++;
        if (icon.size>200) icons.splice(i,1);
    }
}
function resizeVisual() {
    if (!ready) return;
    const frame=document.getElementById('map-frame');
    if (width!==frame.clientWidth || height!==frame.clientHeight)
        resizeCanvas(frame.clientWidth,frame.clientHeight);
    map.invalidateSize({pan:false});
}
window.addEventListener('pagehide', () => client?.stop());
window.addEventListener('pageshow', () => client?.start());
