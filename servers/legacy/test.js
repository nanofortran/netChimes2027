//this code pulls the list of all netChimes node registered with the server as a JSON file that are connected

var request = require('request');
var deviceList;

var jsonfile = require('jsonfile');
var file = 'devices.json';




var url = process.env.NETCHIMES_PARTICLE_DEVICE_LIST_URL;
if (!url) throw new Error('Set NETCHIMES_PARTICLE_DEVICE_LIST_URL before running.');
request(url, function (error, response, query) {
  if (!error && response.statusCode == 200) {
  	deviceList = query;

  	jsonfile.writeFile(file, deviceList, function (err) {
  	console.error(err)
	})
    //console.log(theList);
	}
})

