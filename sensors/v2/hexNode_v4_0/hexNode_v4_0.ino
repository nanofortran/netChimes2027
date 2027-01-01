// netChimes native protocol v2, based on hexNode_v3_5b (RAK4631).
// Experimental: compile and bench-test on the original hardware before deployment.
#include <Arduino.h>
#include <SX126x-RAK4630.h>
#include <SPI.h>
#include <Adafruit_MCP23X08.h>
#include <Adafruit_AHTX0.h>
#include <Adafruit_VEML7700.h>
#include <ArduinoJson.h>
#include <nrf.h>
#include <math.h>
#include "protocol.h"

// Original LoRa P2P configuration (not LoRaWAN).
#define RF_FREQUENCY 915000000
#define TX_OUTPUT_POWER 22
#define LORA_BANDWIDTH 0
#define LORA_SPREADING_FACTOR 7
#define LORA_CODINGRATE 1
#define LORA_PREAMBLE_LENGTH 8
#define LORA_FIX_LENGTH_PAYLOAD_ON false // Explicit header, required for mixed CRC reception.
// The original v4.0 already enabled transmit CRC. Make this a named,
// observable default. Override only for a controlled compatibility bench test.
#ifndef NETCHIMES_LORA_CRC_ON
#define NETCHIMES_LORA_CRC_ON true
#endif
static_assert(!LORA_FIX_LENGTH_PAYLOAD_ON, "netChimes requires explicit LoRa headers");
#define LORA_IQ_INVERSION_ON false
#define TX_TIMEOUT_VALUE 3000

#define INT_PIN PIN_SERIAL2_RX
#define PIN_VBAT WB_A0
#define VBAT_MV_PER_LSB (0.73242188F)
#define VBAT_DIVIDER_COMP (1.73F)
#define REAL_VBAT_MV_PER_LSB (VBAT_DIVIDER_COMP * VBAT_MV_PER_LSB)

static RadioEvents_t RadioEvents;
static Adafruit_MCP23X08 mcp;
static Adafruit_AHTX0 aht;
static Adafruit_Sensor *aht_humidity, *aht_temp;
static Adafruit_VEML7700 veml;
static char txBuffer[128]; // Persistent until the asynchronous TX has completed.
static volatile bool txBusy = false;
static int lastStrike = -1;
static uint8_t pendingWind = 0; // One latest pending wind strike, never unbounded.
static uint32_t lastTransmission = 0;
static uint32_t lastReadingAttempt = 0;
static uint32_t lastHeartbeatAttempt = 0;

struct Environment {
    float temperature, humidity, lux, voltage;
};
static Environment environment;
static bool environmentValid = false;

void OnTxDone(void);
void OnTxTimeout(void);

static float batteryVolts() {
    return analogRead(PIN_VBAT) * REAL_VBAT_MV_PER_LSB / 1000.0F;
}
static float truncate2(float value) {
    return floorf(value * 100.0F) / 100.0F;
}
static bool readSensors() {
    sensors_event_t humidity = {}, temperature = {};
    const bool humidityOK = aht_humidity->getEvent(&humidity);
    const bool temperatureOK = aht_temp->getEvent(&temperature);
    const Environment next = {
        temperature.temperature, humidity.relative_humidity,
        veml.readLux(), batteryVolts()
    };
    lastReadingAttempt = millis();
    if (!humidityOK || !temperatureOK ||
        !isfinite(next.temperature) || !isfinite(next.humidity) ||
        !isfinite(next.lux) || !isfinite(next.voltage)) {
        Serial.println("Invalid environmental reading; retaining previous valid sample.");
        return false;
    }
    environment = next;
    environmentValid = true;
    return true;
}

static void waitForRepair(const char *message) {
    Serial.println(message);
    while (true) delay(1000);
}

void setup() {
    Serial.begin(115200);
    const uint32_t start = millis();
    while (!Serial && !nc::elapsed(millis(), start, 5000)) delay(100);

    // Factory-programmed nRF52840 DEVICEID: low word [0], high word [1].
    char startupId[17];
    nc::hardwareIdFromRegisters(startupId, NRF_FICR->DEVICEID);
    Serial.print("netChimes v2 sensor ID: ");
    Serial.println(startupId);

    lora_rak4630_init();
    RadioEvents.TxDone = OnTxDone;
    RadioEvents.RxDone = NULL;
    RadioEvents.TxTimeout = OnTxTimeout;
    RadioEvents.RxTimeout = NULL;
    RadioEvents.RxError = NULL;
    RadioEvents.CadDone = NULL;
    Radio.Init(&RadioEvents);
    Radio.SetChannel(RF_FREQUENCY);
    Radio.SetTxConfig(MODEM_LORA, TX_OUTPUT_POWER, 0, LORA_BANDWIDTH,
                      LORA_SPREADING_FACTOR, LORA_CODINGRATE,
                      LORA_PREAMBLE_LENGTH, LORA_FIX_LENGTH_PAYLOAD_ON,
                      NETCHIMES_LORA_CRC_ON, 0, 0, LORA_IQ_INVERSION_ON, TX_TIMEOUT_VALUE);
    Serial.println(NETCHIMES_LORA_CRC_ON ? "LoRa P2P: explicit header, TX CRC ON" :
                                        "LoRa P2P: explicit header, TX CRC OFF (bench only)");
    Radio.Sleep();

    if (!aht.begin()) waitForRepair("AHT sensor not found");
    aht_temp = aht.getTemperatureSensor();
    aht_humidity = aht.getHumiditySensor();

    if (!veml.begin()) waitForRepair("VEML7700 sensor not found");
    veml.setLowThreshold(10000);
    veml.setHighThreshold(20000);
    veml.interruptEnable(false);

    if (!mcp.begin_I2C()) waitForRepair("MCP23008 not found");
    for (uint8_t pin = 0; pin < 6; ++pin) mcp.pinMode(pin, INPUT_PULLUP);
    mcp.setupInterrupts(true, false, LOW);
    for (uint8_t pin = 0; pin < 6; ++pin) mcp.setupInterruptPin(pin, LOW);
    pinMode(INT_PIN, INPUT_PULLUP);

    analogReference(AR_INTERNAL_3_0);
    analogReadResolution(12);
    delay(1);
    (void)analogRead(PIN_VBAT); // Discard first conversion.
    Wire.setClock(100000);    // Original I2C stability workaround.

    readSensors();
    lastTransmission = millis();
    lastHeartbeatAttempt = lastTransmission;
}

// Wind: {"w":[id,2,switch,temp,humidity,lux,volts]}
// Heartbeat: {"h":[id,2,temp,humidity,lux,volts]}
// switch == 0 is internal only and denotes heartbeat, never a wind switch.
static bool sendObservation(uint8_t switchNo) {
    if (txBusy || !environmentValid || switchNo > 6) return false;
    // Read the factory ID anew for each attempted wind/heartbeat transmission.
    // Only this local formatting buffer is used until JSON serialization.
    // The asynchronous radio still owns the separate persistent txBuffer.
    char sensorId[17];
    nc::hardwareIdFromRegisters(sensorId, NRF_FICR->DEVICEID);
    StaticJsonDocument<256> doc;
    JsonArray data = doc.createNestedArray(switchNo ? "w" : "h");
    data.add(sensorId);
    data.add(nc::PACKET_VERSION);
    if (switchNo) data.add(switchNo);
    data.add(truncate2(environment.temperature));
    data.add(truncate2(environment.humidity));
    data.add(truncate2(environment.lux));
    data.add(truncate2(environment.voltage));

    const size_t required = measureJson(doc);
    if (doc.overflowed() || required == 0 || required >= sizeof(txBuffer)) {
        Serial.println("Packet too large; dropped");
        return false;
    }
    const size_t written = serializeJson(doc, txBuffer, sizeof(txBuffer));
    if (written != required) return false;

    txBusy = true;
    // The receive-only gateway cannot acknowledge delivery. Schedule relative
    // to each transmission attempt, not reception or a server-side clock.
    lastTransmission = millis();
    Serial.println(txBuffer);
    Radio.Send(reinterpret_cast<uint8_t *>(txBuffer), static_cast<uint8_t>(written));
    return true;
}

void loop() {
    // Keep I2C activity in the loop task, rather than also reading sensors
    // from the FreeRTOS timer callback as in v3.5b.
    if (!digitalRead(INT_PIN)) {
        const uint8_t pin = mcp.getLastInterruptPin();
        const uint8_t switchNo = nc::switchNumber(pin);
        if (switchNo && pin != lastStrike) {
            lastStrike = pin;
            pendingWind = switchNo;
            if (sendObservation(pendingWind)) pendingWind = 0;
        }
        mcp.clearInterrupts();
        vTaskDelay(pdMS_TO_TICKS(150)); // Original debounce.
    } else {
        lastStrike = -1; // A released contact can trigger again.
    }

    if (!txBusy && pendingWind) {
        if (!environmentValid && nc::elapsed(millis(), lastReadingAttempt, nc::RETRY_MS)) {
            readSensors();
        }
        if (sendObservation(pendingWind)) pendingWind = 0;
    }

    if (!txBusy && !pendingWind &&
        nc::heartbeatDue(millis(), lastTransmission) &&
        nc::elapsed(millis(), lastHeartbeatAttempt, nc::RETRY_MS)) {
        lastHeartbeatAttempt = millis();
        // A held contact must not prevent idle heartbeats indefinitely.
        // Wind interrupts present at loop entry have already been handled.
        if (readSensors()) sendObservation(0);
    } else if (!txBusy && nc::elapsed(millis(), lastReadingAttempt, nc::SENSOR_READ_MS)) {
        readSensors();
    }
    // Yield while idle rather than spin continuously. Verify actual
    // current consumption and timekeeping on the intended Arduino core.
    vTaskDelay(1);
}

void OnTxDone(void) {
    Radio.Sleep();
    txBusy = false;
}
void OnTxTimeout(void) {
    Radio.Sleep();
    txBusy = false;
}
