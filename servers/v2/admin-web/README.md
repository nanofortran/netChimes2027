# netChimes administrative web service

A private, dependency-free HTTPS web interface for the v2 server's SQLite
registry and retained diagnostics. Runs as a separate process from the
WebSocket musical router. There is no administrative access via the public WSS
endpoint. The two processes share the same private database; WAL readers and the
background writer remain in use. Admin writes can contend for SQLite's writer
lock but live broadcasts do not wait for observation persistence.

## First setup (Linux, Node 24+, service account)

For a systemd installation, run the [server installer](../README.md) instead:
it prompts for a password during first install and preserves existing
credentials on updates. See [operator help](../HELP.md) for service commands.
The instructions below are for manual development setup only.

Run from `servers/v2`. Use the same absolute database path and service-user
ownership as the WSS service. Keep all private files outside the checkout.

```sh
umask 077
mkdir -p "$HOME/.config/netchimes-server/data"
chmod 700 "$HOME/.config/netchimes-server" "$HOME/.config/netchimes-server/data"
export NETCHIMES_DB="$HOME/.config/netchimes-server/data/netchimes.sqlite"
export NETCHIMES_ADMIN_AUTH="$HOME/.config/netchimes-server/admin-auth.json"
npm run admin:setup -- --file "$NETCHIMES_ADMIN_AUTH" --choose
```

Choose and confirm a unique password of at least 15 characters. Both entries
are hidden and require an interactive terminal. Alternatively pass `--generate`
(or omit the mode) to print a randomly generated password once; save it in a
password manager. Only its salted scrypt hash is stored in the private directory.
Initial setup never overwrites an existing file. Do not capture generated
password output in service logs.

### Password recovery

Stop the admin process (not the musical WSS server), then run as the same
service user:

```sh
npm run admin:setup -- --file "$NETCHIMES_ADMIN_AUTH" --reset
```

Enter and confirm a new password; no old password is required. Reset atomically
replaces only the existing valid authentication hash file. Restart the admin
process to load the new password and invalidate all in-memory sessions. The
optional enrollment endpoint is briefly unavailable, but the SQLite database,
gateway credentials and live WSS stream are unchanged. For the installed
systemd service, see [server setup and reset instructions](../README.md).
Passwords are never accepted via command-line values or pipes.

Supply a certificate trusted by your browser and its private key, owned by
the service user (0600). The origin must exactly match the browser address,
including non-default port. The example assumes an appropriate trusted
certificate for the loopback IP, or a private hostname configured instead.

```sh
export NETCHIMES_ADMIN_TLS_CERT="$HOME/.config/netchimes-server/admin-cert.pem"
export NETCHIMES_ADMIN_TLS_KEY="$HOME/.config/netchimes-server/admin-key.pem"
export NETCHIMES_ADMIN_ORIGIN=https://127.0.0.1:8443
export NETCHIMES_ADMIN_HOST=127.0.0.1
export NETCHIMES_ADMIN_PORT=8443
npm run admin:web
```

Open the configured HTTPS origin and sign in. For remote operators, prefer
an SSH tunnel or private VPN with correctly matching hostname, TLS trust and
origin. Do not bypass TLS verification. The administrator listener defaults
to loopback. This version is a single-administrator service; sessions are
in-memory and expire after 30 minutes of inactivity or eight hours total.
Restarting the service signs everyone out. It uses secure HTTP-only cookies,
origin checks, CSRF tokens, rate limits and no third-party frontend assets.
No MFA or multi-user roles yet. Do not make the administrator port public;
complete deployment review and operational testing first.

## Gateway enrollment

Optional: a second HTTPS listener exposes only POST /enroll, not administrator
assets or APIs. Set these variables before starting the admin process:

```sh
export NETCHIMES_ENROLL_PORT=8444
export NETCHIMES_ENROLL_HOST=127.0.0.1
export NETCHIMES_ENROLL_TLS_CERT="$HOME/.config/netchimes-server/enroll-cert.pem"
export NETCHIMES_ENROLL_TLS_KEY="$HOME/.config/netchimes-server/enroll-key.pem"
```

For actual remote enrollment, choose a reachable interface and trusted DNS
certificate, with firewall restrictions as appropriate. This does not change
the WSS endpoint. In Gateways, create an invitation with a label and validity
of 1–168 hours. Copy the one-time token privately to the gateway operator.
Tokens are cryptographically random, stored only as SHA-256 digests, and
cannot be retrieved. Unused invitations can be revoked. A successful
enrollment consumes the token and registers the UUID and key digest atomically.
An exact retry with the same UUID/digest before expiry can recover a lost
acknowledgement; a different gateway cannot reuse it. Existing disabled or
revoked identities cannot be enrolled with a new invitation.

See [gateway provisioning](../../../gateways/v2/README.md) for the CLI.
Manual digest registration remains available. Gateway metadata is private.
Disabling and re-enabling are reversible; revocation is terminal. Key rotation
takes a replacement digest for the same UUID; coordinate the local key update
privately with the operator. Active sessions are invalidated by the server's
existing authorization checks.

## Sensors, collections, diagnostics

- Native sensors have no gateway-specific credentials or registration
  requirement. The first valid observation can be broadcast before database
  registration. Use **Edit Metadata** to change a discovered sensor's display name and private hardware
  revision or firmware metadata. Pre-register a known ID if desired; native
  hexadecimal IDs entered in this form are normalized to lowercase.
- **Delete sensor** (under Edit Metadata) requires confirmation showing the
  sensor name and ID. It removes that sensor's metadata, readings, public
  coordinates, collection memberships, gateway links, firmware history,
  legacy aliases and any private identity-migration snapshot. Gateways and
  collections themselves remain. The operation is audited. A valid native
  packet (including a queued observation) can discover the sensor again as
  unassigned; deletion is not a blacklist. Legacy sensors need a new mapping.
- Legacy packets lacking a globally unique ID require an explicit per-receiver
  alias from numeric group/sensor number to the canonical sensor ID. This is
  identity resolution, not authentication. Aliases cannot silently overwrite
  existing mappings.
- Collections associate sensors with places, creators and installations.
  Edit membership, category, description, parent, location and attribution.
  Delete a leaf collection without deleting sensors or affecting subscriptions.
  Collection metadata is included in the public manifest; don't enter private
  data in those fields.
- Inspect gateway last connection, packet/pong liveness, recent serendipity
  and rejected packet codes; investigate sensor last wind/heartbeat, link
  quality (when reported), retained readings, switch distribution and firmware
  history. Diagnostics reflect persisted data, not all live events.
- The overview includes recent administrative actions. The audit is bounded
  and is not a tamper-resistant operational security log. No automatic
  notification system or configurable retention policy is included.

## Tests and limitations

**Experimental; not production-ready.** The administrative interface and much
of the surrounding v2 infrastructure have not been tested end to end on
physical gateways or against a deployed netChimes network. Browser usability
has not yet been verified. Local tests are not a production readiness claim.

`npm test` in servers/v2 runs store, session and real loopback HTTPS tests
(using OpenSSL for a temporary certificate) alongside the existing server
tests. The admin service has no external dependencies. The existing real
WebSocket integration test still requires ws. Complete browser usability,
actual gateway radio/WSS and TLS deployment testing before public rollout.
No real credentials, certificates or databases are provided.
