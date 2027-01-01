#!/usr/bin/env bash
# Experimental installer for the netChimes v2 server and administrative UI.
set -Eeuo pipefail
umask 022
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
unset NODE_OPTIONS NODE_PATH
ACCOUNT=netchimes-server-v2
APP=/opt/netchimes-server-v2
STATE=/var/lib/netchimes-server-v2
ETC=/etc/netchimes-server-v2
AUTH="$STATE/auth/admin-auth.json"
UNIT_DIR=/etc/systemd/system
SOURCE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
die(){ printf 'netChimes server installer: %s\n' "$*" >&2; exit 1; }
usage(){
    cat <<'HELP'
netChimes v2 server installer (experimental)
    bash install.sh --check  # preflight, no changes
    sudo bash install.sh     # install or update; choose password on first install
    sudo bash install.sh --generate-password  # random password on first install
Installs the event server and administrative HTTPS services.
Prompts for a private admin password on first install; existing credentials
are preserved. Does not create TLS credentials, start/enable services,
alter firewalls, or migrate legacy data. See the README.
HELP
}
check=0
password_mode=--choose
case "${1:-}" in
    --help|-h) [[ $# == 1 ]] || die 'Unexpected arguments.'; usage; exit 0 ;;
    --check) [[ $# == 1 ]] || die 'Unexpected arguments.'; check=1 ;;
    --generate-password) [[ $# == 1 ]] || die 'Unexpected arguments.'; password_mode=--generate ;;
    '') [[ $# == 0 ]] || die 'Unexpected arguments.' ;;
    *) die 'Unknown option; use --help.' ;;
esac
[[ "$(uname -s)" == Linux ]] || die 'Linux is required.'
for cmd in node npm openssl systemctl runuser getent useradd install flock stty; do
    command -v "$cmd" >/dev/null || die "Missing system-wide dependency: $cmd"
done
node -e 'if(Number(process.versions.node.split(".")[0])<24)process.exit(1); require("node:sqlite")' >/dev/null 2>&1 ||
    die 'Node.js 24 or newer with node:sqlite must be installed system-wide (not solely via nvm).'
openssl version >/dev/null || die 'OpenSSL is required for integration tests.'
[[ -d /run/systemd/system ]] || die 'This host is not running systemd.'
# Fixed paths only: never copy secrets, live databases, or local environment files.
files=(
    HELP.md README.md package.json server.mjs admin.mjs hub.mjs network.mjs persistence.mjs
    persistence-worker.mjs protocol.mjs schema.sql store.mjs backup.mjs rollback-db.mjs rollback.sh certbot-deploy-hook.sh
    admin-web/admin-store.mjs admin-web/auth.mjs admin-web/http.mjs
    admin-web/main.mjs admin-web/setup.mjs
    admin-web/public/index.html admin-web/public/app.js admin-web/public/styles.css
    admin-web/test/admin.test.mjs
    test/hub.test.mjs test/network.test.mjs test/persistence.test.mjs
    test/protocol.test.mjs test/store.test.mjs test/backup.test.mjs test/rollback-db.test.mjs
)
units=(netchimes-server-v2.service netchimes-admin-v2.service netchimes-backup-v2.service netchimes-backup-v2.timer)
for f in "${files[@]}" "${units[@]}" server.env.example admin.env.example; do
    [[ -f "$SOURCE/$f" && ! -L "$SOURCE/$f" ]] || die "Incomplete checkout: $f"
done
if ((check)); then
    printf 'Preflight passed. Dependency installation and deployment are not yet validated.\n'
    exit 0
fi
[[ $EUID == 0 ]] || die 'Run sudo bash install.sh.'
BUILD_USER="${SUDO_USER:-}"
[[ -n "$BUILD_USER" && "$BUILD_USER" != root && "$BUILD_USER" != "$ACCOUNT" ]] ||
    die 'Invoke sudo from a normal, non-root login account.'
[[ "$(id -u "$BUILD_USER")" != 0 ]] || die 'Build account must not be root.'
root_dir(){
    local p="$1" mode="$2"
    [[ ! -L "$p" ]] || die "Unsafe directory: $p"
    if [[ -e "$p" ]]; then
        [[ -d "$p" && "$(stat -c %u "$p")" == 0 ]] || die "Unsafe directory: $p"
        local actual; actual="$(stat -c %a "$p")"
        (( (8#$actual & 022) == 0 )) || die "Directory writable by others: $p"
        if [[ "$mode" == 0700 && "$actual" != 700 ]]; then die "Directory must be mode 0700: $p"; fi
    else
        install -d -o root -g root -m "$mode" "$p"
    fi
}
root_dir "$APP" 0755
root_dir "$APP/releases" 0755
root_dir "$APP/rollback" 0700
root_dir "$ETC" 0700
root_dir /var/backups/netchimes-server-v2 0700
exec 9>"$APP/.install.lock"
flock -n 9 || die 'Another installation is in progress.'
[[ ! -e "$APP/current" || -L "$APP/current" ]] || die 'Existing current path is not a symlink.'
prior=
if [[ -L "$APP/current" ]]; then
    prior="$(readlink -e -- "$APP/current")" || die 'Current release target is missing.'
    [[ "$(dirname -- "$prior")" == "$APP/releases" && -d "$prior" && -f "$prior/server.mjs" ]] || die 'Current target is not an installed release.'
    root_dir "$prior" 0755
    if systemctl is-active --quiet netchimes-query-v2.service; then die "Stop netchimes-query-v2.service before a live database upgrade."; fi
    for unit in netchimes-server-v2.service netchimes-admin-v2.service; do
        state="$(systemctl show --property=ActiveState --value "$unit")"
        [[ "$state" == inactive || "$state" == failed ]] || die "Stop both server/admin services before updating: $unit"
    done
fi
# Refuse to overwrite a different pre-existing service.
for unit in "${units[@]}"; do
    expected="$(grep '^Description=' "$SOURCE/$unit")"
    dest="$UNIT_DIR/$unit"
    if [[ -e "$dest" || -L "$dest" ]]; then
        [[ -f "$dest" && ! -L "$dest" ]] || die "Unsafe existing service: $unit"
        grep -Fxq "$expected" "$dest" || die "Existing service is unrelated: $unit"
    fi
done
if ! getent passwd "$ACCOUNT" >/dev/null; then
    useradd --system --user-group --home-dir "$STATE" --no-create-home --shell /usr/sbin/nologin "$ACCOUNT"
fi
[[ "$(id -u "$ACCOUNT")" != 0 && "$(id -gn "$ACCOUNT")" == "$ACCOUNT" ]] || die 'Existing service account not suitable.'
private_dir(){
    local p="$1"
    [[ ! -L "$p" ]] || die "Unsafe private directory: $p"
    if [[ -e "$p" ]]; then
        [[ -d "$p" && "$(stat -c %u "$p")" == "$(id -u "$ACCOUNT")" && "$(stat -c %a "$p")" == 700 ]] ||
            die "Existing directory must be service-owned and mode 0700: $p"
    else
        install -d -o "$ACCOUNT" -g "$ACCOUNT" -m 0700 "$p"
    fi
}
# The service user owns state. Refuse existing unsafe paths; never chmod/chown
# a populated database, authentication file or existing TLS credentials.
private_dir "$STATE"
private_dir "$STATE/data"
private_dir "$STATE/tls"
private_dir "$STATE/auth"
# Existing environment files are preserved, including all operator settings.
for name in server admin; do
    dest="$ETC/$name.env"
    if [[ -e "$dest" || -L "$dest" ]]; then
        [[ -f "$dest" && ! -L "$dest" && "$(stat -c %u "$dest")" == 0 && "$(stat -c %a "$dest")" == 600 ]] ||
            die "Existing environment file must be root-owned and mode 0600: $dest"
    else
        install -o root -g root -m 0600 "$SOURCE/$name.env.example" "$dest"
    fi
done
# Respect a customized admin auth location: never source or interpret an
# operator's systemd environment file as shell code. Only the exact default
# single assignment is managed automatically.
default_auth_path(){
    [[ "$(grep -Ec '^[[:space:]]*NETCHIMES_ADMIN_AUTH[[:space:]]*=' "$ETC/admin.env" || true)" == 1 ]] &&
        grep -Fxq "NETCHIMES_ADMIN_AUTH=$AUTH" "$ETC/admin.env"
}
need_password_terminal(){
    if [[ ! -t 0 || ! -t 1 || ! -t 2 ]]; then
        die 'Initial admin password setup requires a private interactive terminal. Re-run sudo bash install.sh from a terminal.'
    fi
}
# Fail before building on a noninteractive first install.
if default_auth_path && [[ ! -e "$AUTH" && ! -L "$AUTH" ]]; then
    need_password_terminal
fi
configure_admin_password(){
    if ! default_auth_path; then
        printf 'Custom admin authentication path detected; leaving it unchanged. Verify its configuration before starting the admin service.\n'
        return
    fi
    if [[ -e "$AUTH" || -L "$AUTH" ]]; then
        # Read/validate only, under the same UID used by the admin service.
        # Never echo the password hash or overwrite an invalid file.
        runuser -u "$ACCOUNT" -- node --input-type=module -e '
            const {loadAuth}=await import(process.argv[1]);
            loadAuth(process.argv[2]);
        ' -- "$stage/admin-web/auth.mjs" "$AUTH" >/dev/null 2>&1 ||
            die 'Existing admin authentication file is invalid or unsafe. Recover it explicitly; it has not been overwritten.'
        printf 'Existing administrator credentials verified and preserved.\n'
        return
    fi
    need_password_terminal
    printf '\nFirst-time administrator password setup. Use a unique password of at least 15 characters.\n'
    # All interaction occurs inside setup.mjs as the service user. The
    # password is never an installer argument, environment variable or file.
    # No command substitution or redirection: generated output is shown
    # once, and chosen passwords are not echoed.
    runuser -u "$ACCOUNT" -- node "$stage/admin-web/setup.mjs" --file "$AUTH" "$password_mode" ||
        die 'Administrator setup did not complete. Re-run the installer to try again.'
}
stage="$(mktemp -d "$APP/releases/release.XXXXXXXX")"
published=0
cleanup(){
    local rc=$?
    if ((published==0)); then rm -rf -- "$stage"; fi
    rm -f -- "$APP/.current.$$"
    if ((rc!=0)); then printf 'Installation failed. Existing database, authentication files and running services were not deliberately modified.\n' >&2; fi
}
trap cleanup EXIT
for f in "${files[@]}"; do
    install -D -m 0644 "$SOURCE/$f" "$stage/$f"
done
if [[ -f "$SOURCE/package-lock.json" && ! -L "$SOURCE/package-lock.json" ]]; then
    install -m 0644 "$SOURCE/package-lock.json" "$stage/package-lock.json"
fi
chown -hR "$BUILD_USER:$(id -gn "$BUILD_USER")" "$stage"
printf 'Installing dependencies and running tests as %s (not root)…\n' "$BUILD_USER"
runuser -u "$BUILD_USER" -- env HOME="$stage" npm_config_cache="$stage/.npm-cache" bash -c '
    set -e
    cd "$1"
    if [[ -f package-lock.json ]]; then npm ci --omit=dev --no-audit --no-fund
    else npm install --omit=dev --no-audit --no-fund; fi
    # Ensure the real WSS integration test cannot skip due to a missing library.
    node --input-type=module -e "import {WebSocketServer} from '\''ws'\''; if(!WebSocketServer)process.exit(1)"
    openssl version >/dev/null
    npm test
' bash "$stage"
rm -rf -- "$stage/.npm-cache"
chown -hR root:root "$stage"
chmod -R go-w "$stage"
chmod 0755 "$stage"
# Complete initial authentication before selecting the new release.
configure_admin_password
# Save an exact matching pre-upgrade database before selecting new code.
# An upgrade with customized paths must be recovered/planned explicitly.
if [[ -n "$prior" ]]; then
    db="$STATE/data/netchimes.sqlite"
    for env in "$ETC/server.env" "$ETC/admin.env"; do
        [[ "$(grep -Ec '^[[:space:]]*NETCHIMES_DB[[:space:]]*=' "$env" || true)" == 1 ]] &&
            grep -Fxq "NETCHIMES_DB=$db" "$env" || die 'Non-default DB configuration; plan a manual database-safe upgrade.'
    done
    if systemctl is-active --quiet netchimes-query-v2.service; then die "Stop netchimes-query-v2.service before a live database upgrade."; fi
    for unit in netchimes-server-v2.service netchimes-admin-v2.service; do
        state="$(systemctl show --property=ActiveState --value "$unit")"
        [[ "$state" == inactive || "$state" == failed ]] || die "Stop both server/admin services before taking the backup: $unit"
    done
    record="$APP/rollback/$(basename -- "$stage")"
    install -d -o root -g root -m 0700 "$record"
    snapshot="$(node "$stage/rollback-db.mjs" snapshot "$db" "$record")" || die 'Pre-upgrade database backup failed; current release unchanged.'
    (umask 077; printf '%s\n' "$prior" > "$record/prior-release"; printf '%s\n' "$snapshot" > "$record/snapshot")
    printf 'Protected pre-upgrade snapshot: %s\n' "$snapshot"
fi
for unit in "${units[@]}"; do
    install -o root -g root -m 0644 "$SOURCE/$unit" "$UNIT_DIR/$unit"
done
systemctl daemon-reload
ln -s -- "$stage" "$APP/.current.$$"
mv -Tf -- "$APP/.current.$$" "$APP/current"
published=1
printf '\nnetChimes v2 services installed, but not started or enabled.\n'
printf 'Release: %s\nConfiguration: %s/{server,admin}.env\nPrivate state: %s\n' "$stage" "$ETC" "$STATE"
printf 'Next: supply trusted TLS certificate/key files; review bindings and start each service explicitly.\n'
if [[ -n "$prior" ]]; then printf 'Rollback (includes database): sudo bash %s/current/rollback.sh --restore-database\n' "$APP"; fi
printf 'Operator help: %s/current/HELP.md\n' "$APP"
printf 'Optional daily backup timer installed but not enabled; see HELP.md.\n'
