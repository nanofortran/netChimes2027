import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const js=fs.readFileSync(new URL('../v2/assets/js/sketch.js',import.meta.url),'utf8');

test('wind switches select the original samples, heartbeats are silent, circles stay centered',async()=>{
    const sounds=[], circles=[], listeners={}, elements={
        'map-frame':{clientWidth:1020,clientHeight:625},
        'connection-state':{textContent:'',dataset:{}},
        'sound-toggle':{textContent:'',addEventListener:(e,fn)=>listeners[e]=fn,setAttribute(){}}
    };
    let client,ctx;
    const noop=()=>{};
    const map={setView(){return this;},on(){},invalidateSize(){}};
    ctx=vm.createContext({
        Howl:class {constructor(o){this.src=o.src[0];} play(){sounds.push(this.src);}},
        Howler:{ctx:{state:'running'},mute:noop},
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
    vm.runInContext(js,ctx);
    vm.runInContext('setup()',ctx);
    client.onStatus('live');client.onManifest({sensors:[{}]});
    assert.equal(elements['connection-state'].textContent,'Live · 1 sensor');
    client.onWind({data:['id',1]});
    assert.equal(sounds.length,0); // browser audio not unlocked yet
    await listeners.click();
    for(let n=1;n<=6;n++) client.onWind({data:['id',n]});
    assert.deepEqual(sounds,Array.from({length:6},(_,i)=>`./assets/audio/chime${i}.mp3`));
    client.onHeartbeat({data:['id',null]});client.onSerendipity({});
    assert.equal(sounds.length,6);
    vm.runInContext('draw()',ctx);
    assert.equal(circles.length,7);
    assert(circles.every(([x,y])=>x===510 && y===312.5));
    elements['map-frame'].clientWidth=375;elements['map-frame'].clientHeight=500;
    vm.runInContext('resizeVisual();draw()',ctx);
    assert.deepEqual(circles.at(-1).slice(0,2),[187.5,250]);
    await listeners.click();client.onWind({data:['id',3]});
    assert.equal(sounds.length,6);
});
