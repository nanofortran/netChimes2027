CREATE TABLE IF NOT EXISTS network_metadata (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), manifest_version INTEGER NOT NULL
);
INSERT OR IGNORE INTO network_metadata VALUES (1, 1);

CREATE TABLE IF NOT EXISTS gateways (
    gateway_id TEXT PRIMARY KEY, name TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE, status TEXT NOT NULL CHECK(status IN ('active','disabled','revoked')),
    auth_epoch INTEGER NOT NULL DEFAULT 1,
    registered_at TEXT NOT NULL, last_connected TEXT, last_seen TEXT, last_packet TEXT,
    last_serendipity TEXT, serendipity_count INTEGER NOT NULL DEFAULT 0
);
-- The binary primary key enforces exact identity uniqueness. Store startup
-- migration v2 also installs native-ID normalization and immutability guards.
CREATE TABLE IF NOT EXISTS sensors (
    sensor_id TEXT PRIMARY KEY, name TEXT NOT NULL, hardware_family TEXT NOT NULL,
    hardware_revision TEXT, firmware_version TEXT, packet_version INTEGER, decoder_profile TEXT,
    first_seen TEXT, last_seen TEXT, last_wind TEXT, last_heartbeat TEXT,
    last_gateway_id TEXT REFERENCES gateways(gateway_id), total_readings INTEGER NOT NULL DEFAULT 0
);
-- Additive schema extension: old registries retain all existing records.
-- Only explicitly entered, public coordinates have a row.
CREATE TABLE IF NOT EXISTS sensor_locations (
    sensor_id TEXT PRIMARY KEY REFERENCES sensors(sensor_id) ON DELETE CASCADE,
    latitude REAL NOT NULL CHECK(latitude BETWEEN -90 AND 90),
    longitude REAL NOT NULL CHECK(longitude BETWEEN -180 AND 180)
);
CREATE TABLE IF NOT EXISTS sensor_firmware_history (
    record_id INTEGER PRIMARY KEY, sensor_id TEXT NOT NULL REFERENCES sensors(sensor_id),
    observed_at TEXT NOT NULL, firmware_version TEXT, packet_version INTEGER, decoder_profile TEXT
);
CREATE TABLE IF NOT EXISTS legacy_sensor_aliases (
    gateway_id TEXT NOT NULL REFERENCES gateways(gateway_id),
    legacy_group INTEGER NOT NULL, legacy_sensor INTEGER NOT NULL,
    sensor_id TEXT NOT NULL REFERENCES sensors(sensor_id),
    decoder_profile TEXT NOT NULL CHECK(decoder_profile IN ('legacy-v1-1based','legacy-v1-0based')),
    PRIMARY KEY(gateway_id,legacy_group,legacy_sensor)
);
CREATE TABLE IF NOT EXISTS collections (
    collection_id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '', parent_id TEXT REFERENCES collections(collection_id),
    attribution TEXT, location TEXT
);
CREATE TABLE IF NOT EXISTS collection_members (
    collection_id TEXT NOT NULL REFERENCES collections(collection_id) ON DELETE CASCADE,
    sensor_id TEXT NOT NULL REFERENCES sensors(sensor_id),
    PRIMARY KEY(collection_id,sensor_id)
);
CREATE TABLE IF NOT EXISTS sensor_gateways (
    sensor_id TEXT NOT NULL REFERENCES sensors(sensor_id), gateway_id TEXT NOT NULL REFERENCES gateways(gateway_id),
    first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, packet_count INTEGER NOT NULL DEFAULT 1,
    last_rssi REAL,last_snr REAL, PRIMARY KEY(sensor_id,gateway_id)
);
CREATE TABLE IF NOT EXISTS sensor_readings (
    reading_id INTEGER PRIMARY KEY, sensor_id TEXT NOT NULL REFERENCES sensors(sensor_id),
    gateway_id TEXT NOT NULL REFERENCES gateways(gateway_id),
    received_at TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('wind','heartbeat')),
    chime_number INTEGER, temperature REAL NOT NULL, humidity REAL NOT NULL, lux REAL NOT NULL,
    voltage REAL NOT NULL, raw_json TEXT NOT NULL, firmware_version TEXT,
    packet_version INTEGER, decoder_profile TEXT, rssi REAL, snr REAL
);
CREATE INDEX IF NOT EXISTS sensor_history_idx ON sensor_readings(sensor_id,reading_id DESC);
CREATE TABLE IF NOT EXISTS gateway_serendipity (
    event_id INTEGER PRIMARY KEY, gateway_id TEXT NOT NULL REFERENCES gateways(gateway_id),
    received_at TEXT NOT NULL, reason TEXT, rssi REAL, snr REAL
);
CREATE INDEX IF NOT EXISTS serendipity_history_idx ON gateway_serendipity(gateway_id,event_id DESC);
CREATE TABLE IF NOT EXISTS gateway_rejections (
    rejection_id INTEGER PRIMARY KEY, gateway_id TEXT NOT NULL REFERENCES gateways(gateway_id),
    received_at TEXT NOT NULL, code TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS rejection_history_idx ON gateway_rejections(gateway_id,rejection_id DESC);
