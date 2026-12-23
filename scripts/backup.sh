#!/usr/bin/env bash
#
# tubechat nightly backup
# ───────────────────────
# Streams a compressed custom-format pg_dump of the tubechat-postgres container
# straight into a restic repository on a cloud bucket (no intermediate file),
# then applies a retention policy.
#
# Credentials live in /opt/tubechat/.backup.env (gitignored) — copy
# .backup.env.example and fill it in. See that file for repo/provider syntax.
#
# Install the cron (runs as the morganic user, which can talk to docker):
#   sudo cp /opt/tubechat/scripts/tubechat-backup.cron /etc/cron.d/tubechat-backup
#   sudo chmod 644 /etc/cron.d/tubechat-backup
#
# Logs: /opt/tubechat/data/backup.log (the cron redirects here).
# Manual run / first run:  /opt/tubechat/scripts/backup.sh
#
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/tubechat}"   # overridden by tests/backup.test.ts only
ENV_FILE="${APP_DIR}/.backup.env"
CONTAINER="tubechat-postgres"
DB_NAME="tubechat"
DB_USER="tubechat"

log() { echo "[$(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"; }

# ── credentials ────────────────────────────────────────────────────────────
if [[ ! -f "$ENV_FILE" ]]; then
  echo "ERROR: $ENV_FILE not found. Copy .backup.env.example -> .backup.env and fill it in." >&2
  exit 1
fi
# shellcheck disable=SC1090
set -a; source "$ENV_FILE"; set +a   # RESTIC_REPOSITORY, RESTIC_PASSWORD, provider creds

: "${RESTIC_REPOSITORY:?RESTIC_REPOSITORY not set in .backup.env}"
: "${RESTIC_PASSWORD:?RESTIC_PASSWORD not set in .backup.env}"

# DB password is read from the app .env (never printed)
PGPASSWORD="$(grep -E '^POSTGRES_PASSWORD=' "${APP_DIR}/.env" | head -1 | cut -d= -f2-)"
export PGPASSWORD
[[ -n "$PGPASSWORD" ]] || { echo "ERROR: POSTGRES_PASSWORD missing from ${APP_DIR}/.env" >&2; exit 1; }

# ── run ────────────────────────────────────────────────────────────────────
STAMP="$(date -u +%Y-%m-%dT%H-%M-%SZ)"
log "tubechat backup starting → ${RESTIC_REPOSITORY}"

# Initialise the repo on first run (idempotent: ignore "already initialized").
if ! restic snapshots >/dev/null 2>&1; then
  log "restic repo not initialised — running restic init"
  restic init
fi

# DB dump → its own snapshot (tag: db). When pg_dump dies halfway, pipefail fails the
# pipeline, but restic has only seen its input end and has already saved a snapshot of
# the partial dump. Drop it: retention keeps the newest N, so broken snapshots would
# push good ones out.
DUMP="tubechat-${STAMP}.dump"
if ! docker exec -e PGPASSWORD="$PGPASSWORD" "$CONTAINER" \
    pg_dump -U "$DB_USER" -d "$DB_NAME" -Fc \
  | restic backup --stdin --stdin-filename "$DUMP" \
      --tag tubechat --tag db --tag nightly
then
  log "ERROR: database dump failed; removing its incomplete snapshot"
  bad=$(restic snapshots --path "/${DUMP}" --json | grep -o '"short_id":"[^"]*"' | cut -d'"' -f4 || true)
  if [[ -n "$bad" ]]; then restic forget "$bad"; fi
  exit 1
fi

# App secrets → its own snapshot (tag: secrets) so a fresh-machine restore has the
# API keys / DB password / CRON_SECRET, not just the data. Tiny; restic dedups.
# NOTE: the restic password itself must live OFF-box (see .backup.env / LastPass) —
# it cannot protect itself from inside the repo it encrypts.
log "backing up app secrets (.env)"
restic backup --tag tubechat --tag secrets "${APP_DIR}/.env"

# Retention: keep the newest snapshot plus at most 10 earlier ones (11 in total),
# separately for each type (db, secrets), so the repo cannot grow without bound.
# Per type, because one shared policy would count a night's db + secrets pair
# against each other. --group-by host,tags: db dumps use a dated
# --stdin-filename, so restic's default host,paths grouping made every night
# its own group and nothing was ever removed (the repo grew to 200 dumps).
KEEP=11
log "applying retention (keep the newest ${KEEP} snapshots per type)"
for t in db secrets; do
  restic forget --tag "$t" --group-by host,tags --keep-last "$KEEP" --prune
done

# Guard: if retention did not hold, fail loudly (exit 1, logged) instead of
# letting the bucket inflate. The 05:00 verify job checks the same limit.
for t in db secrets; do
  n=$(restic snapshots --tag "$t" --json | grep -o '"short_id"' | wc -l)
  if (( n > KEEP )); then
    log "ERROR: ${n} '${t}' snapshots after retention (limit ${KEEP}); repo is growing"
    exit 1
  fi
done

log "tubechat backup complete"
