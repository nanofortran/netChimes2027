# netChimes v2 — server operator help

**Experimental software.** This is a bench-test guide, not a validated
production deployment procedure. The v2 services are separate from the
legacy server. Do not expose them publicly or replace the working legacy
service until testing is complete. All example addresses and file paths
must be adapted to your environment. No actual credentials are included.

## Install or update

Requirements: Linux with systemd, system-wide Node.js 24+ with node:sqlite,
npm, Git, OpenSSL, stty, a normal sudo-capable login account and a private
interactive terminal for first-time password setup.

From the repository root:

```sh
cd servers/v2
bash install.sh --check
sudo bash install.sh
```

On first installation, enter and confirm your administrator password (at least
15 characters). Neither input is echoed or passed to the shell. To generate
a random password instead, run `sudo bash install.sh --generate-password`
and save the one-time output securely. The installer stores a salted scrypt
hash only. Existing valid credentials are preserved without prompting;
an unsafe or invalid default auth file aborts the install. A customized
authentication path in admin.env is left to the operator.

The installer does not issue TLS certificates, open the firewall, start
services, or migrate legacy data. Before starting, configure trusted TLS
files and listener addresses using the [server README](README.md)
(in the source checkout: servers/v2/README.md).

Upgrade: pull the latest repository, run `sudo bash install.sh` from
servers/v2, then restart both v2 services in a maintenance window. Back up
private state beforehand. A failed dependency installation or automated
test prevents selection of a new code release.

## Service commands

| Task | Command |
| --- | --- |
| Start WSS router | `sudo systemctl start netchimes-server-v2` |
| Start private admin | `sudo systemctl start netchimes-admin-v2` |
| Check status | `sudo systemctl status netchimes-server-v2 netchimes-admin-v2` |
| Live WSS logs | `sudo journalctl -u netchimes-server-v2 -f` |
| Live admin logs | `sudo journalctl -u netchimes-admin-v2 -f` |
| Recent logs | `sudo journalctl -u netchimes-server-v2 -n 100 --no-pager` |
| Restart after update | `sudo systemctl restart netchimes-server-v2 netchimes-admin-v2` |
| Enable at boot (after bench testing) | `sudo systemctl enable netchimes-server-v2 netchimes-admin-v2` |
| Stop and disable v2 | `sudo systemctl disable --now netchimes-admin-v2 netchimes-server-v2` |

Both services run as the non-root netchimes-server-v2 account and share
SQLite. They restart on failure. Stopping the admin interface does not stop
the musical WebSocket server, but does temporarily stop remote enrollment
if the optional enrollment listener is enabled.

## Configuration and private files

- /etc/netchimes-server-v2/server.env — WSS host, port, TLS settings.
- /etc/netchimes-server-v2/admin.env — HTTPS origin, host, port, TLS,
  authentication path and optional enrollment listener.
- /var/lib/netchimes-server-v2/data/netchimes.sqlite — persistent registry
  and best-effort retained history.
- /var/lib/netchimes-server-v2/auth/admin-auth.json — salted password hash.
- /var/lib/netchimes-server-v2/tls/ — operator-supplied certificate chains
  and private keys.
- /opt/netchimes-server-v2/current — selected application release.

Use sudoedit for environment files, not the Git checkout. TLS keys must be
regular files owned by the service account with mode 0600. The database and
its directory must be private and service-owned. Do not copy private files
into Git, post their contents in chat, or pass passwords as arguments.

Defaults: WSS 127.0.0.1:7778, admin HTTPS 127.0.0.1:8443, optional enrollment
listener disabled (example port 8444). A remote Pi needs a reachable staging
WSS address and a matching trusted TLS certificate. Keep admin loopback or
private and use a matching HTTPS origin; do not bypass TLS validation.

## Reset a forgotten administrator password

From a private terminal on the server, with sudo access:

```sh
sudo systemctl stop netchimes-admin-v2
sudo -u netchimes-server-v2 /usr/bin/env node \
  /opt/netchimes-server-v2/current/admin-web/setup.mjs \
  --file /var/lib/netchimes-server-v2/auth/admin-auth.json --reset
sudo systemctl start netchimes-admin-v2
```

If admin.env uses a different authentication file, use that exact private
path instead. Enter and confirm a new password; no old password is required.
If entry or confirmation fails, retry or resume the service with the
previous credentials. Reset replaces the existing valid hash atomically,
not the SQLite database, gateway credentials, sensors, or collections.
Restarting admin invalidates existing admin sessions. If the hash file
is missing or invalid, investigate rather than deleting private state.

## Gateway enrollment

The native sensors do not enroll or authenticate with individual gateways.
Each Pi creates and retains its own persistent gateway UUID and private key.
The server authenticates the gateway. For a bench test, register its UUID
and key digest in the admin Gateways → Manual registration form.

Alternatively, enable the separate HTTPS enrollment listener (see server
README), create a single-use invitation in the admin interface, and use
the gateway's enrollment utility with that invitation. Transfer the token
privately and never paste it into logs or commit it to Git.

Local server CLI, listing registered gateways:

```sh
sudo -u netchimes-server-v2 env \
  NETCHIMES_DB=/var/lib/netchimes-server-v2/data/netchimes.sqlite \
  /usr/bin/env node /opt/netchimes-server-v2/current/admin.mjs gateway-list
```

Use `--help` instead of `gateway-list` for additional commands. For a manual
registration use `gateway-register --file - --name "Test Pi"` and provide
the gateway UUID/digest JSON record on stdin; never provide the bearer key.

## Set a sensor's public map location

Open **Sensors → Edit Metadata**, enter both latitude and longitude in
decimal degrees, and save. Use a location approved for public display
(e.g., approximate Buffalo coordinates 42.8864, -78.8784). Both blank
removes the location; the unique sensor ID, history and gateway links
remain unchanged. The public manifest updates automatically. The latest
netchimes.org v2 website draws wind pulses at the sensor's assigned
location; unlocated sensors remain audible but do not get a false map
position. The firmware and gateway require no changes.

The upgrade creates an additive SQLite location table on startup. Back
up the existing private database with both v2 services stopped, then
restart both after installing the updated release.

## Sensor identity repair and removal

The supported database already keys sensors by their full unique ID, not
by their display name or receiving gateway. Native IDs are canonical
`nrf52840:<16 lowercase hexadecimal digits>`. Exact duplicate keys cannot
exist in the standard schema. If the dashboard appears to show two copies,
inspect the actual stored bytes before assuming they are identical:

```sh
sudo -u netchimes-server-v2 sqlite3 -readonly /var/lib/netchimes-server-v2/data/netchimes.sqlite \
  "PRAGMA user_version; PRAGMA table_info(sensors); SELECT quote(sensor_id),hex(sensor_id),name,last_seen FROM sensors ORDER BY sensor_id;"
```

Use the actual configured database path if different. This is a read-only
query, requiring the SQLite CLI; it returns no gateway credentials. Compare
the results with the dashboard and verify the event and admin services use
the same database. If exact duplicate IDs exist or the table lacks its
expected primary key, do not attempt an ad hoc deletion or upgrade;
preserve the database and investigate the schema.

For supported schema versions 0/1, the first writable store startup
performs a single transactional migration to version 2. Equivalent native
IDs differing by case or surrounding whitespace are consolidated. Other
namespaces remain case-sensitive; the migration never assumes that an
unrelated legacy alias or different hardware ID is the same device.
A named record takes priority over the generated unassigned name; ties
prefer canonical spelling, then binary ID order. Non-null metadata is
retained in priority order (coordinates stay paired); the earliest first
seen, latest activity, cumulative counts and union of collection memberships
are retained. The latest 100 observations by receipt time remain live;
all original rows and dependent records for changed identity groups
(including conflicting metadata and older readings) are preserved as JSON
in the private `sensor_identity_archive` table, not the public manifest.
Legacy mappings, firmware history and gateway links are remapped.
The migration is idempotent and rolls back on error. A missing primary key,
invalid stored identity, or foreign-key failure blocks migration rather
than guessing at data repair.

Upgrade procedure:

1. Stop both `netchimes-server-v2.service` and `netchimes-admin-v2.service`.
2. Optionally run the installed `netchimes-backup-v2.service` for an
   additional full backup of private configuration and credentials.
3. Run `sudo bash install.sh`. On an existing installation it verifies
   both services are stopped and saves an integrity-checked, private
   SQLite snapshot paired with the previous release in
   `/opt/netchimes-server-v2/rollback/<new-release>/`. This snapshot is
   outside the daily backup rotation and is retained. The automated
   snapshot/rollback supports the default DB path in both environment
   files; a customized path requires a separately planned manual upgrade.
4. Start both services. Check both journals, refresh the admin dashboard,
   verify the named sensor, history and memberships, and confirm wind and
   heartbeat events persist.

To revert the installed server and the matching pre-upgrade database:

```sh
sudo bash /opt/netchimes-server-v2/current/rollback.sh --restore-database
```

This explicitly restores the older database schema and previous release.
The script stops both services and the backup job, saves a separate
private recovery snapshot of the database being displaced, and switches
the release only after restoring and checking the pre-upgrade database.
It starts both services again and resumes the backup timer if it had
been active. Changes since the upgrade (including observations, deletions,
metadata and enrollment changes) are not in the restored active database;
they remain in the recovery snapshot. Authentication files, TLS and
environment settings are not reverted. Check both service journals.
If rollback fails, inspect the message and retained snapshots before
restarting anything. The Git branch
`rollback/pre-server-identity-2027-01-01` also preserves the prior source
revision (including the mixed-CRC update); checking it out alone does not
reverse an SQLite migration.

To intentionally remove a sensor, select **Sensors → Edit Metadata →
Delete sensor** and confirm its ID and name. Associated metadata,
readings, firmware history, gateway links, legacy mappings, memberships
and migration archive are removed from the active database, with an
administrator audit entry. Existing backups are unaffected. Collections
and gateways remain. An active native sensor can immediately reappear
as unassigned when it next sends a valid wind or heartbeat observation
(or an accepted observation is still queued); power it off first if
you want its listing to remain absent. Legacy sensors need a new mapping
before future packets can be resolved.

## First bench test and troubleshooting

1. Verify node and npm versions, then run the installer/preflight.
2. Confirm the WSS and admin ports are unused before starting v2. Check
   configuration, TLS trust and service status; retain the legacy endpoint.
3. Sign in to the private HTTPS admin interface. Register the test gateway.
4. Start the Pi gateway using the staged WSS URL, check gateway and server
   logs, and confirm a wind event and heartbeat are received by a listener.
5. Verify gateway diagnostics and sensor metadata. Confirm that live delivery
   does not await database writes; persisted history may lag.
6. Test disconnection/reconnection, restart and reboot behavior; verify the
   same gateway identity and database survive.
7. If a service fails to start, read its journal, verify the configured file
   paths and ownership, check listener port collisions and TLS hostname
   match. Do not run services as root or disable TLS. If moving back to the
   legacy service, stop both v2 units without deleting the state.

Back up SQLite consistently (use a SQLite backup or stop both services
before taking a file backup); preserve the private TLS/auth and environment
files separately. A code rollback does not reverse a database migration.

No live deployment, hardware integration, sustained load or end-to-end
latency testing has yet established production readiness.

## Public-launch hardening and operations

Do not open a new port or enable a service until the staged tests pass.
The operator still controls all firewall rules and service enablement.

- Anonymous clients can request the manifest and subscribe only. Valid
  gateway credentials are still required for publishing. LoRa sensor IDs
  are identifiers, not cryptographic proof of authenticity.
- The WSS process reserves 64 of 512 application connection slots for
  gateways, limits anonymous listeners to 32 connections per source IP,
  and separately throttles anonymous and gateway-header upgrade attempts.
  A gateway can replace its own connection at full capacity.
- Override all three limits in server.env if needed:
  `NETCHIMES_MAX_CONNECTIONS=512`, `NETCHIMES_GATEWAY_RESERVE=64`,
  `NETCHIMES_LISTENERS_PER_IP=32`. The anonymous total is at most
  max minus reserve. Gateways can also use otherwise vacant slots.
  Limits apply to the directly connected peer, not forwarded headers;
  review them before deploying a reverse proxy (or for large shared NATs).
  Rate limits and a bounded transport pool are not DDoS protection.
- The administrative HTTPS listener now refuses non-loopback bindings.
  Keep `NETCHIMES_ADMIN_HOST=127.0.0.1` (or `::1`) and use the
  SSH tunnel. Leave optional enrollment disabled when not needed.
- Every minute the event server logs aggregate `network_status` and
  `persistence_status`. It does not dump peer addresses or credentials.

```sh
sudo ss -ltnp | grep -E ':(7777|7778|8443|8444)\b'
sudo ufw status numbered
sudo journalctl -u netchimes-server-v2 -n 50 --no-pager
```

### Private automated backups

The installer adds a disabled daily backup timer. After installing, verify
that server.env and admin.env both refer to the same SQLite database.
Test the backup explicitly before enabling its timer:

```sh
sudo systemctl start netchimes-backup-v2.service
sudo journalctl -u netchimes-backup-v2.service -n 20 --no-pager
sudo ls -ld /var/backups/netchimes-server-v2/backup-*
sudo systemctl enable --now netchimes-backup-v2.timer
sudo systemctl list-timers netchimes-backup-v2.timer
```

The timer takes an online SQLite snapshot, checks database integrity, copies
the root environment files, admin authentication file and configured TLS
certificate/key files, and retains the 14 latest completed generations.
Backup directories are 0700 and files 0600, owned by root. The optional
enrollment certificate is included if enabled. Private material must
never be committed to Git. These are on-host backups: keep an encrypted
off-host copy and periodically test restoration separately. On restoration,
do not overwrite a live database; stop both netChimes services and verify
ownership/permissions before starting them again. Gateway identity files
remain on their respective Pis and require separate secure backups.

### Certificate renewal

Certbot renewal alone does not refresh copied TLS files in these services.
The installer includes an **optional** deploy helper. It is designed for
the default server-cert.pem/server-key.pem and admin-cert.pem/admin-key.pem
paths and one trusted certificate covering both listeners. It refuses
custom paths or an enabled enrollment listener rather than guessing.

First check both environment files use the default paths, the certificate
name is correct, and `sudo certbot renew --dry-run` succeeds. In a
maintenance window create a root-owned executable wrapper using
`sudoedit /etc/letsencrypt/renewal-hooks/deploy/netchimes-v2`:

```bash
#!/bin/sh
exec /bin/bash /opt/netchimes-server-v2/current/certbot-deploy-hook.sh mediatedspaces.net
```

Substitute the actual DNS/certificate name if different. Then:

```sh
sudo chown root:root /etc/letsencrypt/renewal-hooks/deploy/netchimes-v2
sudo chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/netchimes-v2
```

The hook acts only on a matching successfully issued certificate, validates
the trusted chain, hostname, expiry and key match, stages service-owned
0600 copies and restarts only active netChimes services. A restart briefly
interrupts the stream and clears admin sessions. Test the hook deliberately
with the current valid certificate in a maintenance window; ordinary
Certbot dry runs do not exercise deployment by default. Do not change
certificate permissions in /etc/letsencrypt or disable TLS validation.

### Public access

After backing up, upgrading, restarting, and checking that gateway and
listener tests succeed, enable the existing server services for reboot:

```sh
sudo systemctl enable netchimes-server-v2 netchimes-admin-v2
```

On each Pi enable its gateway service when tested. Verify independently
that admin port 8443 and optional enrollment port 8444 are not externally
reachable. After the staged release is verified, the operator may open
only the v2 public TLS WebSocket port:

```sh
sudo ufw allow 7778/tcp
sudo ufw status numbered
```

Do not alter SSH or unrelated website/legacy firewall rules blindly.
Test public listening from a cellular connection or other independent
network without the bench-test hosts-file override; test anonymous
publishing rejection, invalid keys, gateway reconnection, and service
recovery before announcing the launch. To pause a public launch, remove
the public allow rule and restore the previous trusted-source allow rule
if needed. Keep the admin listener private throughout.

### Public site reading popup

The public website's marker hover/tap requests the latest persisted
observation via the existing public WebSocket connection. Upgrade the
server release, restart the v2 services, then deploy the updated static
website. No extra ports, database schema updates, gateway updates, or
administrator access are needed. The response has only public sensor
fields and cannot trigger an artificial chime; live events still take
priority over asynchronous database writes.
