var express = require("express");
var logfmt = require("logfmt");
var app = express();

var EventSource = require('eventsource');


// Spark URL - must use es.addEventListener and specify the event name
// Supply the historical Particle/Spark event-stream URL through the environment.
var url = process.env.NETCHIMES_PARTICLE_EVENT_URL;
if (!url) throw new Error('Set NETCHIMES_PARTICLE_EVENT_URL before running.');

// Test URL - uses es.onmessage to capture events
// Historical test endpoint removed; use the environment variable above.

/*===================================
=            EventSource            =
===================================*/
var es = new EventSource(url);

// Only fires for Spark URL
es.addEventListener('data', function(e){
	var rawData = JSON.parse(e.data);
	console.log( 'listener: ', rawData.data);
	wss.broadcast(e.data);
}, false);

/*===================================
=             WebSocket             =
===================================*/

var WebSocketServer = require('ws').Server
  , wss = new WebSocketServer({port: 4000});

wss.broadcast = function(data) {
    for(var i in this.clients)
        this.clients[i].send(data);
};

// use like this:

wss.on('connection', function(ws) {
  ws.on('message', function(message) {
    wss.broadcast(message);
  });
});

