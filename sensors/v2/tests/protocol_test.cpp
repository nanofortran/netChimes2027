#include "../hexNode_v4_0/protocol.h"
#include <cassert>
#include <cstring>
#include <cstdio>

int main() {
    char id[17];
    nc::hardwareId(id, 0x89abcdef, 0x01234567);
    assert(std::strcmp(id, "0123456789abcdef") == 0);
    nc::hardwareId(id, 1, 0);
    assert(std::strcmp(id, "0000000000000001") == 0);
    for (uint8_t p=0; p<6; p++) assert(nc::switchNumber(p)==p+1);
    assert(nc::switchNumber(6)==0 && nc::switchNumber(255)==0);
    uint32_t last=0;
    assert(!nc::heartbeatDue(nc::HEARTBEAT_MS-1,last));
    assert(nc::heartbeatDue(nc::HEARTBEAT_MS,last));
    last=nc::HEARTBEAT_MS-1; // wind just before the first heartbeat
    assert(!nc::heartbeatDue(nc::HEARTBEAT_MS,last));
    assert(nc::heartbeatDue(last+nc::HEARTBEAT_MS,last));
    last=UINT32_MAX-1000;
    assert(!nc::heartbeatDue(last+nc::HEARTBEAT_MS-1,last));
    assert(nc::heartbeatDue(last+nc::HEARTBEAT_MS,last));
    std::puts("Protocol helper checks passed: ID, all six switches, interval, rollover.");
}
