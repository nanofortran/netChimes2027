#!/usr/bin/env bash
# Roll back this schema-changing release, including its matching DB snapshot.
set -Eeuo pipefail
umask 077
export PATH=/usr/local/bin:/usr/bin:/sbin:/bin
unset NODE_OPTIONS NODE_PATH
APP=/opt/netchimes-server-v2
ETC=/etc/netchimes-server-v2
DB=/var/lib/netchimes-server-v2/data/netchimes.sqlite
SERVICE=netchimes-server-v2.service
ADMIN=netchimes-admin-v2.service
BACKUP=netchimes-backup-v2.service
TIMER=netchimes-backup-v2.timer
die(){ printf 'netChimes rollback: %s\n' "$*" >&2; exit 1; }
[[ $# == 1 && "$1" == --restore-database ]] || die 'Usage: sudo bash rollback.sh --restore-database (restores pre-upgrade data; newer changes retained only in recovery backup).'
[[ $EUID == 0 ]] || die 'Run with sudo.'
for dir in "$APP" "$APP/releases" "$APP/rollback"; do
    [[ -d "$dir" && ! -L "$dir" && "$(stat -c %u "$dir")" == 0 ]] || die "Unsafe directory: $dir"
    mode="$(stat -c %a -- "$dir")"
    (( (8#$mode & 022) == 0 )) || die 'Installation directory is writable by others.'
done
[[ "$(stat -c %a "$APP/rollback")" == 700 ]] || die 'Rollback root is not private.'
exec 9>"$APP/.install.lock"
flock -n 9 || die 'Installation or rollback already in progress.'
# Never parse the systemd environment as shell code. This automated path
# intentionally supports the exact default DB assignment on both units.
for env in "$ETC/server.env" "$ETC/admin.env"; do
    [[ -f "$env" && ! -L "$env" && "$(stat -c %u "$env")" == 0 && "$(stat -c %a "$env")" == 600 ]] || die 'Unsafe environment file.'
    [[ "$(grep -Ec '^[[:space:]]*NETCHIMES_DB[[:space:]]*=' "$env" || true)" == 1 ]] &&
        grep -Fxq "NETCHIMES_DB=$DB" "$env" || die 'Non-default DB configuration; use operator-assisted recovery.'
done
[[ -L "$APP/current" ]] || die 'Current release link is missing.'
current="$(readlink -e -- "$APP/current")" || die 'Current release target missing.'
release_ok(){
    [[ "$(dirname -- "$1")" == "$APP/releases" && -d "$1" && ! -L "$1" &&
       "$(stat -c %u "$1")" == 0 && -f "$1/server.mjs" && -f "$1/admin-web/main.mjs" ]] || return 1
    local mode; mode="$(stat -c %a "$1")"
    (( (8#$mode & 022) == 0 ))
}
release_ok "$current" || die 'Unsafe current release.'
record="$APP/rollback/$(basename -- "$current")"
[[ -d "$record" && ! -L "$record" && "$(stat -c %u "$record")" == 0 && "$(stat -c %a "$record")" == 700 ]] || die 'No private matching rollback record.'
for item in prior-release snapshot; do
    [[ -f "$record/$item" && ! -L "$record/$item" && "$(stat -c %u "$record/$item")" == 0 && "$(stat -c %a "$record/$item")" == 600 ]] || die 'Missing or unsafe rollback metadata.'
done
prior="$(cat "$record/prior-release")"
snapshot="$(cat "$record/snapshot")"
release_ok "$prior" && [[ "$prior" != "$current" ]] || die 'Prior release missing or unsafe.'
[[ "$snapshot" == "$record"/backup-*/netchimes.sqlite && -f "$snapshot" && ! -L "$snapshot" &&
    "$(readlink -e -- "$snapshot")" == "$snapshot" && "$(stat -c %u "$snapshot")" == 0 &&
    "$(stat -c %a "$snapshot")" == 600 ]] || die 'Missing or unsafe matching DB snapshot.'
printf 'Restoring release %s and its pre-upgrade database.\n' "$prior"
printf 'Changes since the upgrade will not be in the restored active database; they will be saved in a separate private recovery snapshot.\n'
timer_active=0
if systemctl is-active --quiet "$TIMER"; then timer_active=1; systemctl stop "$TIMER"; fi
if systemctl is-active --quiet netchimes-query-v2.service; then
    systemctl stop netchimes-query-v2.service
    printf "Query service stopped for database restore; restart explicitly only after confirming schema compatibility.\n"
fi
systemctl stop "$SERVICE" "$ADMIN" "$BACKUP"
for unit in "$SERVICE" "$ADMIN" "$BACKUP"; do
    state="$(systemctl show --property=ActiveState --value "$unit")"
    [[ "$state" == inactive || "$state" == failed ]] || die "Unit still active: $unit"
done
recovery="$(mktemp -d "$record/recovery.XXXXXXXX")"
# Use helper from the currently selected release, verified above. Keep the
# recovery snapshot even if a later symlink or service operation fails.
node "$current/rollback-db.mjs" restore "$DB" "$snapshot" "$recovery" ||
    die "Restore failed; services remain stopped. Inspect $record before continuing."
trap 'rm -f -- "$APP/.rollback-current.$$"' EXIT
ln -s -- "$prior" "$APP/.rollback-current.$$"
mv -Tf -- "$APP/.rollback-current.$$" "$APP/current" ||
    die "Database restored but release link not switched; keep services stopped and inspect $record."
systemctl start "$SERVICE" "$ADMIN" || die 'Previous code and DB selected; check both service journals.'
if ((timer_active)); then systemctl start "$TIMER"; fi
printf 'Previous release selected; authentication/TLS/config files were not changed.\n'
printf 'Displaced database recovery snapshot: %s\n' "$recovery"
printf 'Check both systemd service journals before resuming normal use.\n'
