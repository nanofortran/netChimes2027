// Existing netChimes map, six chime samples and expanding-circle visual.
// Public v2 events use switch numbers 1–6, unlike the original 0–5 samples.
const sampleURLs = Array.from({length:6}, (_, i) => `./assets/audio/chime${i}.mp3`);
let audioContext, audioGain, buffers, soundStarting = false;
const activeSources = new Set();
const palette = [[100,0,0],[0,100,0],[0,50,100],
    [100,50,0],[0,100,50],[50,100,0]];
const MAX_ICONS = 128;
let icons = [];
let locations = new Map();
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
    // Every page load starts with the entire world visible, independent
    // of where sensors are installed. Fractional zoom fits the viewport.
    map = L.map('map',{zoomAnimation:false,zoomSnap:0.25})
        .fitWorld({animate:false,padding:[12,12]});
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
        maxZoom:19, attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }).addTo(map);

    canvas = createCanvas(frame.clientWidth,frame.clientHeight);
    canvas.parent('visual-overlay');
    colorMode(RGB,100);
    ready = true;
    resizeObserver = new ResizeObserver(resizeVisual);
    resizeObserver.observe(frame);
    document.getElementById('sound-toggle').addEventListener('click',async () => {
        if (soundEnabled) {
            soundEnabled = false;
            audioGain.gain.value = 0;
            for (const source of activeSources) {
                try { source.stop(); } catch {}
            }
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
    if (soundEnabled || soundStarting) return;
    const button = document.getElementById('sound-toggle');
    soundStarting = true;
    button.disabled = true;
    button.textContent = 'Loading sound…';
    try {
        // Construct and resume the context directly inside the visitor's
        // gesture, before doing any asynchronous network/decode work.
        if (!audioContext) {
            const Audio = window.AudioContext || window.webkitAudioContext;
            if (!Audio) throw Error('Web Audio is unavailable');
            audioContext = new Audio();
            audioGain = audioContext.createGain();
            audioGain.gain.value = 0;
            audioGain.connect(audioContext.destination);
            audioContext.addEventListener('statechange', () => {
                if (soundEnabled && audioContext.state !== 'running') {
                    soundEnabled = false;
                    audioGain.gain.value = 0;
                    updateSoundLabel('Resume sound');
                }
            });
        }
        if (audioContext.state !== 'running') await audioContext.resume();
        if (audioContext.state !== 'running') throw Error('Audio context did not resume');
        if (!buffers) buffers = await Promise.all(sampleURLs.map(async url => {
            const response = await fetch(url);
            if (!response.ok) throw Error(`Audio sample failed to load: ${url} (${response.status})`);
            return audioContext.decodeAudioData(await response.arrayBuffer());
        }));
        if (audioContext.state !== 'running') throw Error('Audio context stopped while loading');
        audioGain.gain.value = 1;
        soundEnabled = true;
        updateSoundLabel();
    } catch (error) {
        soundEnabled = false;
        if (audioGain) audioGain.gain.value = 0;
        console.warn('netChimes sound:', error);
        updateSoundLabel('Retry sound');
    } finally {
        soundStarting = false;
        button.disabled = false;
    }
}
function updateSoundLabel(offLabel='Enable sound') {
    const button = document.getElementById('sound-toggle');
    button.textContent = soundEnabled ? 'Mute sound' : offLabel;
    button.setAttribute('aria-pressed',String(soundEnabled));
}
function playSample(index) {
    if (!soundEnabled || !buffers || audioContext.state !== 'running') return;
    // Bound simultaneous voices; overlapping live observations remain polyphonic.
    if (activeSources.size >= 64) {
        const oldest = activeSources.values().next().value;
        activeSources.delete(oldest);
        try { oldest.stop(); } catch {}
    }
    let source;
    try {
        source = audioContext.createBufferSource();
        source.buffer = buffers[index];
        source.connect(audioGain);
        source.onended = () => {activeSources.delete(source);source.disconnect();};
        activeSources.add(source);
        source.start();
    } catch (error) {
        if (source) {activeSources.delete(source);source.disconnect();}
        console.warn('netChimes playback:', error);
        soundEnabled = false;
        audioGain.gain.value = 0;
        updateSoundLabel('Retry sound');
    }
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
    // Manifest updates change coordinates only; never reset the map view.
}
function strike(switchNo,sensorId) {
    if (!ready || !Number.isInteger(switchNo) || switchNo < 1 || switchNo > 6) return;
    // True live sound is independent of whether the public position is set.
    // No invented geographic position for an unlocated sensor.
    if (locations.has(sensorId)) {
        if (icons.length >= MAX_ICONS) icons.shift();
        icons.push({size:1,rgb:palette[switchNo-1],sensorId});
    }
    playSample(switchNo-1);
}
function pulsePoint(icon) {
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
