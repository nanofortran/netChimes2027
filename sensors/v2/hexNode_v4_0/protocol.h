#pragma once
#include <stdint.h>
#include <stdio.h>

namespace nc {
constexpr uint8_t PACKET_VERSION = 2;
constexpr uint32_t HEARTBEAT_MS = 30UL * 60UL * 1000UL;
constexpr uint32_t SENSOR_READ_MS = 10UL * 60UL * 1000UL;
constexpr uint32_t RETRY_MS = 10000UL;

inline void hardwareId(char (&out)[17], uint32_t low, uint32_t high) {
    snprintf(out, sizeof(out), "%08lx%08lx",
             (unsigned long)high, (unsigned long)low);
}
// CMSIS FICR DEVICEID is a pair of volatile, factory-programmed words.
// Explicit volatile reads ensure this helper never reuses a cached ID.
inline void hardwareIdFromRegisters(char (&out)[17], const volatile uint32_t (&deviceId)[2]) {
    const uint32_t low = deviceId[0];
    const uint32_t high = deviceId[1];
    hardwareId(out, low, high);
}
inline uint8_t switchNumber(uint8_t pin) {
    return pin < 6 ? pin + 1 : 0;
}
inline bool elapsed(uint32_t now, uint32_t then, uint32_t interval) {
    // Unsigned subtraction remains correct across the millis() rollover.
    return uint32_t(now - then) >= interval;
}
inline bool heartbeatDue(uint32_t now, uint32_t lastTransmission) {
    return elapsed(now, lastTransmission, HEARTBEAT_MS);
}
}
