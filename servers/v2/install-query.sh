#!/usr/bin/env bash
# Independent query-service installer. Never selects or restarts live code.
set -Eeuo pipefail
umask 022
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
unset NODE_OPTIONS NODE_PATH
ACCOUNT=netchimes-server-v2
APP=/opt/netchimes-query-v2
ETC=/etc/netchimes-server-v2
UNIT=netchimes-query-v2.service
UNIT_PATH=/etc/systemd/system/$UNIT
SOURCE="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
die(){ printf 'netChimes query installer: %s\n' "$*" >&2;exit 1; }
check=0
case "${1:-}" in
 --check) [[ $# == 1 ]]||die 'Unexpected arguments.';check=1;;
 --help|-h) printf 'Usage: bash install-query.sh --check | sudo bash install-query.sh\n';exit 0;;
 '') [[ $# == 0 ]]||die 'Unexpected arguments.';;
 *) die 'Unknown option.';;
esac
[[ "$(uname -s)" == Linux ]]||die 'Linux is required.'
for cmd in node npm openssl systemctl runuser getent install flock;do command -v "$cmd" >/dev/null||die "Missing $cmd";done
node -e 'if(Number(process.versions.node.split(".")[0])<24)process.exit(1);require("node:sqlite")' >/dev/null 2>&1||die 'Node.js 24+ with node:sqlite required.'
[[ -d /run/systemd/system ]]||die 'systemd required.'
getent passwd "$ACCOUNT" >/dev/null||die 'Install the v2 live service account first.'
[[ "$(id -u "$ACCOUNT")" != 0 && "$(id -gn "$ACCOUNT")" == "$ACCOUNT" ]]||die 'Invalid service account.'
files=(query-main.mjs query-network.mjs protocol.mjs store.mjs schema.sql hub.mjs package.json README-query.md test/query.test.mjs)
for f in "${files[@]}" "$UNIT" query.env.example;do
 [[ -f "$SOURCE/$f" && ! -L "$SOURCE/$f" ]]||die "Incomplete checkout: $f"
done
if ((check));then printf 'Query installer preflight passed; no changes made.\n';exit 0;fi
[[ $EUID == 0 ]]||die 'Run with sudo.'
BUILD_USER="${SUDO_USER:-}"
[[ -n "$BUILD_USER" && "$BUILD_USER" != root && "$BUILD_USER" != "$ACCOUNT" ]]||die 'Invoke sudo from normal non-root login.'
[[ "$(id -u "$BUILD_USER")" != 0 ]]||die 'Build account cannot be root.'
safe_root_dir(){
 local p="$1" mode="$2"
 [[ ! -L "$p" ]]||die "Unsafe directory: $p"
 if [[ -e "$p" ]];then
  [[ -d "$p" && "$(stat -c %u "$p")" == 0 ]]||die "Unsafe directory: $p"
  local actual;actual="$(stat -c %a "$p")"
  (((8#$actual & 022)==0))||die "Writable installation directory: $p"
 else install -d -o root -g root -m "$mode" "$p";fi
}
[[ -d "$ETC" && ! -L "$ETC" && "$(stat -c %u "$ETC")" == 0 && "$(stat -c %a "$ETC")" == 700 ]]||die 'Existing v2 config directory unsafe.'
[[ -f "$ETC/server.env" && ! -L "$ETC/server.env" && "$(stat -c %u "$ETC/server.env")" == 0 && "$(stat -c %a "$ETC/server.env")" == 600 ]]||die 'Existing server.env missing or unsafe.'
safe_root_dir "$APP" 0755;safe_root_dir "$APP/releases" 0755
exec 9>"$APP/.install.lock";flock -n 9||die 'Another query install is in progress.'
[[ ! -e "$APP/current" || -L "$APP/current" ]]||die 'Current query path is not a symlink.'
if [[ -L "$APP/current" ]];then
 prior="$(readlink -e -- "$APP/current")"||die 'Missing query release.'
 [[ "$(dirname -- "$prior")" == "$APP/releases" && -d "$prior" && -f "$prior/query-main.mjs" ]]||die 'Unsafe current release.'
 safe_root_dir "$prior" 0755
fi
if [[ -e "$UNIT_PATH" || -L "$UNIT_PATH" ]];then
 [[ -f "$UNIT_PATH" && ! -L "$UNIT_PATH" ]]||die 'Unsafe existing query unit.'
 grep -Fxq "$(grep '^Description=' "$SOURCE/$UNIT")" "$UNIT_PATH"||die 'Existing unit unrelated.'
 state="$(systemctl show --property=ActiveState --value "$UNIT")"
 [[ "$state" == inactive || "$state" == failed ]]||die "Stop only $UNIT before updating."
fi
dest="$ETC/query.env"
if [[ -e "$dest" || -L "$dest" ]];then
 [[ -f "$dest" && ! -L "$dest" && "$(stat -c %u "$dest")" == 0 && "$(stat -c %a "$dest")" == 600 ]]||die 'Unsafe query.env.'
else install -o root -g root -m 0600 "$SOURCE/query.env.example" "$dest";fi
stage="$(mktemp -d "$APP/releases/release.XXXXXXXX")"
published=0
cleanup(){ local rc=$?;if ((published==0));then rm -rf -- "$stage";fi;rm -f -- "$APP/.current.$$";return "$rc"; }
trap cleanup EXIT
for f in "${files[@]}";do install -D -m 0644 "$SOURCE/$f" "$stage/$f";done
if [[ -f "$SOURCE/package-lock.json" && ! -L "$SOURCE/package-lock.json" ]];then install -m 0644 "$SOURCE/package-lock.json" "$stage/package-lock.json";fi
chown -hR "$BUILD_USER:$(id -gn "$BUILD_USER")" "$stage"
runuser -u "$BUILD_USER" -- env HOME="$stage" npm_config_cache="$stage/.npm-cache" bash -c '
 set -e;cd "$1"
 if [[ -f package-lock.json ]];then npm ci --omit=dev --no-audit --no-fund;else npm install --omit=dev --no-audit --no-fund;fi
 node --input-type=module -e "import {WebSocketServer} from '\''ws'\'';if(!WebSocketServer)process.exit(1)"
 openssl version >/dev/null
 node --test test/query.test.mjs
' bash "$stage"
rm -rf -- "$stage/.npm-cache"
chown -hR root:root "$stage";chmod -R go-w "$stage";chmod 0755 "$stage"
install -o root -g root -m 0644 "$SOURCE/$UNIT" "$UNIT_PATH"
systemctl daemon-reload
ln -s -- "$stage" "$APP/.current.$$";mv -Tf -- "$APP/.current.$$" "$APP/current";published=1
printf 'Query service installed but not started/enabled. Live server and database unchanged.\n'
printf 'Config: %s/query.env\nRelease: %s\n' "$ETC" "$stage"
