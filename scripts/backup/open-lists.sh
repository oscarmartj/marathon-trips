#!/usr/bin/env bash
# Opens a lists file made by backup.sh (mt-lists-<time>.tar[.enc]) into a directory: erasures.json and
# media-retirements.json, to apply again after a restore (docs/deploy/guide.md). Use the NEWEST one there is.
#
#   [BACKUP_PASSPHRASE_FILE=...] bash scripts/backup/open-lists.sh <mt-lists file> <directory>
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lib.sh
. "$here/lib.sh"
[ $# -eq 2 ] || die "usage: open-lists.sh <mt-lists file> <directory>"
file="$1" dir="$2"
[ -f "$file" ] || die "$file does not exist"
for t in tar sha256sum; do need "$t"; done
if [ -f "$file.sha256" ]; then
  [ "$(sha256_of "$file")" = "$(cut -d' ' -f1 "$file.sha256")" ] || die "$file does not match its .sha256 file (damaged or altered)"
fi
work="$(mktemp -d "${TMPDIR:-/tmp}/mt-lists.XXXXXX")"
trap 'rm -rf "$work"' EXIT
case "$file" in
  *.enc) : "${BACKUP_PASSPHRASE_FILE:?this file is encrypted; set BACKUP_PASSPHRASE_FILE}"; need openssl; decrypt_to "$file" "$work/lists.tar" "$BACKUP_PASSPHRASE_FILE" ;;
  *) cp "$file" "$work/lists.tar" ;;
esac
mkdir -p "$dir"
tar --extract --file="$work/lists.tar" --directory="$dir" erasures.json media-retirements.json 2>/dev/null || die "$file is not a lists file (or is damaged)"
log "lists opened in $dir"
