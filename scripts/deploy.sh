#!/usr/bin/env bash
# Veröffentlicht Trak – Videoanalyse auf lireo.de/trak.
# Unter Windows in Git Bash ausführen:
#   bash scripts/deploy.sh
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"
CFG="scripts/zugang.txt"

[ -f "$CFG" ] || { echo "FEHLT: Konfigurationsdatei $CFG"; exit 2; }

val() { { grep -iE "^$1:" "$CFG" || true; } | head -1 | tr -d '\r' | sed -E "s/^[^:]+:[[:space:]]*//; s/[[:space:]]+$//"; }
HOST="$(val SSH-Host)"; USER_="$(val SSH-Benutzer)"; DEST="$(val Zielordner)"
[ -n "$HOST" ] && [ -n "$USER_" ] && [ -n "$DEST" ] || { echo "FEHLT: SSH-Host / SSH-Benutzer / Zielordner in $CFG"; exit 2; }
PORT="$(val SSH-Port)"; PORT="${PORT:-22}"
KEY="$(val SSH-Key)"
if [ -z "$KEY" ]; then
  KEY="$HOME/.ssh/toobo_deploy"
fi
KEY="${KEY/#\~/$HOME}"
SSH_OPTS=(-p "$PORT" -i "$KEY" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o BatchMode=yes -o ConnectTimeout=20)

echo "== 1/5 Testen & Bauen"
npm run typecheck
npm test
npm run build
[ -f "$ROOT/dist/index.html" ] || { echo "FEHLT: dist/index.html"; exit 1; }

echo "== 2/5 SSH-Verbindung prüfen"
[ -f "$KEY" ] || { echo "FEHLT: SSH-Key $KEY"; exit 2; }
ssh "${SSH_OPTS[@]}" "$USER_@$HOST" true || { echo "SSH-Anmeldung mit $KEY fehlgeschlagen"; exit 1; }

echo "== 3/5 Paket schnüren"
TMPDIR_PKG="$(mktemp -d)"
trap 'rm -rf "$TMPDIR_PKG"' EXIT
PKG="$TMPDIR_PKG/trak.tgz"
tar -czf "$PKG" -C "$ROOT/dist" .
echo "   Paketgröße: $(du -h "$PKG" | cut -f1)"

echo "== 4/5 Hochladen & auspacken"
scp -P "$PORT" -i "$KEY" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o BatchMode=yes -q "$PKG" "$USER_@$HOST:trak-release.tgz"
ssh "${SSH_OPTS[@]}" "$USER_@$HOST" "set -e
  PARENT=\$(dirname '$DEST')
  test -d \"\$PARENT\" || { echo \"FEHLER: Basisordner \$PARENT fehlt auf dem Server\" >&2; rm -f ~/trak-release.tgz; exit 1; }
  mkdir -p '$DEST' && cd '$DEST'
  rm -rf assets
  tar -xzf ~/trak-release.tgz --no-same-owner
  rm -f ~/trak-release.tgz"

echo "== 5/5 Live-Prüfung"
URL="$(val URL)"; URL="${URL:-https://lireo.de/trak/}"
CODE="$(curl -s -o /dev/null -w '%{http_code}' -L "$URL")"
echo "   $URL -> HTTP $CODE"
[ "$CODE" = 200 ] || { echo "WARNUNG: Seite antwortet nicht mit 200"; exit 1; }

echo "Fertig: Trak ist veröffentlicht unter $URL"
