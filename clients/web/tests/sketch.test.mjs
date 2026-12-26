import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const js=fs.readFileSync(new URL('../v2/assets/js/sketch.js',import.meta.url),'utf8');
const buf={id:'nrf52840:0123456789abcdef',latitude:42.8864,longitude:-78.8784};
const other={id:'nrf52840:0123456789abcdf0',latitude:46.37,longitude:14.11};

function mock({failedSample=null,blocked=false}={}){
    const sounds=[],circles=[],listeners={},views=[],bounds=[],worldFits=[],projections=[],loads=[],warnings=[];
    const elements={
        'map-frame':{clientWidth:1020,clientHeight:625},
        'connection-state':{textContent:'',dataset:{}},
        'sound-toggle':{textContent:'',addEventListener:(e,fn)=>listeners[e]=fn,setAttribute(k,v){this[k]=v;}}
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
        fetch:async url=>{loads.push(url);return {ok:url!==failedSample,status:404,arrayBuffer:async()=>url};},
        console:{warn(...args){warnings.push(args);}},
        L:{map:()=>map,tileLayer:()=>({addTo:noop})},
        document:{getElementById:id=>elements[id]},
        ResizeObserver:class {observe(){}},
        window:{addEventListener:noop,AudioContext:class {
            constructor(){this.state='suspended';this.destination={};}
            async resume(){if(!blocked)this.state='running';}
            addEventListener(kind,fn){listeners['audio-'+kind]=fn;}
            createGain(){return {gain:{value:0},connect:noop};}
            async decodeAudioData(url){return url;}
            createBufferSource(){return {connect:noop,disconnect:noop,start(){sounds.push(this.buffer);},stop:noop};}
        }},
        NetChimesV2:{NetChimesClient:class{constructor(opts){client=opts;}start(){}}},
        RGB:'rgb',width:0,height:0,
        createCanvas(w,h){ctx.width=w;ctx.height=h;return {parent(){}};},
        resizeCanvas(w,h){ctx.width=w;ctx.height=h;},
        colorMode:noop,clear:noop,fill:noop,stroke:noop,strokeWeight:noop,
        circle(...args){circles.push(args);}
    });
    vm.runInContext(js,ctx);vm.runInContext('setup()',ctx);
    return {sounds,circles,listeners,views,bounds,worldFits,projections,elements,client,ctx,loads,warnings,
        draw(){circles.length=0;vm.runInContext('draw()',ctx);},
        pan(lng,pixelOffset){center.lng=lng;offset=pixelOffset;}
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
    assert.equal(m.loads.length,6);
    assert.equal(m.elements['sound-toggle'].textContent,'Mute sound');
    for(let n=1;n<=6;n++)m.client.onWind({data:[buf.id,n]});
    assert.deepEqual(m.sounds,Array.from({length:6},(_,i)=>`./assets/audio/chime${i}.mp3`));
    m.client.onHeartbeat({data:[buf.id,null]});m.client.onSerendipity({});
    assert.equal(m.sounds.length,6);
    m.draw();
    assert.equal(m.circles.length,7);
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
    assert.equal(m.circles.length,1);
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

test('failed audio loading or blocked context never claims playback is enabled',async()=>{
    for(const options of [{failedSample:'./assets/audio/chime2.mp3'},{blocked:true}]){
        const m=mock(options);
        await m.listeners.click();
        assert.equal(m.elements['sound-toggle'].textContent,'Retry sound');
        assert.equal(m.elements['sound-toggle']['aria-pressed'],'false');
        assert.equal(m.warnings.length,1);
        m.client.onManifest({sensors:[buf]});
        m.client.onWind({data:[buf.id,1]});
        m.draw();
        assert.equal(m.sounds.length,0);assert.equal(m.circles.length,1);
    }
});
