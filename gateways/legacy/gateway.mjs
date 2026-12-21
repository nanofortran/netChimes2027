import rfm9x from 'rfm9x';

let socket;
let socketReady;

function connectSocket(){
    const socketUrl = process.env.NETCHIMES_WS_URL;
    if (!socketUrl) throw new Error('Set NETCHIMES_WS_URL before running.');
    socketReady = false;

    socket = new WebSocket(socketUrl);

    socket.onopen = function(event) {
      socket.send('Hello, server!');
      socketReady = true;
    };

    socket.onclose = function(event){
      setTimeout(connectSocket, 5000);
    };
}

connectSocket();

async function main() {
    const device = new rfm9x();

    // Initialize the LoRa module. All options can be omitted and default values apply.
    await device.init(
        {frequencyMhz: 915,
        preambleLength: 8,
        bandwidthHz: 125000,
        codingRate: 5,
        spreadingFactor: 7,
        enableCrcChecking: false,
        txPowerDb: 23,
        enableAgc: false,
        resetPin: 25,
        dio0Pin: 22,
        dio1Pin: 23, // Currently not used
        dio2Pin: 24, // Currently not used
        spiSpeedHz: 100000,
        txTimeoutMs: 2000}
        );

    // Listen to the receive event that is emitted whenever a valid LoRa packet arrives.
    device.on('receive', async (packet) => {
        // Print out the packet contents and metadata for clarity.
        let json = packet.payload.toString();

/*
        console.log(json);

        if(socketReady){
            socket.send(JSON.stringify(mess));
            console.log(mess);
        }
*/
 try{
          let mess = JSON.parse(json);

          if(socketReady){
            socket.send(JSON.stringify(mess));
            //console.log(mess);
          }
        }
        catch(error){
          const data = { type: 'message', content: 'serendipity' };
          socket.send(JSON.stringify(data));
          //console.log("Bad JSON")
        }
        await device.startReceive();
    });

    // Enable receiving mode.
    await device.startReceive();
}

main();
