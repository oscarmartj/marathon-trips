# Shared helpers for backup.sh, restore.sh and verify-restore.sh (task 8.6). Sourced, not run.
# Connection settings come from the standard libpq variables (PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE).

die() { echo "backup: $*" >&2; exit 1; }
log() { echo "backup: $*" >&2; }

need() { command -v "$1" >/dev/null 2>&1 || die "$1 is required but not installed"; }

# SQL that lists "schema.table=rows" for every top-level table of the application and job schemas, one line per table.
# Counted with exact count(*), in whatever snapshot or database the caller runs it.
counts_sql() {
  cat <<'SQL'
SELECT coalesce(
  'SELECT t || ''='' || n FROM (' ||
  string_agg(format('SELECT %L AS t, count(*) AS n FROM %I.%I', n.nspname || '.' || c.relname, n.nspname, c.relname), ' UNION ALL ' ORDER BY n.nspname, c.relname) ||
  ') x ORDER BY t',
  'SELECT NULL WHERE false')
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition AND n.nspname IN ('public', 'pgboss');
SQL
}

# Row counts of the database named in $1, as sorted "schema.table=rows" lines.
db_counts() {
  local db="$1" query
  query="$(counts_sql | psql -X -q -A -t -v ON_ERROR_STOP=1 -d "$db")" || return 1
  printf '%s\n' "$query" | psql -X -q -A -t -v ON_ERROR_STOP=1 -d "$db" | LC_ALL=C sort
}

sha256_of() { sha256sum "$1" | cut -d' ' -f1; }

manifest_value() { grep -m1 "^$2=" "$1" | cut -d= -f2-; }

# Lines after [counts] in a MANIFEST file.
manifest_counts() { sed -n '/^\[counts\]$/,$p' "$1" | tail -n +2 | LC_ALL=C sort; }

# What is encrypted is always a tar archive. The encryption carries no authentication, so openssl alone does not tell a
# wrong passphrase apart: about one in 256 leaves a valid padding, and it then succeeds and writes noise. Output without
# the tar magic ("ustar" at byte 257) is therefore reported the same way. Nothing about the file format depends on this.
decrypt_to() { # <in.enc> <out> <passphrase-file>
  [ -r "$3" ] || die "passphrase file $3 is not readable"
  local wrong="cannot decrypt $1 (wrong passphrase or damaged file)"
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass "file:$3" -in "$1" -out "$2" 2>/dev/null || die "$wrong"
  [ "$(od -An -tx1 -j257 -N5 "$2" 2>/dev/null | tr -d ' \n')" = 7573746172 ] || die "$wrong"
}

# The two lists that are applied again after a restore (docs/deploy/guide.md), one JSON value each, in the format that
# privacy:erasures-reapply and media:retirements-reapply read. Identifiers, a checksum, a time and a reason: no personal
# data. They come from tables whose rows the application cannot delete, written in the same transaction as the erasure or
# the retirement, never from a log. The reason of a retirement is chosen as ImageAssetService.retirementsList chooses it.
erasures_sql() {
  cat <<'SQL'
SELECT coalesce(json_agg(json_build_object('customerId', r."customerId", 'userId', coalesce(r."userId", c."userId"),
  'completedAt', to_char(r."completedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY r."completedAt", r.id), '[]')
FROM privacy_requests r LEFT JOIN customers c ON c.id = r."customerId" WHERE r.kind = 'erasure' AND r.status = 'completed';
SQL
}
retirements_sql() {
  cat <<'SQL'
SELECT coalesce(json_agg(json_build_object('id', a.id, 'checksumSha256', a."checksumSha256",
  'retiredAt', to_char(a."retiredAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'reason', CASE
    WHEN EXISTS (SELECT 1 FROM media_purge_queue q WHERE q."assetId" = a.id AND q.reason = 'takedown') THEN 'takedown'
    WHEN EXISTS (SELECT 1 FROM media_purge_queue q WHERE q."assetId" = a.id AND q.reason = 'stale_processing')
      AND NOT EXISTS (SELECT 1 FROM media_purge_queue q WHERE q."assetId" = a.id AND q.reason = 'retired') THEN 'stale_processing'
    ELSE 'retired' END) ORDER BY a.id), '[]')
FROM image_assets a WHERE a.status = 'retired';
SQL
}

# Encrypts $1 into $2 with the passphrase in $3, as decrypt_to reads it.
encrypt_to() { openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass "file:$3" -in "$1" -out "$2" || die "encryption failed"; }
