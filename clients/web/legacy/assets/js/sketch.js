let mess;
let json;
let stuff;
let icons = [];

var ws = new WebSocket("wss://mediatedspaces.net:7777");

// Define the audio tracks
const s1 = new Howl({
    src: ["./assets/audio/chime0.mp3"],
    preload: true, // preloads file when Howl loads
});

const s2 = new Howl({
    src: ["./assets/audio/chime1.mp3"],
    preload: true,
});

const s3 = new Howl({
    src: ["./assets/audio/chime2.mp3"],
    preload: true,
});

const s4 = new Howl({
    src: ["./assets/audio/chime3.mp3"],
    preload: true,
});

const s5 = new Howl({
    src: ["./assets/audio/chime4.mp3"],
    preload: true,
});

const s6 = new Howl({
    src: ["./assets/audio/chime5.mp3"],
    preload: true,
});




// var map = L.map('map').setView([35, 5], 2);

// L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
//     maxZoom: 10,
//     minZoom: 2,
//     attribution: '&copy; <a href="http://www.openstreetmap.org/copyright">OpenStreetMap</a>'
// }).addTo(map);

// map.addLayer();

// L.marker([42.88645, -78.87837]).addTo(map);

let myMap;
let canvas;

const mappa = new Mappa('Leaflet');

// Lets put all our map options in a single object
const options = {
    lat: 0,
    lng: 0,
    zoom: 4,
    style: "http://{s}.tile.osm.org/{z}/{x}/{y}.png"
}

function setup() {
    createCanvas(windowWidth, 600);
    colorMode(RGB, 100);
    // background(100);

    // Create a tile map with the options declared
    myMap = mappa.tileMap(options);
    myMap.overlay(canvas);
}

ws.onopen = function() {
    console.log("connection is open to server . . .");
};

ws.onmessage = function(event) {
    let mess = JSON.parse(event.data);
    if (mess.hasOwnProperty("data")) {
        console.log(mess);
        // cSet, cChi, cNum, tem, hum, lig, pwr;
        // cSet = mess.data[0];
        // cChi = mess.data[1];
        cNum = mess.data[2];
        // tem = mess.data[3];
        // hum = mess.data[4];
        // lig = mess.data[5];
        // pwr = mess.data[6];

        // buffalo 72.88645, -78.87837
        // var buffalo = L.latLng(42.88645, -78.87837);
        // var buffaloConv = latLngToContainerPoint(buffalo);
        var buffalo = L.latLng(42.88645, -78.87837);
        // var point = map.latLngToPixel(buffalo); // Convert to pixel coordinates


        // icons.push(new icon(width / 2, height / 2, 1, 200, chimeNum));
        console.log(cNum);
        console.log(point.x, point.y);

        icons.push(new icon(width / 2, height / 2, 1, 200, cNum));
    }
};

function draw() {
    background(255);

    // // Create a tile map with lat 0, lng 0, zoom 4
    // myMap = mappa.tileMap(0, 0, 4);
    // // Overlay the canvas over the tile map
    // myMap.overlay(canvas);

    // Every Frame, get the canvas position 
    // for the latitude and longitude of Nigeria
    const nigeria = myMap.latLngToPixel(11.396396, 5.076543);
    // Using that position, draw an ellipse
    ellipse(nigeria.x, nigeria.y, 20, 20);

    for (let i = 0; i < icons.length; i++) {
        icons[i].run();
        if (icons[i].alive == false) {
            icons.splice(i, 1);
        }
    }
}

function windowResized() {
    resizeCanvas(windowWidth, windowHeight);
}

class icon {
    constructor(x, y, ss, es, cn) {
        // This code runs once when an instance is created.
        this.xPos = x;
        this.yPos = y;
        this.startSize = ss;
        this.endSize = es;
        this.color = (0, 0, 0, 0);
        // this.red = r;
        // this.grn = g;
        // this.blu = b;

        switch (cn) {
            case 0:
                s1.play();
                this.color = color(100, 0, 0, 0);
                break;
            case 1:
                s2.play();
                this.color = color(0, 100, 0, 0);
                break;
            case 2:
                s3.play();
                this.color = color(0, 50, 100, 0);
                break;
            case 3:
                s4.play();
                this.color = color(100, 50, 0, 0);
                break;
            case 4:
                s5.play();
                this.color = color(0, 100, 50, 0);
                break;
            case 5:
                s6.play();
                this.color = color(50, 100, 0, 0);
                break;
            default:
                // code block
        }

        this.startSize = ss;
        this.endSize = es;
        this.alive = true;
    }

    run() {
        // This code runs once when myFrog.show() is called.
        this.grow();
        this.show();
    }

    show() {
        this.color.setAlpha((this.endSize - this.startSize) * 0.05);
        fill(this.color);
        this.color.setAlpha(this.endSize - this.startSize);
        stroke(this.color);
        strokeWeight(2);
        circle(this.xPos, this.yPos, this.startSize);
    }

    grow() {
        this.startSize++;
        if (this.startSize > this.endSize) {
            this.startSize = 0;
            this.alive = false;
        }
        console.log(this.size);
    }

    alive() {
        return this.alive;
    }
}

function mouseClicked() {
    let chimeNum = Math.ceil(random(1, 6) - 1);
    var buffalo = L.latLng(42.88645, -78.87837);
    var point = map.latLngToContainerPoint(buffalo, 2); // Convert to pixel coordinates


    icons.push(new icon(width / 2, height / 2, 1, 200, chimeNum));
    console.log(chimeNum);
    console.log(point.x, point.y);
}