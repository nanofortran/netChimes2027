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
    const elements={
        'map-frame':{clientWidth:1020,clientHeight:625},
        'connection-state':{textContent:'',dataset:{}},
        'sound-toggle':{textContent:'',addEventListener:(e,fn)=>listeners[e]=(...args)=>{gesture=true;try{return fn(...args);}finally{gesture=false;}},setAttribute(k,v){this[k]=v;}}
    };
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
            return {x:point[1]+offset,y:point[0]+offset};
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
        L:{map:()=>map,tileLayer:()=>({addTo:noop})},
        document:{getElementById:id=>elements[id]},
        ResizeObserver:class {observe(){}},
        window:{addEventListener:noop},
        NetChimesV2:{NetChimesClient:class{constructor(opts){client=opts;}start(){}}},
        RGB:'rgb',width:0,height:0,
        createCanvas(w,h){ctx.width=w;ctx.height=h;return {parent(){}};},
        resizeCanvas(w,h){ctx.width=w;ctx.height=h;},
        colorMode:noop,clear:noop,fill:noop,stroke:noop,strokeWeight:noop,
        circle(...args){circles.push(args);}
    });
    vm.runInContext(js,ctx);vm.runInContext('setup()',ctx);
    return {sounds,circles,listeners,views,bounds,worldFits,projections,elements,client,ctx,loads,warnings,unlocks,
        draw(){circles.length=0;vm.runInContext('draw()',ctx);},
        pan(lng,pixelOffset){center.lng=lng;offset=pixelOffset;},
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
    assert(m.circles.every(([x,y])=>x===buf.longitude&&y===buf.latitude));
    // Map panning and wrapping keep the pulse anchored to its location.
    m.pan(281,10);m.draw();
    assert(m.circles.every(([x,y])=>x===buf.longitude+360+10&&y===buf.latitude+10));
    // Remote update takes effect without resetting the visitor's map view.
    m.client.onManifest({sensors:[{...buf,latitude:43,longitude:-79},other]});
    m.draw();assert.deepEqual(m.projections.at(-1),[43,281]);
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
    assert.equal(m.listeners['map-click'],undefined);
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
    assert.deepEqual(m.circles[0],[buf.longitude,buf.latitude,8]);
    assert.deepEqual(m.circles[1],[buf.longitude,buf.latitude,8]);
    assert.deepEqual(m.circles[2],[other.longitude,other.latitude,8]);
    m.advance(1000);m.draw();
    assert.equal(m.circles[0][2],18);
    assert.equal(m.circles[1][2],8);
    m.pan(281,10);m.draw();
    assert.deepEqual(m.circles[0],[buf.longitude+360+10,buf.latitude+10,18]);
    m.client.onManifest({sensors:[{...buf,latitude:43,longitude:-79},{id:other.id}]});
    m.draw();
    assert.equal(m.circles.length,2);
    assert.deepEqual(m.circles[0],[291,53,18]);
    m.client.onManifest({sensors:[{id:buf.id}]});
    m.draw();assert.equal(m.circles.length,0);
    assert.equal(m.sounds.length,0);
});
