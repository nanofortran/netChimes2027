#!/usr/bin/env bash
# Certbot deploy hook for the default netChimes v2 TLS paths.
# Invoke from a root-owned Certbot wrapper with the exact DNS/cert name.
set -Eeuo pipefail
umask 077
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
export LC_ALL=C
die(){ printf 'netChimes TLS deployment: %s\n' "$*" >&2; exit 1; }
[[ $EUID == 0 && $# == 1 ]] || die 'Root and certificate DNS name required.'
domain="$1"
[[ "$domain" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*[A-Za-z0-9]$ && "$domain" != *..* ]] || die 'Invalid DNS name.'
lineage="/etc/letsencrypt/live/$domain"
# Other Certbot renewals must not affect netChimes.
[[ "${RENEWED_LINEAGE:-}" == "$lineage" ]] || exit 0
[[ " ${RENEWED_DOMAINS:-} " == *" $domain "* ]] || die 'Renewed certificate does not include configured DNS name.'
ACCOUNT=netchimes-server-v2
TLS=/var/lib/netchimes-server-v2/tls
ETC=/etc/netchimes-server-v2
[[ -d "$TLS" && ! -L "$TLS" && ! -L /var/lib/netchimes-server-v2 ]] || die 'Unsafe TLS directory.'
[[ "$(stat -c %u "$TLS")" == "$(id -u "$ACCOUNT")" && "$(stat -c %a "$TLS")" == 700 ]] || die 'Unsafe TLS ownership or permissions.'
setting(){
    local file="$1" key="$2" value="$3"
    [[ -f "$file" && ! -L "$file" && "$(stat -c %u "$file")" == 0 && "$(stat -c %a "$file")" == 600 ]] || die 'Unsafe environment file.'
    [[ "$(grep -Ec "^[[:space:]]*$key[[:space:]]*=" "$file" || true)" == 1 ]] &&
        grep -Fxq "$key=$value" "$file" || die "Custom $key; configure its renewal separately."
}
setting "$ETC/server.env" NETCHIMES_TLS_CERT "$TLS/server-cert.pem"
setting "$ETC/server.env" NETCHIMES_TLS_KEY "$TLS/server-key.pem"
setting "$ETC/admin.env" NETCHIMES_ADMIN_TLS_CERT "$TLS/admin-cert.pem"
setting "$ETC/admin.env" NETCHIMES_ADMIN_TLS_KEY "$TLS/admin-key.pem"
# This hook manages the server/admin copies only. An optional enrollment
# service with a distinct certificate needs its own renewal procedure.
if grep -Eq '^[[:space:]]*NETCHIMES_ENROLL_PORT[[:space:]]*=' "$ETC/admin.env"; then
    die 'Enrollment configured; review its certificate paths before using this hook.'
fi
cert="$lineage/fullchain.pem"
key="$lineage/privkey.pem"
[[ -s "$cert" && -s "$key" ]] || die 'Renewed certificate or key missing.'
openssl x509 -in "$cert" -checkend 86400 -noout >/dev/null || die 'Certificate expired or near expiry.'
openssl verify -CApath /etc/ssl/certs -untrusted "$cert" -verify_hostname "$domain" "$cert" >/dev/null ||
    die 'Certificate chain or hostname could not be verified.'
cert_pub="$(openssl x509 -in "$cert" -pubkey -noout)"
key_pub="$(openssl pkey -in "$key" -pubout)"
[[ -n "$cert_pub" && "$cert_pub" == "$key_pub" ]] || die 'Certificate and private key do not match.'
# Only one deployment at a time. The lock is in root-owned config.
exec 9>"$ETC/.tls-renew.lock"
flock -n 9 || die 'TLS deployment already in progress.'
stage="$(mktemp -d "$TLS/.renew.XXXXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
names=(server-cert.pem server-key.pem admin-cert.pem admin-key.pem)
for name in "${names[@]}"; do
    [[ -f "$TLS/$name" && ! -L "$TLS/$name" ]] || die 'Existing TLS copy missing or unsafe.'
    install -o "$ACCOUNT" -g "$ACCOUNT" -m 0600 "$TLS/$name" "$stage/old-$name"
done
for role in server admin; do
    install -o "$ACCOUNT" -g "$ACCOUNT" -m 0600 "$cert" "$stage/$role-cert.pem"
    install -o "$ACCOUNT" -g "$ACCOUNT" -m 0600 "$key" "$stage/$role-key.pem"
done
# Stage all files before replacing the copies. Running processes keep their
# existing TLS context until restart. Restore old copies on a failed move.
for name in "${names[@]}"; do
    if ! mv -Tf -- "$stage/$name" "$TLS/$name"; then
        for old in "${names[@]}"; do
            if ! mv -Tf -- "$stage/old-$old" "$TLS/$old"; then
                trap - EXIT
                die 'Rollback incomplete. Keep the private staging directory and contact the operator.'
            fi
        done
        die 'TLS replacement failed; original copies restored.'
    fi
done
systemctl try-restart netchimes-server-v2.service netchimes-admin-v2.service
if systemctl is-active --quiet netchimes-query-v2.service; then
    systemctl try-restart netchimes-query-v2.service
fi
printf 'netChimes TLS deployment completed; active services reloaded by restart.\n'
