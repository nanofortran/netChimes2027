#!/usr/bin/env bash
# Restore the previously installed gateway release without touching identity.
set -Eeuo pipefail
umask 022
export PATH=/usr/local/bin:/usr/bin:/sbin:/bin
APP=/opt/netchimes-gateway
SERVICE=netchimes-gateway.service
die(){ printf 'netChimes rollback: %s\n' "$*" >&2; exit 1; }
[[ $# == 0 ]] || die 'Usage: sudo bash rollback.sh'
[[ $EUID == 0 ]] || die 'Run with sudo.'
[[ -d "$APP" && ! -L "$APP" && "$(stat -c %u "$APP")" == 0 ]] || die 'Unsafe application directory.'
[[ -d "$APP/releases" && ! -L "$APP/releases" && "$(stat -c %u "$APP/releases")" == 0 ]] || die 'Unsafe release directory.'
for dir in "$APP" "$APP/releases"; do
    mode="$(stat -c %a -- "$dir")"
    (( (8#$mode & 022) == 0 )) || die 'Application directories must not be writable by others.'
done
exec 9>"$APP/.install.lock"
flock -n 9 || die 'Installation or rollback already in progress.'
release(){
    local link="$1" target mode
    [[ -L "$link" ]] || return 1
    target="$(readlink -e -- "$link")" || return 1
    [[ "$(dirname -- "$target")" == "$APP/releases" && -d "$target" && ! -L "$target" &&
       "$(stat -c %u -- "$target")" == 0 && -f "$target/gateway.mjs" && -f "$target/package.json" ]] || return 1
    mode="$(stat -c %a -- "$target")"
    (( (8#$mode & 022) == 0 )) || return 1
    printf '%s\n' "$target"
}
current="$(release "$APP/current")" || die 'Current release is missing or unsafe.'
previous="$(release "$APP/previous")" || die 'No intact previous release; no changes made.'
[[ "$current" != "$previous" ]] || die 'Current and previous resolve to the same release; no changes made.'
cleanup(){ rm -f -- "$APP/.rollback-current.$$" "$APP/.rollback-previous.$$"; }
trap cleanup EXIT
ln -s -- "$previous" "$APP/.rollback-current.$$"
ln -s -- "$current" "$APP/.rollback-previous.$$"
printf 'Stopping %s and restoring %s\n' "$SERVICE" "$previous"
systemctl stop "$SERVICE"
# The selected release is changed atomically. Retain both builds.
mv -Tf -- "$APP/.rollback-current.$$" "$APP/current" || die "Current release unchanged; start the service again after inspection."
mv -Tf -- "$APP/.rollback-previous.$$" "$APP/previous" || die "Previous release restored but displaced release remains at $current; inspect links before starting."
printf 'Selected previous release; gateway credentials/configuration unchanged.\n'
systemctl start "$SERVICE" || die 'Previous release selected but service failed to start; inspect journal.'
printf 'Check status and logs: sudo journalctl -u %s -n 50 --no-pager\n' "$SERVICE"
