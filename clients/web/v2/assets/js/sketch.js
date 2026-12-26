// Existing netChimes map, six chime samples and expanding-circle visual.
// Public v2 events use switch numbers 1–6, unlike the original 0–5 samples.
const sampleURLs = Array.from({length:6}, (_, i) => `./assets/audio/chime${i}.mp3`);
// Use the browser's native MP3 media output instead of Web Audio.
const VOICES_PER_SAMPLE = 4;
const unlockURL = './assets/audio/enable-sound.wav';
let audioBank = null, soundStarting = false, soundGeneration = 0;
const palette = [[100,0,0],[0,100,0],[0,50,100],
    [100,50,0],[0,100,50],[50,100,0]];
const MAX_ICONS = 128;
let icons = [];
let locations = new Map();
let siteLocations = [];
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
            soundGeneration++;
            stopAudio();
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

function stopAudio() {
    for (const voice of (audioBank || []).flat()) {
        voice.muted = true;
        voice.pause();
        try { voice.currentTime = 0; } catch {}
    }
}
function makeAudioBank() {
    return sampleURLs.map(() => Array.from({length:VOICES_PER_SAMPLE}, () => {
        const voice = new Audio();
        voice.preload = 'auto';
        return voice;
    }));
}
async function enableSound() {
    if (soundEnabled || soundStarting) return;
    const button = document.getElementById('sound-toggle');
    soundStarting = true;
    button.disabled = true;
    button.textContent = 'Loading sound…';
    try {
        if (!audioBank) audioBank = makeAudioBank();
        // Safari's permission is per media element. A muted play may
        // succeed without granting permission for subsequent audible play.
        // Use actual silent PCM, unmuted, directly inside the user's
        // explicit Enable sound click. No synthetic chime is generated.
        // Keep those same elements when changing to the real sample URL.
        const outcomes = await Promise.allSettled(audioBank.flatMap((voices,index) =>
            voices.map(async voice => {
                voice.pause();
                voice.src = unlockURL;
                voice.muted = false;
                voice.volume = 1;
                // Every play call executes before the first awaited result.
                await voice.play();
                voice.pause();
                voice.currentTime = 0;
                voice.src = sampleURLs[index];
            })
        ));
        const failure = outcomes.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
        soundGeneration++;
        soundEnabled = true;
        updateSoundLabel();
    } catch (error) {
        soundEnabled = false;
        stopAudio();
        // Recreate media elements on retry in case a load failed.
        audioBank = null;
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
    if (!soundEnabled || !audioBank || !audioBank[index]) return;
    const voices = audioBank[index];
    // Preserve overlapping chimes within a bounded four-voice pool.
    // If saturated, replace the oldest voice of that sample.
    const free = voices.findIndex(voice => voice.paused || voice.ended);
    const voice = voices.splice(free < 0 ? 0 : free,1)[0];
    voices.push(voice);
    const generation = soundGeneration;
    const failed = error => {
        if (generation !== soundGeneration || error?.name === 'AbortError') return;
        console.warn('netChimes playback:', error);
        soundGeneration++;
        soundEnabled = false;
        stopAudio();
        updateSoundLabel('Retry sound');
    };
    try {
        voice.pause();
        voice.currentTime = 0;
        voice.muted = false;
        Promise.resolve(voice.play()).catch(failed);
    } catch (error) { failed(error); }
}
function updateLocations(sensors) {
    locations = new Map();
    const sites = new Map();
    for (const sensor of sensors) {
        if (!sensor || typeof sensor.id !== 'string') continue;
        const {latitude,longitude}=sensor;
        if (Number.isFinite(latitude) && Math.abs(latitude)<=90 &&
            Number.isFinite(longitude) && Math.abs(longitude)<=180) {
            const location = [latitude,longitude];
            locations.set(sensor.id,location);
            // Sensors sharing the same configured site need just one marker.
            sites.set(latitude+','+longitude,location);
        }
    }
    siteLocations = [...sites.values()];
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
function projectLocation(location) {
    const [latitude,longitude]=location;
    // Leaflet repeats the world horizontally. Draw on the copy nearest
    // the current view, including after a visitor pans across the dateline.
    const lng=longitude+360*Math.round((map.getCenter().lng-longitude)/360);
    return map.latLngToContainerPoint([latitude,lng]);
}
function pulsePoint(icon) {
    const location=locations.get(icon.sensorId);
    return location ? projectLocation(location) : null;
}
function drawSiteMarkers() {
    // Idle site markers are visual only, independent of wind or heartbeat.
    // The period is time-based, so slower devices do not pulse more slowly.
    const phase = (performance.now() % 2000) / 2000;
    const ringSize = 8 + 20*phase;
    const ringAlpha = 70*(1-phase);
    for (const location of siteLocations) {
        const point = projectLocation(location);
        fill(0,0,0,0);
        stroke(15,24,28,ringAlpha);
        strokeWeight(1.5);
        circle(point.x,point.y,ringSize);
        // A stable core remains visible even when the ring has faded.
        fill(15,24,28,90);
        stroke(100,100,100,90);
        strokeWeight(1);
        circle(point.x,point.y,8);
    }
}
function draw() {
    if (!ready) return;
    clear();
    drawSiteMarkers();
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
