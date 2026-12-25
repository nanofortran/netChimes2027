//This runs on a WisBlock RAK4631: https://github.com/RAKWireless/WisBlock
//Using the LoRa P2P protocal (not LoRaWAN) after this example: 
//https://github.com/RAKWireless/WisBlock/blob/master/examples/RAK4630/communications/LoRa/LoRaP2P/LoRaP2P_TX/LoRaP2P_TX.ino

#include <Arduino.h>
#include <SX126x-RAK4630.h>  //http://librarymanager/All#SX126x
#include <SPI.h>
#include <Adafruit_MCP23X08.h>
#include <Adafruit_AHTX0.h>
#include "Adafruit_VEML7700.h"
#include <ArduinoJson.h>
#include <ArduinoJson.hpp>

/** Semaphore used by events to wake up loop task */
SemaphoreHandle_t taskEvent = NULL;

/** Timer to wakeup task frequently and send message */
SoftwareTimer sensorReadTimer;
SoftwareTimer boardResetTimer;  //completely reset board occassionally (every hour?)

#define PIN_VBAT WB_A0
uint32_t vbat_pin = PIN_VBAT;

#define VBAT_MV_PER_LSB (0.73242188F)  // 3.0V ADC range and 12 - bit ADC resolution = 3000mV / 4096
#define VBAT_DIVIDER_COMP (1.73)       // Compensation factor for the VBAT divider, depend on the board

#define REAL_VBAT_MV_PER_LSB (VBAT_DIVIDER_COMP * VBAT_MV_PER_LSB)

// SemaphoreHandle_t strikeSemaphore = NULL;

// void strikeISR() {
//   BaseType_t xHigherPriorityTaskWoken = pdFALSE;

//   // Give semaphore to unblock the task
//   xSemaphoreGiveFromISR(strikeSemaphore, &xHigherPriorityTaskWoken);

//   // Yield to task immediately if higher priority task woken
//   portYIELD_FROM_ISR();
// }


// Function declarations
void OnTxDone(void);
void OnTxTimeout(void);

#ifdef NRF52_SERIES
#define LED_BUILTIN 35
#endif

// Define LoRa parameters
#define RF_FREQUENCY 915000000   // Hz
#define TX_OUTPUT_POWER 22       // dBm
#define LORA_BANDWIDTH 0         // [0: 125 kHz, 1: 250 kHz, 2: 500 kHz, 3: Reserved]
#define LORA_SPREADING_FACTOR 7  // [SF7..SF12]
#define LORA_CODINGRATE 1        // [1: 4/5, 2: 4/6,  3: 4/7,  4: 4/8]
#define LORA_PREAMBLE_LENGTH 8   // Same for Tx and Rx
#define LORA_SYMBOL_TIMEOUT 0    // Symbols
#define LORA_FIX_LENGTH_PAYLOAD_ON false
#define LORA_IQ_INVERSION_ON false
#define RX_TIMEOUT_VALUE 3000
#define TX_TIMEOUT_VALUE 3000

static RadioEvents_t RadioEvents;
static uint8_t TxdBuffer[64];

#define INT_PIN PIN_SERIAL2_RX  //pin attached to INTA/B - RX0 on the RAK4630

Adafruit_MCP23X08 mcp;

Adafruit_AHTX0 aht;
Adafruit_Sensor *aht_humidity, *aht_temp;

Adafruit_VEML7700 veml = Adafruit_VEML7700();

int chimeCount = 0;

int id = 1;
int set = 3;
float tempNow = 0;
float humdNow = 0;
float luxNow = 0;

int lastStrike = -1;

int sensorRate = 10 * 1000 * 60;  //10 minutes * 1000 ms/second * 60 seconds/minute
unsigned long lastReading = 0;

uint8_t vbat_per = 0;

void resetBoard(TimerHandle_t unused) {
  Serial.println("reading sensors . . .");
  NVIC_SystemReset(); //reset the board via firmware . . .
  //reset flag to false
  xSemaphoreGiveFromISR(taskEvent, pdFALSE);
}

void readSensors(TimerHandle_t unused) {
  Serial.println("reading sensors . . .");
  // Give the semaphore, so the loop task will wake up

  float vbat_mv = readVBAT();

  // Convert from raw mv to percentage (based on LIPO chemistry)
  vbat_per = mvToPercent(vbat_mv);

  sensors_event_t humidity;
  sensors_event_t temp;
  aht_humidity->getEvent(&humidity);
  aht_temp->getEvent(&temp);
  tempNow = temp.temperature;
  humdNow = humidity.relative_humidity;
  luxNow = veml.readLux();

  // Display the results
  // Serial.print("Humidity: ");
  // Serial.print(humidity.relative_humidity);
  // Serial.println(" % rH");
  // Serial.print("Temperature: ");
  // Serial.print(temp.temperature);
  // Serial.println(" degrees C");
  // Serial.print("lux: "); Serial.println(veml.readLux());

  //reset flag to false
  xSemaphoreGiveFromISR(taskEvent, pdFALSE);
}

void setup() {
  Serial.begin(115000);

  // RUI.BLE.disable();

  // Initialize Serial for debug output
  time_t timeout = millis();
  Serial.begin(11500);
  while (!Serial) {
    if ((millis() - timeout) < 5000) {
      delay(100);
    } else {
      break;
    }
  }

  // Initialize LoRa chip.
  lora_rak4630_init();

  // Initialize the Radio callbacks
  RadioEvents.TxDone = OnTxDone;
  RadioEvents.RxDone = NULL;
  RadioEvents.TxTimeout = OnTxTimeout;
  RadioEvents.RxTimeout = NULL;
  RadioEvents.RxError = NULL;
  RadioEvents.CadDone = NULL;

  // Initialize the Radio
  Radio.Init(&RadioEvents);

  // Set Radio channel
  Radio.SetChannel(RF_FREQUENCY);

  // Set Radio TX configuration
  Radio.SetTxConfig(MODEM_LORA, TX_OUTPUT_POWER, 0, LORA_BANDWIDTH,
                    LORA_SPREADING_FACTOR, LORA_CODINGRATE,
                    LORA_PREAMBLE_LENGTH, LORA_FIX_LENGTH_PAYLOAD_ON,
                    true, 0, 0, LORA_IQ_INVERSION_ON, TX_TIMEOUT_VALUE);

  if (!aht.begin()) {
    // Serial.println("Failed to find AHT10/AHT20 chip");
    while (1) {
      delay(10);
    }
  }

  aht_temp = aht.getTemperatureSensor();
  aht_temp->printSensorDetails();

  aht_humidity = aht.getHumiditySensor();
  aht_humidity->printSensorDetails();

  if (!veml.begin()) {
    // Serial.println("Sensor not found");
    while (1)
      ;
  }

  veml.setLowThreshold(10000);
  veml.setHighThreshold(20000);
  veml.interruptEnable(false);

  // uncomment appropriate mcp.begin
  if (!mcp.begin_I2C()) {
    //if (!mcp.begin_SPI(CS_PIN)) {
    // Serial.println("Error.");
    while (1)
      ;
  }

  // pinMode(INT_PIN, INPUT);  //set interrupt pin to INPUT

  // configure pins for input with pull up, GND pins to trigger
  for (int i = 0; i < 6; i++) {
    mcp.pinMode(i, INPUT_PULLUP);
  }

  // OPTIONAL - call this to override defaults
  // mirror INTA/B so only one wire required
  // active drive so INTA/B will not be floating
  // INTA/B will be signaled with a LOW
  mcp.setupInterrupts(true, false, LOW);

  // configure button pin for input with pull up
  // mcp.pinMode(BUTTON_PIN, INPUT_PULLUP);

  // enable interrupt on button_pin
  // mcp.setupInterruptPin(BUTTON_PIN, LOW);
  for (int i = 0; i < 6; i++) {
    mcp.setupInterruptPin(i, LOW);
  }

  pinMode(INT_PIN, INPUT_PULLUP);
  // attachInterrupt(digitalPinToInterrupt(INT_PIN), strike, FALLING);

  //regster wakeup timer to trigger readSensors()
  Serial.println("Start Wakeup Timers");
  sensorReadTimer.begin(sensorRate, readSensors);
  sensorReadTimer.start();

  boardResetTimer.begin(43200000, resetBoard);  //12 hours to millis
  boardResetTimer.start();

  //readSensors at the startup, oncde to populate the environmental variables.
  sensors_event_t humidity;
  sensors_event_t temp;
  aht_humidity->getEvent(&humidity);
  aht_temp->getEvent(&temp);
  tempNow = temp.temperature;
  humdNow = humidity.relative_humidity;
  luxNow = veml.readLux();

  //see: https://forum.rakwireless.com/t/custom-li-ion-battery-voltage-calculation-in-rak4630/4401/2
  // Set the analog reference to 3.0V (default = 3.6V)
  analogReference(AR_INTERNAL_3_0);
  // Set the resolution to 12-bit (0..4095)
  analogReadResolution(12);  // Can be 8, 10, 12 or 14
  // Let the ADC settle
  delay(1);

  // Get a single ADC sample and throw it away
  readVBAT();

  // Serial.println("Looping...");

  //This appears to remedy intermittent i2c buss lockup. (Maybe also add additional pull up resistor hardware).
  Wire.setClock(100000);  // 100 kHz standard mode

  Radio.Sleep();
}

void loop() {

  // if (millis() - lastReading > sensorRate) {
  //   sensors_event_t humidity;
  //   sensors_event_t temp;
  //   aht_humidity->getEvent(&humidity);
  //   aht_temp->getEvent(&temp);

  //   /* Display the results (humidity is measured in % relative humidity (% rH) */
  //   // Serial.print("Humidity: ");
  //   // Serial.print(humidity.relative_humidity);
  //   // Serial.println(" % rH");
  //   // Serial.print("Temperature: ");
  //   // Serial.print(temp.temperature);
  //   // Serial.println(" degrees C");
  //   // Serial.print("lux: "); Serial.println(veml.readLux());
  //   tempNow = temp.temperature;
  //   humdNow = humidity.relative_humidity;
  //   luxNow = veml.readLux();

  //   lastReading = millis();

  //   // float lux = veml.readLux();
  //   // Serial.print("Lux is: ");
  //   // Serial.println(lux);
  // }

  if (!digitalRead(INT_PIN)) {  //if INT pin pulls to ground (!true)
    strike();
  }
  //   // Serial.print("Interrupt detected on pin: ");
  //   // Serial.println(mcp.getLastInterruptPin());
  //   if (mcp.getLastInterruptPin() < 255 && mcp.getLastInterruptPin() != lastStrike) {
  //     send(mcp.getLastInterruptPin());
  //     lastStrike = mcp.getLastInterruptPin();
  //   }
  //   mcp.clearInterrupts();  // clear
  //   // Serial.print("Pin states at time of interrupt: 0b");
  //   // Serial.println(mcp.getCapturedInterrupt(), 2);
  //   delay(50);  // debounce
  //   // NOTE: If using DEFVAL, INT clears only if interrupt
  //   // condition does not exist.
  //   // See Fig 1-7 in datasheet.
  // }
  // Radio.Sleep();
}

/**@brief Function to be executed on Radio Tx Done event
 */
void OnTxDone(void) {
  Serial.println("OnTxDone");
  Radio.Sleep();
}

/**@brief Function to be executed on Radio Tx Timeout event
 */
void OnTxTimeout(void) {
  Serial.println("OnTxTimeout");
  Radio.Sleep();
}

void send(int chimeNum) {
  if (chimeNum) {
    chimeCount++;
    char message[128];
    StaticJsonDocument<200> doc;

    JsonArray data = doc.createNestedArray("data");
    data.add(id);                 //cluster ID
    data.add(set);                //set number within cluster
    data.add(chimeNum);           //chime number off set 'struck'
    data.add(truncate(tempNow));  //temp
    data.add(truncate(humdNow));  //relative humidity
    data.add(truncate(luxNow));
    data.add(vbat_per);
    // data.add(chimeCount);

    serializeJson(doc, message, sizeof(message));
    /*this serialization adds the NULL at the end, that is '\0'
	which is needed because the gateway expects it to process the message
	and stream to the Internet
	*/

    Serial.println(message);
    Radio.Send((uint8_t *)message, measureJson(doc));  //here we add +1 to accomodate the NULL so it is sent as well

    // Radio.Sleep();
  }
}

float truncate(float f) {
  return floor(f * 100) / 100;
}

void strike() {
  // Serial.print("Interrupt detected on pin: ");
  // Serial.println(mcp.getLastInterruptPin());
  if (/*mcp.getLastInterruptPin() < 6 && */ mcp.getLastInterruptPin() != lastStrike) {
    send(mcp.getLastInterruptPin());
    lastStrike = mcp.getLastInterruptPin();
  }
  mcp.clearInterrupts();  // clear
  // Serial.print("Pin states at time of interrupt: 0b");
  // Serial.println(mcp.getCapturedInterrupt(), 2);
  // delay(100);
  vTaskDelay(pdMS_TO_TICKS(150));
  // debounce
  // NOTE: If using DEFVAL, INT clears only if interrupt
  // condition does not exist.
  // See Fig 1-7 in datasheet.
  // Radio.Sleep();
}


float readVBAT(void) {
  float raw;

  // Get the raw 12-bit, 0..3000mV ADC value
  raw = analogRead(vbat_pin);

  return raw * REAL_VBAT_MV_PER_LSB;
}

/**
 * @brief Convert from raw mv to percentage
 * @param mvolts
 *    RAW Battery Voltage
 */
uint8_t mvToPercent(float mvolts) {
  if (mvolts < 3300)
    return 0;

  if (mvolts < 3600) {
    mvolts -= 3300;
    return mvolts / 30;
  }

  mvolts -= 3600;
  return 10 + (mvolts * 0.15F);  // thats mvolts /6.66666666
}

/**
 * @brief get LoRaWan Battery value
 * @param mvolts
 *    Raw Battery Voltage
 */
uint8_t mvToLoRaWanBattVal(float mvolts) {
  if (mvolts < 3300)
    return 0;

  if (mvolts < 3600) {
    mvolts -= 3300;
    return mvolts / 30 * 2.55;
  }

  mvolts -= 3600;
  return (10 + (mvolts * 0.15F)) * 2.55;
}