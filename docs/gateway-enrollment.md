# Gateway enrollment — v2 implementation supplement

This supplements [Protocol v2.0 Draft 0.4](netChimes-Protocol-v2.0-Draft-0.4.md). It does not change LoRa or WSS event messages.

## Identity and trust

A gateway generates a persistent UUIDv4 and random 256-bit bearer locally. The bearer stays in its private configuration except for authenticated WSS upgrades. A native sensor needs only a globally unique identifying string and a valid packet; it never authenticates against or enrolls with a gateway. A legacy numeric alias is identity resolution, not authentication. The receiving gateway is authenticated by the server.

## Invitation enrollment

Administrator creates an invitation in the separate HTTPS admin interface (1–168 hours, single-use, privately transferred). The optional enrollment-only HTTPS listener accepts:

```
POST /enroll
Content-Type: application/json
```

JSON fields: required `invitation` (43-character base64url token), `gateway_id` (UUIDv4), `key_hash` (64 lowercase hex SHA-256 digest of exact UTF-8 bearer string); optional `name` and `site` (1–256 characters). The gateway client refuses redirects and requires trusted TLS. Never send the original gateway bearer in enrollment or use query-string credentials.

Success HTTP 200 returns `{"gateway_id":"<UUID>","already_enrolled":false}`. The exact UUID/digest retry before invitation expiration returns `already_enrolled:true` if still active; no new identity is created. An expired, revoked or consumed-by-another invitation returns 403; identity conflict returns 409; malformed requests return 400; rate limits return 429. No response returns a password, bearer, invitation or stored digest.

The database stores the invitation digest; registration and token consumption occur in one transaction. Manual enrollment with the UUID/digest remains supported. Disabled and revoked gateway identities cannot obtain a new registration with the same UUID. The WSS router uses its existing status and authorization epoch checks. The public musical stream does not wait for enrollment or diagnostic writes.

See [administrative setup](../servers/v2/admin-web/README.md) and [gateway provisioning](../gateways/v2/README.md).
