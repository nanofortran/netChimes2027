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
