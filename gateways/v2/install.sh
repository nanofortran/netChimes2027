#!/usr/bin/env bash
# Experimental installer for Debian-based Raspberry Pi OS with systemd.
set -Eeuo pipefail
umask 022
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
SERVICE=netchimes-gateway
APP=/opt/netchimes-gateway
STATE=/var/lib/netchimes-gateway
CONFIG="$STATE/gateway.local.json"
UNIT=/etc/systemd/system/netchimes-gateway.service
SOURCE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
url= frequency= check=0
die(){ printf 'netChimes installer: %s\n' "$*" >&2; exit 1; }
usage(){
    cat <<'HELP'
netChimes v2 gateway installer (experimental)
First install:
    sudo bash install.sh --url wss://YOUR_V2_SERVER:7778 --frequency 915
Upgrade / reinstall (keeps identity and configuration):
    sudo bash install.sh
Preflight only (no changes):
    bash install.sh --check
Enable the service only after its gateway identity has been enrolled:
    sudo systemctl enable --now netchimes-gateway.service
Installed operator help: less /opt/netchimes-gateway/current/HELP.md
HELP
}
while (($#)); do
    case "$1" in
        --help|-h) usage; exit 0 ;;
        --check) check=1; shift ;;
        --url) (($#>=2)) || die '--url requires a value'; [[ -z "$url" ]] || die 'Repeated --url'; url="$2"; shift 2 ;;
        --frequency) (($#>=2)) || die '--frequency requires a value'; [[ -z "$frequency" ]] || die 'Repeated --frequency'; frequency="$2"; shift 2 ;;
        *) die 'Unknown option; use --help.' ;;
    esac
done
if ((check)) && [[ -n "$url$frequency" ]]; then die '--check does not accept provisioning arguments.'; fi
if [[ -n "$url" || -n "$frequency" ]]; then
    [[ -n "$url" && -n "$frequency" ]] || die 'Provide both --url and --frequency.'
fi
[[ "$(uname -s)" == Linux ]] || die 'Linux is required.'
for cmd in node npm systemctl runuser getent useradd usermod install flock; do
    command -v "$cmd" >/dev/null || die "Missing system-wide dependency: $cmd"
done
node -e 'if (Number(process.versions.node.split(".")[0])<22) process.exit(1)' || die 'Node.js 22 or newer must be installed system-wide (not only through nvm).'
[[ -d /run/systemd/system ]] || die 'This machine is not running systemd.'
for f in HELP.md README.md package.json gateway.mjs config.mjs provision.mjs enroll.mjs enrollment.mjs radio.mjs packets.mjs transport.mjs rollback.sh netchimes-gateway.service; do
    [[ -f "$SOURCE/$f" && ! -L "$SOURCE/$f" ]] || die "Incomplete checkout: $f"
done
[[ -d "$SOURCE/test" && ! -L "$SOURCE/test" ]] || die 'Missing gateway tests.'
for f in package.json rfm9x.js rx-status.js rx-loop.js README.md LICENSE; do
    [[ -f "$SOURCE/vendor/rfm9x/$f" && ! -L "$SOURCE/vendor/rfm9x/$f" ]] || die "Missing vendored driver: $f"
done
if ! compgen -G '/dev/spidev*' >/dev/null; then
    printf 'Warning: no SPI device found. Enable SPI in raspi-config and reboot before starting.\n' >&2
fi
for grp in gpio spi; do
    getent group "$grp" >/dev/null || printf 'Warning: OS group %s does not exist; verify hardware access.\n' "$grp" >&2
done
if ((check)); then printf 'Preflight passed (radio access and native driver build still untested).\n'; exit 0; fi
[[ $EUID == 0 ]] || die 'Run installation with sudo bash install.sh.'
BUILD_USER="${SUDO_USER:-}"
[[ -n "$BUILD_USER" && "$BUILD_USER" != root && "$BUILD_USER" != "$SERVICE" ]] || die 'Invoke sudo from a normal, non-root login account.'
[[ "$(id -u "$BUILD_USER")" != 0 ]] || die 'Build account must not be root.'
if [[ -e "$CONFIG" || -L "$CONFIG" ]]; then
    [[ -z "$url$frequency" ]] || die 'Configuration already exists. Re-run with no provisioning arguments to preserve identity.'
else
    [[ -n "$url" && -n "$frequency" ]] || die 'First install requires --url and --frequency.'
    # Check the provisioning arguments before creating files or installing dependencies.
    node --input-type=module -e '
        const [raw,freq]=process.argv.slice(1);
        try {
            const u=new URL(raw);
            if(u.protocol!=="wss:"||u.username||u.password||u.search||u.hash||
                u.pathname!=="/"||!Number.isFinite(Number(freq))||Number(freq)<=0) process.exit(1);
        } catch {process.exit(1)}
    ' -- "$url" "$frequency" || die 'Use a WSS root URL without credentials, query or fragment and a positive MHz frequency.'
fi
# Never follow symlinks or adopt a directory writable by other users.
root_dir(){
    local p="$1"
    [[ ! -L "$p" ]] || die "Unsafe installation directory: $p"
    if [[ -e "$p" ]]; then
        [[ -d "$p" && "$(stat -c %u "$p")" == 0 ]] || die "Unsafe installation directory: $p"
        local mode; mode="$(stat -c %a "$p")"
        (( (8#$mode & 022) == 0 )) || die "Installation directory is writable by others: $p"
    else
        install -d -o root -g root -m 0755 "$p"
    fi
}
root_dir "$APP"
root_dir "$APP/releases"
exec 9>"$APP/.install.lock"
flock -n 9 || die 'Another installation is in progress.'
# Recheck after taking the installation lock.
if [[ -e "$CONFIG" || -L "$CONFIG" ]]; then
    [[ -z "$url$frequency" ]] || die 'Configuration now exists. Re-run without provisioning arguments.'
else
    [[ -n "$url" && -n "$frequency" ]] || die 'Missing initial provisioning arguments.'
fi
# Refuse to overwrite a unit owned by a different installation.
if [[ -e "$UNIT" || -L "$UNIT" ]]; then
    [[ -f "$UNIT" && ! -L "$UNIT" ]] || die 'Existing service unit is not a regular file.'
    grep -Fxq 'Description=netChimes v2 LoRa gateway' "$UNIT" || die 'Existing unit is not the netChimes v2 service.'
fi
if ! getent passwd "$SERVICE" >/dev/null; then
    useradd --system --user-group --home-dir "$STATE" --no-create-home --shell /usr/sbin/nologin "$SERVICE"
fi
[[ "$(id -u "$SERVICE")" != 0 && "$(id -gn "$SERVICE")" == "$SERVICE" ]] || die 'Existing service account is not suitable.'
for grp in gpio spi; do
    if getent group "$grp" >/dev/null; then usermod -aG "$grp" "$SERVICE"; fi
done
[[ ! -L "$STATE" ]] || die 'Unsafe state directory.'
if [[ -e "$STATE" ]]; then
    [[ -d "$STATE" && "$(stat -c %u "$STATE")" == "$(id -u "$SERVICE")" && "$(stat -c %a "$STATE")" == 700 ]] || die 'Existing state directory must be owned by the service account and mode 0700.'
else
    install -d -o "$SERVICE" -g "$SERVICE" -m 0700 "$STATE"
fi
stage="$(mktemp -d "$APP/releases/release.XXXXXXXX")"
published=0
cleanup(){
    local rc=$?
    if ((published==0)); then rm -rf -- "$stage"; fi
    rm -f -- "$APP/.current.$$" "$APP/.previous.$$"
    if ((rc!=0)); then printf 'Installation failed; the existing gateway identity and previously selected release were not deliberately removed.\n' >&2; fi
}
trap cleanup EXIT
# Only explicitly named source files, never local configs, node_modules or .git.
for f in HELP.md README.md package.json gateway.mjs config.mjs provision.mjs enroll.mjs enrollment.mjs radio.mjs packets.mjs transport.mjs rollback.sh; do
    install -m 0644 "$SOURCE/$f" "$stage/$f"
done
install -d -m 0755 "$stage/vendor/rfm9x"
for f in package.json rfm9x.js rx-status.js rx-loop.js README.md LICENSE; do
    install -m 0644 "$SOURCE/vendor/rfm9x/$f" "$stage/vendor/rfm9x/$f"
done
if [[ -f "$SOURCE/package-lock.json" && ! -L "$SOURCE/package-lock.json" ]]; then
    install -m 0644 "$SOURCE/package-lock.json" "$stage/package-lock.json"
fi
install -d -m 0755 "$stage/test"
for f in "$SOURCE"/test/*.test.mjs; do
    [[ -f "$f" && ! -L "$f" ]] || die 'Unexpected test file.'
    install -m 0644 "$f" "$stage/test/$(basename "$f")"
done
chown -hR "$BUILD_USER:$(id -gn "$BUILD_USER")" "$stage"
printf 'Installing dependencies and running tests as %s (not root)…\n' "$BUILD_USER"
runuser -u "$BUILD_USER" -- env HOME="$stage" npm_config_cache="$stage/.npm-cache" bash -c '
    set -e
    cd "$1"
    if [[ -f package-lock.json ]]; then npm ci --omit=dev --no-audit --no-fund
    else npm install --omit=dev --no-audit --no-fund; fi
    npm test
' bash "$stage"
rm -rf -- "$stage/.npm-cache"
chown -hR root:root "$stage"
chmod -R go-w "$stage"
chmod 0755 "$stage"
# Validate existing configuration or provision exactly once, without printing the digest.
if [[ -e "$CONFIG" || -L "$CONFIG" ]]; then
    runuser -u "$SERVICE" -- node "$stage/provision.mjs" --file "$CONFIG" --record >/dev/null || die 'Existing gateway configuration is invalid; do not delete it or recreate identity.'
else
    runuser -u "$SERVICE" -- node "$stage/provision.mjs" --file "$CONFIG" --url "$url" --frequency "$frequency" >/dev/null || die 'Provisioning failed.'
fi
# Root-owned release directories and an atomic link switch. Leave any currently
# running service alone; the administrator controls first start and restart.
if [[ -e "$APP/current" && ! -L "$APP/current" ]]; then die 'Existing current path is not a release symlink.'; fi
if [[ -e "$APP/previous" && ! -L "$APP/previous" ]]; then die 'Existing previous path is not a release symlink.'; fi
prior=
if [[ -L "$APP/current" ]]; then
    prior="$(readlink -e -- "$APP/current")" || die 'Current release target is missing; do not discard the previous release.'
    [[ "$(dirname -- "$prior")" == "$APP/releases" && -d "$prior" && -f "$prior/gateway.mjs" ]] || die 'Current target is not an installed release.'
    root_dir "$prior"
fi
install -o root -g root -m 0644 "$SOURCE/netchimes-gateway.service" "$UNIT"
systemctl daemon-reload
ln -s -- "$stage" "$APP/.current.$$"
# The preceding release (including its built native dependencies) is kept
# untouched and recorded before publishing the new current symlink.
if [[ -n "$prior" ]]; then
    ln -s -- "$prior" "$APP/.previous.$$"
    mv -Tf -- "$APP/.previous.$$" "$APP/previous"
fi
mv -Tf -- "$APP/.current.$$" "$APP/current"
published=1
printf '\nGateway installed. Identity: %s (private; do not copy between Pis).\n' "$CONFIG"
printf 'Release: %s\n' "$stage"
printf 'The installer did not start, restart or enable the service.\n'
printf 'First install: enroll this gateway using HELP.md, then sudo systemctl enable --now %s.service\n' "$SERVICE"
printf 'Upgrade: after verifying configuration, sudo systemctl restart %s.service\n' "$SERVICE"
if [[ -n "$prior" ]]; then printf 'Rollback: sudo bash %s/current/rollback.sh (or use repository copy)\n' "$APP"; fi
printf 'Operator help: %s/current/HELP.md\n' "$APP"
