// Existing netChimes map, six chime samples and expanding-circle visual.
// Public v2 events use switch numbers 1–6, unlike the original 0–5 samples.
const sampleURLs = Array.from({length:6}, (_, i) => `./assets/audio/chime${i}.mp3`);
// Use the browser's native MP3 media output instead of Web Audio.
const VOICES_PER_SAMPLE = 4;
const unlockURL = './assets/audio/enable-sound.wav';
let audioBank = null, soundStarting = false, soundGeneration = 0;
const palette = [[100,0,0],[0,100,0],[0,50,100],
    [100,50,0],[0,100,50],[50,100,0]];
// Visual budget only: all accepted wind messages still reach playSample().
const MAX_ICONS = 48;
const MAX_ICONS_PER_SITE = 8;
const RING_LIFETIME_MS = 3300; // Same expansion speed as the original at 60 fps.
const MAX_RING_DIAMETER = 200;
const READING_REFRESH_MS = 200;
let icons = [];
let locations = new Map();
let siteLocations = [];
let projectedSites = new Map(), visibleSites = [], projectionDirty = true;
let canvasPainted = false;
let siteMarkers = [];
let activeSite = null, hoveredSite = null, focusedSite = null, pinnedSite = null;
const latestReadings = new Map();
let map, canvas, client, resizeObserver;
let ready = false, soundEnabled = false;
let sensorCount = null, connectionStatus = 'connecting';

function showStatus(status) {
    const changed=connectionStatus!==status;
    connectionStatus = status;
    const el = document.getElementById('connection-state');
    const labels = {connecting:'Connecting…',retrying:'Disconnected · retrying',
        disconnected:'Disconnected',live:'Live'};
    const count = status === 'live' && sensorCount !== null
        ? ` · ${sensorCount} sensor${sensorCount === 1 ? '' : 's'}` : '';
    el.textContent = (labels[status] || 'Disconnected') + count;
    el.dataset.status = status;
    if (activeSite && changed) {
        if (status === 'live') requestSiteReadings(activeSite);
        else renderSite(activeSite);
    }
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
    map.on('move', () => {
        projectionDirty=true;
        const centerLng=map.getCenter().lng;
        // Leaflet already repositions markers on normal pan/zoom. Only update
        // their coordinates when the visible world copy actually changes.
        for (const site of siteMarkers) {
            const position=wrappedLocation(site.location,centerLng);
            if (position[1]!==site.markerLongitude) {
                site.markerLongitude=position[1];
                site.marker.setLatLng(position);
            }
        }
    });
    map.on('zoom',()=>{projectionDirty=true;});
    map.on('resize',()=>{projectionDirty=true;});
    map.on('click',clearSiteSelection);

    // A single CSS-resolution canvas and 30 Hz are enough for these soft
    // circles; avoid quadruple pixel work on 2x Retina displays.
    pixelDensity(1);
    frameRate(30);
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
        onWind:event => {
            rememberReading(event);
            strike(event.data[1],event.data[0]);
        },
        // Heartbeat and serendipity are intentionally silent, preserving the
        // artwork's six-sample mapping to physical wind switches only.
        onHeartbeat:rememberReading,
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
            // Sensors sharing the same configured site need just one marker.
            const key=latitude+','+longitude;
            if (!sites.has(key)) sites.set(key,{location,sensors:[]});
            const site=sites.get(key);
            site.sensors.push(sensor);
            locations.set(sensor.id,site.location);
        }
    }
    siteLocations = [...sites.values()].map(site=>site.location);
    projectionDirty=true;
    // Reconcile existing rings with edited/deleted coordinates and retain
    // the newest eight if previously separate sites have been merged.
    const counts=new Map();
    icons=icons.slice().reverse().filter(icon=>{
        const location=locations.get(icon.sensorId);
        if (!location) return false;
        const count=counts.get(location)||0;
        if (count>=MAX_ICONS_PER_SITE) return false;
        counts.set(location,count+1);return true;
    }).reverse();
    clearSiteSelection();
    for (const site of siteMarkers) site.marker.remove();
    siteMarkers=[...sites.values()].map(makeSiteMarker);
    // Manifest updates change coordinates only; never reset the map view.
}
function strike(switchNo,sensorId) {
    if (!ready || !Number.isInteger(switchNo) || switchNo < 1 || switchNo > 6) return;
    // True live sound is independent of whether the public position is set.
    // No invented geographic position for an unlocated sensor.
    const location=locations.get(sensorId);
    if (location) {
        const now=performance.now();
        // Remove expired rings even if rendering was throttled. When a site
        // is saturated, replace its oldest ring with the newest strike.
        while (icons.length && now-icons[0].startedAt>=RING_LIFETIME_MS) icons.shift();
        let count=0, oldest=-1;
        for (let i=0;i<icons.length;i++) {
            if (locations.get(icons[i].sensorId)===location) {
                if (oldest<0) oldest=i;
                count++;
            }
        }
        if (count>=MAX_ICONS_PER_SITE) icons.splice(oldest,1);
        if (icons.length>=MAX_ICONS) icons.shift();
        icons.push({startedAt:now,rgb:palette[switchNo-1],sensorId});
    }
    playSample(switchNo-1);
}
// Sensor readings never enter strike(), even when returned by the server.
function rememberReading(event) {
    if (!Array.isArray(event?.data) || event.data.length!==6 ||
        !Number.isFinite(Date.parse(event.received_at))) return;
    const id=event.data[0], previous=latestReadings.get(id);
    if (previous && Date.parse(previous.received_at)>Date.parse(event.received_at)) return;
    // A live event wins ties against a persisted snapshot.
    latestReadings.delete(id);
    latestReadings.set(id,event);
    if (latestReadings.size>4096) latestReadings.delete(latestReadings.keys().next().value);
    if (activeSite?.sensors.some(sensor=>sensor.id===id)) activeSite.readingDirty=true;
}
function siteElement(tag,text,className) {
    const el=document.createElement(tag);
    if (text!==undefined) el.textContent=text;
    if (className) el.className=className;
    return el;
}
function renderSite(site) {
    site.readingDirty=false;
    site.lastRender=performance.now();
    const strip=document.getElementById('sensor-readings');
    const scroll=strip.scrollLeft;
    const sections=[];
    for (const sensor of site.sensors.slice(0,16)) {
        const section=siteElement('span',undefined,'reading-site');
        section.append(siteElement('strong',sensor.name || sensor.id));
        const e=latestReadings.get(sensor.id);
        if (e) {
            const [,chime,temp,humidity,lux,voltage]=e.data;
            const fields=[
                temp.toFixed(1)+' °C',
                'RH '+humidity.toFixed(1)+'%',
                lux.toFixed(1)+' lx',
                voltage.toFixed(2)+' V',
                e.kind==='wind'?'Chime '+chime:'Heartbeat',
                'Received '+new Date(e.received_at).toLocaleString()
            ];
            for (const value of fields)
                section.append(siteElement('span',' · '+value,'reading-field'));
        } else {
            section.append(siteElement('span',' · '+(site.loading?'Loading last reading…':
                site.unavailable?'Last reading unavailable':site.checked?'No readings recorded':'No reading available yet'),'reading-field'));
        }
        sections.push(section);
    }
    const note=text=>sections.push(siteElement('span',text,'reading-note'));
    if (site.sensors.length>16) note('Showing 16 of '+site.sensors.length+' sensors');
    if (connectionStatus!=='live') note('Disconnected — readings may be stale');
    else if (site.loading) note('Checking saved readings…');
    else if (site.unavailable) note('Saved readings unavailable');
    strip.replaceChildren(...sections);
    strip.scrollLeft=scroll;
}
function updateSiteSelection() {
    const site=hoveredSite || focusedSite || pinnedSite;
    if (site===activeSite) return;
    activeSite=site;
    const strip=document.getElementById('sensor-readings');
    strip.scrollLeft=0;
    if (site) requestSiteReadings(site);
    else strip.replaceChildren();
}
function clearSiteSelection() {
    hoveredSite=focusedSite=pinnedSite=null;
    updateSiteSelection();
}
function requestSiteReadings(site) {
    if (!client || connectionStatus!=='live') { renderSite(site); return; }
    const generation=site.generation=(site.generation || 0)+1;
    site.loading=true;site.unavailable=false;
    renderSite(site);
    client.requestLatest(site.sensors.slice(0,16).map(sensor=>sensor.id),readings=>{
        if (activeSite!==site || site.generation!==generation) return;
        site.loading=false;site.unavailable=readings===null;site.checked=readings!==null;
        for (const row of readings || []) {
            const e=row.observation, previous=latestReadings.get(row.sensor_id);
            if (e && (!previous || Date.parse(e.received_at)>Date.parse(previous.received_at)))
                rememberReading(e);
        }
        renderSite(site);
    });
}
function makeSiteMarker(site) {
    // Transparent Leaflet target above the canvas's steady pulsing dot.
    const position=wrappedLocation(site.location);
    site.markerLongitude=position[1];
    const marker=L.marker(position,{
        icon:L.divIcon({className:'sensor-hit-target',iconSize:[24,24],iconAnchor:[12,12]}),
        keyboard:true,bubblingMouseEvents:false
    }).addTo(map);
    site.marker=marker;
    // No native title or Leaflet tooltip obscures the map.
    const target=marker.getElement();
    target.setAttribute('aria-label',site.sensors.map(sensor=>sensor.name || sensor.id).join(', '));
    marker.on('mouseover',()=>{
        hoveredSite=site;updateSiteSelection();
    });
    marker.on('mouseout',()=>{
        if (hoveredSite===site) hoveredSite=null;
        updateSiteSelection();
    });
    target.addEventListener('focus',()=>{
        focusedSite=site;updateSiteSelection();
    });
    target.addEventListener('blur',()=>{
        if (focusedSite===site) focusedSite=null;
        updateSiteSelection();
    });
    // Tap/click pins the reading; a map-background click dismisses it.
    marker.on('click',()=>{
        pinnedSite=site;hoveredSite=focusedSite=null;
        updateSiteSelection();
    });
    target.addEventListener('keydown',event=>{
        if (event.key==='Escape') clearSiteSelection();
        if (event.key===' ') {
            event.preventDefault();
            pinnedSite=site;hoveredSite=focusedSite=null;
            updateSiteSelection();
        }
    });
    return site;
}
function wrappedLocation(location,centerLng=map.getCenter().lng) {
    const [latitude,longitude]=location;
    // Leaflet repeats the world horizontally. Draw on the copy nearest
    // the current view, including after a visitor pans across the dateline.
    const lng=longitude+360*Math.round((centerLng-longitude)/360);
    return [latitude,lng];
}
function inViewport(point,margin) {
    return point && point.x>=-margin && point.x<=width+margin &&
        point.y>=-margin && point.y<=height+margin;
}
function refreshProjections() {
    if (!projectionDirty) return;
    projectionDirty=false;
    projectedSites=new Map();
    visibleSites=[];
    const centerLng=map.getCenter().lng;
    // At most one Leaflet projection per unique site, regardless of how many
    // rings are active. A stationary map reuses these points across frames.
    for (const location of siteLocations) {
        const point=map.latLngToContainerPoint(wrappedLocation(location,centerLng));
        if (inViewport(point,MAX_RING_DIAMETER/2+2)) projectedSites.set(location,point);
        if (inViewport(point,16)) visibleSites.push(point);
    }
}
function drawSiteMarkers(now) {
    const phase = (now % 2000) / 2000;
    const ringSize = 8 + 20*phase;
    const ringAlpha = 70*(1-phase);
    // Batch the style changes rather than repeat them for every visible site.
    fill(0,0,0,0);
    stroke(15,24,28,ringAlpha);
    strokeWeight(1.5);
    for (const point of visibleSites) circle(point.x,point.y,ringSize);
    fill(15,24,28,90);
    stroke(100,100,100,90);
    strokeWeight(1);
    for (const point of visibleSites) circle(point.x,point.y,8);
}
function draw() {
    if (!ready) return;
    const now=performance.now();
    // A real-time expiry means slow frames or a background tab cannot cause
    // a backlog of rings that keeps rendering long after a wind event.
    while (icons.length && now-icons[0].startedAt>=RING_LIFETIME_MS) icons.shift();
    if (activeSite?.readingDirty && now-activeSite.lastRender>=READING_REFRESH_MS)
        renderSite(activeSite);
    refreshProjections();
    if (canvasPainted) clear();
    canvasPainted=visibleSites.length>0;
    if (canvasPainted) drawSiteMarkers(now);
    for (let i=icons.length-1; i>=0; i--) {
        const icon=icons[i], [r,g,b]=icon.rgb;
        const point=projectedSites.get(locations.get(icon.sensorId));
        const size=1+(MAX_RING_DIAMETER-1)*(now-icon.startedAt)/RING_LIFETIME_MS;
        if (!inViewport(point,size/2+2)) continue;
        canvasPainted=true;
        const opacity=MAX_RING_DIAMETER-size;
        fill(r,g,b,opacity*0.05);
        stroke(r,g,b,Math.min(100,opacity));
        strokeWeight(2);
        circle(point.x,point.y,size);
    }
}
function resizeVisual() {
    if (!ready) return;
    const frame=document.getElementById('map-frame');
    projectionDirty=true;canvasPainted=false;
    clear();
    if (width!==frame.clientWidth || height!==frame.clientHeight)
        resizeCanvas(frame.clientWidth,frame.clientHeight);
    map.invalidateSize({pan:false});
}
window.addEventListener('pagehide', () => client?.stop());
window.addEventListener('pageshow', () => client?.start());
