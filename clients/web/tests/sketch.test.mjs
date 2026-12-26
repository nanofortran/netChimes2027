import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const js=fs.readFileSync(new URL('../v2/assets/js/sketch.js',import.meta.url),'utf8');
const buf={id:'nrf52840:0123456789abcdef',latitude:42.8864,longitude:-78.8784};
const other={id:'nrf52840:0123456789abcdf0',latitude:46.37,longitude:14.11};

function mock({failedSample=null,blocked=false,blockedAudible=false}={}){
    const sounds=[],circles=[],listeners={},views=[],bounds=[],worldFits=[],projections=[],loads=[],warnings=[],unlocks=[];
    let gesture=false,clock=0;
    const settings={};
    const elements={
        'map-frame':{clientWidth:1020,clientHeight:625},
        'connection-state':{textContent:'',dataset:{}},
        'sensor-readings':{children:[],scrollLeft:0,replaceChildren(...nodes){this.children=nodes;}},
        'sound-toggle':{textContent:'',addEventListener:(e,fn)=>listeners[e]=(...args)=>{gesture=true;try{return fn(...args);}finally{gesture=false;}},setAttribute(k,v){this[k]=v;}}
    };
    const markers=[],latestRequests=[];
    const node=(tag)=>({tag,children:[],textContent:'',append(...nodes){this.children.push(...nodes);}});
    let client,ctx,center={lat:15,lng:0},offset=0;
    const noop=()=>{};
    const map={
        setView(point,zoom){views.push([point,zoom]);center={lat:point[0],lng:point[1]};return this;},
        fitWorld(options){worldFits.push(options);center={lat:0,lng:0};return this;},
        fitBounds(points){bounds.push(points);return this;},
        getCenter(){return center;},
        on(kind,fn){listeners['map-'+kind]=fn;},invalidateSize(){},
        latLngToContainerPoint(point){
            projections.push([...point]);
            return {x:510+point[1]+offset,y:312+point[0]+offset};
        }
    };
    ctx=vm.createContext({
        Audio:class {
            constructor(){this.paused=true;this.ended=false;this.muted=false;this.unlocked=false;}
            set src(url){this.url=url;if(url.endsWith('.mp3'))loads.push(url);}
            get src(){return this.url;}
            pause(){this.paused=true;}
            async play(){
                if(this.src===failedSample||blocked)throw Error('Playback blocked');
                if(this.src.endsWith('enable-sound.wav')){
                    // Model Safari's per-element permission: muted or
                    // asynchronous priming does not unlock audible play.
                    if(!gesture||this.muted||this.volume!==1)throw Error('Not unlocked in the click');
                    this.unlocked=true;unlocks.push(this);
                }else{
                    if(!this.unlocked||blockedAudible)throw Error('Audible playback blocked');
                    if(!this.muted)sounds.push(this.src);
                }
                this.paused=false;
            }
        },
        console:{warn(...args){warnings.push(args);}},
        performance:{now:()=>clock},
        L:{map:()=>map,tileLayer:()=>({addTo:noop}),divIcon:opts=>opts,
            marker:(point,options)=>{
                const target={events:{},attributes:{},setAttribute(k,v){this.attributes[k]=v;},
                    addEventListener(k,fn){this.events[k]=fn;}};
                const marker={point,options,events:{},target,
                    addTo(){markers.push(this);return this;},remove(){this.removed=true;},
                    setLatLng(point){this.point=point;this.repositions=(this.repositions||0)+1;},
                    getElement(){return target;},
                    on(name,fn){this.events[name]=fn;return this;},
                    hover(){this.events.mouseover();},leave(){this.events.mouseout();},tap(){this.events.click();}};
                return marker;
            }},
        document:{getElementById:id=>elements[id],createElement:node},
        ResizeObserver:class {observe(){}},
        window:{addEventListener:noop},
        NetChimesV2:{NetChimesClient:class{constructor(opts){client=opts;this.requestLatest=client.requestLatest=(ids,callback)=>latestRequests.push({ids,callback});}start(){}}},
        RGB:'rgb',width:0,height:0,
        createCanvas(w,h){ctx.width=w;ctx.height=h;return {parent(){}};},
        resizeCanvas(w,h){ctx.width=w;ctx.height=h;},
        pixelDensity:n=>settings.density=n,frameRate:n=>settings.fps=n,
        colorMode:noop,clear:noop,fill:noop,stroke:noop,strokeWeight:noop,
        circle(...args){circles.push(args);}
    });
    vm.runInContext(js,ctx);vm.runInContext('setup()',ctx);
    return {sounds,circles,listeners,views,bounds,worldFits,projections,elements,client,ctx,loads,warnings,unlocks,markers,latestRequests,settings,
        draw(){circles.length=0;vm.runInContext('draw()',ctx);},
        pan(lng,pixelOffset){center.lng=lng;offset=pixelOffset;listeners['map-move']?.();},
        advance(ms){clock+=ms;}
    };
}
test('wind switches select all original samples and geolocate pulses; heartbeat is silent',async()=>{
    const m=mock();
    m.client.onStatus('live');m.client.onManifest({sensors:[buf]});
    assert.equal(m.elements['connection-state'].textContent,'Live · 1 sensor');
    assert.equal(m.worldFits.length,1);
    assert.equal(m.worldFits[0].animate,false);
    assert.equal(m.views.length,0);
    m.client.onWind({data:[buf.id,1]});
    assert.equal(m.sounds.length,0);
    await m.listeners.click();
    assert.equal(m.loads.length,24);
    assert.equal(new Set(m.unlocks).size,24);
    assert.equal(m.sounds.length,0); // silent priming
    assert.equal(m.elements['sound-toggle'].textContent,'Mute sound');
    for(let n=1;n<=6;n++)m.client.onWind({data:[buf.id,n]});
    assert.deepEqual(m.sounds,Array.from({length:6},(_,i)=>`./assets/audio/chime${i}.mp3`));
    m.client.onHeartbeat({data:[buf.id,null]});m.client.onSerendipity({});
    assert.equal(m.sounds.length,6);
    m.draw();
    assert.equal(m.circles.length,9); // seven wind rings + site ring and core
    assert(m.circles.every(([x,y])=>x===510+buf.longitude&&y===312+buf.latitude));
    // Map panning and wrapping keep the pulse anchored to its location.
    m.pan(281,10);m.draw();
    assert(m.circles.every(([x,y])=>x===510+buf.longitude+360+10&&y===312+buf.latitude+10));
    // Remote update takes effect without resetting the visitor's map view.
    m.client.onManifest({sensors:[{...buf,latitude:43,longitude:-79},other]});
    m.draw();assert(m.projections.some(p=>p[0]===43&&p[1]===281));
    assert.equal(m.worldFits.length,1);
    assert.equal(m.views.length,0);assert.equal(m.bounds.length,0);
    m.client.onWind({data:[other.id,2]});m.draw();
    assert(m.projections.some(p=>p[0]===other.latitude));
    // Removing a location hides existing pulses for that sensor.
    m.client.onManifest({sensors:[{id:buf.id},other]});m.draw();
    assert.equal(m.circles.length,3); // wind ring + site ring and core
    await m.listeners.click();
    m.client.onWind({data:[other.id,3]});assert.equal(m.sounds.length,7);
});
test('unlocated sensors remain audible but no map click creates a local event',async()=>{
    const m=mock();
    m.client.onManifest({sensors:[{id:buf.id},{...other,latitude:99}]});
    assert.equal(m.worldFits.length,1);assert.equal(m.views.length,0);
    await m.listeners.click();
    m.client.onWind({data:[buf.id,2]});m.draw();
    assert.equal(m.sounds.length,1);assert.equal(m.circles.length,0);
    m.listeners['map-click']();
    m.draw();assert.equal(m.circles.length,0);
    assert.equal(m.sounds.length,1);
    m.elements['map-frame'].clientWidth=375;m.elements['map-frame'].clientHeight=500;
    vm.runInContext('resizeVisual()',m.ctx);m.draw();
    assert.equal(m.circles.length,0);
    m.client.onManifest({sensors:[buf,other]});
    assert.equal(m.worldFits.length,1);assert.equal(m.bounds.length,0);
});

test('failed audio loading or blocked media playback never claims playback is enabled',async()=>{
    for(const options of [{failedSample:'./assets/audio/enable-sound.wav'},{blocked:true}]){
        const m=mock(options);
        await m.listeners.click();
        assert.equal(m.elements['sound-toggle'].textContent,'Retry sound');
        assert.equal(m.elements['sound-toggle']['aria-pressed'],'false');
        assert.equal(m.warnings.length,1);
        m.client.onManifest({sensors:[buf]});
        m.client.onWind({data:[buf.id,1]});
        m.draw();
        assert.equal(m.sounds.length,0);assert.equal(m.circles.length,3); // wind ring + site ring and core
    }
});

test('audible playback denial is reported without stopping the live visual',async()=>{
    const m=mock({blockedAudible:true});
    m.client.onManifest({sensors:[buf]});
    await m.listeners.click();
    m.client.onWind({data:[buf.id,1]});
    await new Promise(resolve=>setImmediate(resolve));
    m.draw();
    assert.equal(m.warnings.length,1);
    assert.equal(m.elements['sound-toggle'].textContent,'Retry sound');
    assert.equal(m.circles.length,3); // wind ring + site ring and core
});

test('silent permission sample has an audible-capable PCM track containing only zeroes',()=>{
    const wave=fs.readFileSync(new URL('../v2/assets/audio/enable-sound.wav',import.meta.url));
    assert.equal(wave.subarray(0,4).toString(),'RIFF');
    assert.equal(wave.subarray(8,12).toString(),'WAVE');
    assert.equal(wave.readUInt16LE(20),1);
    assert.equal(wave.readUInt16LE(34),16);
    assert.equal(wave.subarray(36,40).toString(),'data');
    assert.equal(wave.readUInt32LE(40),6400);
    assert(wave.subarray(44).every(byte=>byte===0));
});

test('registered sites pulse even without wind, share exact coordinates, and follow map/manifest changes',()=>{
    const m=mock();
    const duplicate={...buf,id:'nrf52840:0123456789abcdf1'};
    m.client.onManifest({sensors:[buf,duplicate,other,{id:'nrf52840:0123456789abcdf2'}]});
    m.draw();
    assert.equal(m.circles.length,4);
    assert.deepEqual(m.circles[0],[510+buf.longitude,312+buf.latitude,8]);
    assert.deepEqual(m.circles[2],[510+buf.longitude,312+buf.latitude,8]);
    assert.deepEqual(m.circles[1],[510+other.longitude,312+other.latitude,8]);
    m.advance(1000);m.draw();
    assert.equal(m.circles[0][2],18);
    assert.equal(m.circles[2][2],8);
    m.pan(281,10);m.draw();
    assert.deepEqual(m.circles[0],[510+buf.longitude+360+10,312+buf.latitude+10,18]);
    m.client.onManifest({sensors:[{...buf,latitude:43,longitude:-79},{id:other.id}]});
    m.draw();
    assert.equal(m.circles.length,2);
    assert.deepEqual(m.circles[0],[801,365,18]);
    m.client.onManifest({sensors:[{id:buf.id}]});
    m.draw();assert.equal(m.circles.length,0);
    assert.equal(m.sounds.length,0);
});

test('site hover fetches saved data, shows live updates, never plays saved wind, and handles stale replies',async()=>{
    const m=mock();
    const duplicate={...buf,id:other.id,name:'Second sensor'};
    m.client.onStatus('live');
    m.client.onManifest({sensors:[{...buf,name:'Buffalo <test>'},duplicate]});
    assert.equal(m.markers.length,1);
    await m.listeners.click();
    const marker=m.markers[0];
    const content=()=>JSON.stringify(m.elements['sensor-readings'].children);
    marker.hover();
    assert.deepEqual(Array.from(m.latestRequests[0].ids),[buf.id,other.id]);
    assert.match(content(),/Loading last reading/);
    const wind={type:'event',kind:'wind',received_at:'2026-12-26T15:00:00Z',data:[buf.id,3,9.2,79,97.22,3.84]};
    const heart={type:'event',kind:'heartbeat',received_at:'2026-12-26T15:01:00Z',data:[buf.id,null,10.1,78,123,3.8]};
    m.client.onHeartbeat(heart);
    m.latestRequests[0].callback([{sensor_id:buf.id,observation:wind},{sensor_id:other.id,observation:null}]);
    assert.match(content(),/Buffalo <test>/);
    assert.match(content(),/10.1 °C/);
    assert.match(content(),/Heartbeat/);
    assert.match(content(),/No readings recorded/);
    assert.doesNotMatch(content(),/9.2 °C/);
    assert.equal(m.sounds.length,0);
    m.draw();assert.equal(m.circles.length,2);
    m.client.onWind({...wind,received_at:'2026-12-26T15:02:00Z'});
    m.advance(200);m.draw();
    assert.match(content(),/Chime 3/);
    assert.equal(m.sounds.length,1);
    m.client.onStatus('retrying');
    assert.match(content(),/Disconnected/);
    m.client.onStatus('live');
    assert.equal(m.latestRequests.length,2);
    m.latestRequests[1].callback(null);
    assert.match(content(),/Saved readings unavailable/);
    m.pan(281,10);
    assert.deepEqual(Array.from(marker.point),[buf.latitude,buf.longitude+360]);
    m.client.onManifest({sensors:[other]});
    assert.equal(marker.removed,true);
});

test('wind burst has a bounded visual cost, without suppressing audio or refreshing the projection per ring',async()=>{
    const m=mock();
    assert.deepEqual(m.settings,{density:1,fps:30});
    m.client.onManifest({sensors:[buf,{...buf,id:other.id}]});
    await m.listeners.click();
    for(let i=0;i<1000;i++)m.client.onWind({data:[i%2?buf.id:other.id,1+i%6]});
    assert.equal(m.sounds.length,1000);
    m.draw();
    assert.equal(m.circles.length,10); // one site, at most eight wind rings
    assert.equal(m.projections.length,1);
    m.advance(1650);m.draw();
    assert.equal(m.projections.length,1);
    assert(m.circles.slice(2).every(([, ,diameter])=>diameter===100.5));
    m.pan(0,10);m.draw();
    assert.equal(m.projections.length,2);
    assert.equal(m.markers[0].repositions,undefined); // normal pan is Leaflet's job
    m.advance(1650);m.draw();
    assert.equal(m.circles.length,2); // expire by wall time, not frame count
    m.pan(0,2000);m.draw();assert.equal(m.circles.length,0);
    m.client.onWind({data:[buf.id,2]});m.draw();
    assert.equal(m.circles.length,0);assert.equal(m.sounds.length,1001);
    m.pan(0,0);m.draw();assert.equal(m.circles.length,3);
});

test('global drawing budget limits many active sites',()=>{
    const m=mock();
    const sensors=Array.from({length:12},(_,i)=>({id:'sensor:'+i,latitude:20+i,longitude:10+i}));
    m.client.onManifest({sensors});
    for(const sensor of sensors)for(let i=0;i<20;i++)m.client.onWind({data:[sensor.id,1]});
    m.draw();
    assert.equal(m.circles.length,12*2+48);
    assert.equal(m.projections.length,12);
    m.advance(3500);m.draw();
    assert.equal(m.circles.length,12*2);
});

test('data strip coalesces incoming wind observations into at most five live refreshes per second',()=>{
    const m=mock();
    m.client.onStatus('live');m.client.onManifest({sensors:[buf]});
    const marker=m.markers[0];marker.hover();
    m.latestRequests[0].callback([{sensor_id:buf.id,observation:null}]);
    const before=m.elements['sensor-readings'].children;
    for(let i=0;i<100;i++)m.client.onWind({type:'event',kind:'wind',
        received_at:'2026-12-26T15:00:00Z',data:[buf.id,3,9.2+i,79,97.22,3.84]});
    m.advance(199);m.draw();assert.equal(m.elements['sensor-readings'].children,before);
    m.advance(1);m.draw();assert.notEqual(m.elements['sensor-readings'].children,before);
    assert.match(JSON.stringify(m.elements['sensor-readings'].children),/108.2 °C/);
});

test('readings strip stays below map, clears on mouseout, ignores stale hover replies, and supports tap/focus',()=>{
    const m=mock();
    m.client.onStatus('live');m.client.onManifest({sensors:[{...buf,name:'Buffalo'},other]});
    const [a,b]=m.markers;
    const content=()=>JSON.stringify(m.elements['sensor-readings'].children);
    const event={type:'event',kind:'heartbeat',received_at:'2026-12-26T15:00:00Z',
        data:[buf.id,null,9.2,79,97.22,3.84]};
    a.hover();
    assert.match(content(),/Buffalo/);
    assert.equal(a.target.attributes['aria-label'],'Buffalo');
    a.leave();
    assert.equal(content(),'[]');
    m.latestRequests[0].callback([{sensor_id:buf.id,observation:event}]);
    assert.equal(content(),'[]');
    b.hover();assert.match(content(),new RegExp(other.id));
    b.leave();assert.equal(content(),'[]');
    a.tap();
    m.latestRequests.at(-1).callback([{sensor_id:buf.id,observation:event}]);
    assert.match(content(),/9.2 °C/);
    assert.match(content(),/RH 79.0%/);
    assert.match(content(),/97.2 lx/);
    assert.match(content(),/3.84 V/);
    a.leave();assert.match(content(),/Buffalo/);
    b.hover();assert.match(content(),new RegExp(other.id));
    b.leave();assert.match(content(),/Buffalo/);
    m.listeners['map-click']();assert.equal(content(),'[]');
    b.target.events.focus();assert.match(content(),new RegExp(other.id));
    b.target.events.blur();assert.equal(content(),'[]');
    a.target.events.keydown({key:' ',preventDefault(){}});
    assert.match(content(),/Buffalo/);
    a.target.events.keydown({key:'Escape'});assert.equal(content(),'[]');
    assert.equal(m.sounds.length,0);
    const html=fs.readFileSync(new URL('../v2/index.html',import.meta.url),'utf8');
    assert.match(html,/<\/div>\s*<div id="sensor-readings"/);
    assert.doesNotMatch(js,/bindTooltip|openTooltip|setTooltipContent/);
});
