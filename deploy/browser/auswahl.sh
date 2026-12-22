#!/bin/sh
# Stellt das Dateisystem des Browser-Images zusammen: Programme, die Bibliotheken, die sie laden, Schriften und Zeitzonen.
# Aufruf im Dockerfile: auswahl.sh /ziel
set -eu
OUT="$1"
LIST=/tmp/dateien
: > "$LIST"

PROGRAMS="/usr/lib/chromium/chromium $(command -v socat) $(command -v certutil) $(command -v tini) /bin/busybox"
# Zur Laufzeit nachgeladen, deshalb nicht in der Ausgabe von ldd: Zertifikatsspeicher (NSS)
LOADED=$(find /usr/lib /lib -name 'libsoftokn3.*' -o -name 'libfreebl*3.*' -o -name 'libnssckbi.so' | sort -u)

for f in $PROGRAMS $LOADED; do
  echo "$f" >> "$LIST"
  ldd "$f" 2>/dev/null | awk '{ for (i = 1; i <= NF; i++) if ($i ~ /^\//) print $i }' >> "$LIST"
done
# Verweise mitsamt ihrem Ziel
while read -r f; do
  [ -L "$f" ] && readlink -f "$f"
done < "$LIST" > /tmp/ziele || true
cat /tmp/ziele >> "$LIST"

find /usr/lib/chromium -type f \
  ! -name chrome-sandbox ! -name 'ui_test.pak' \
  \( ! -path '*/locales/*' -o -name 'de.pak' -o -name 'en-US.pak' \) >> "$LIST"
fc-cache -f >/dev/null 2>&1 || true
find /etc/fonts /usr/share/fontconfig /usr/share/fonts /var/cache/fontconfig /usr/share/zoneinfo \( -type f -o -type l \) >> "$LIST"
printf '%s\n' /etc/passwd /etc/group /etc/alpine-release /etc/os-release /usr/lib/os-release >> "$LIST"

mkdir -p "$OUT/tmp" "$OUT/bin" "$OUT/usr/bin"
chmod 1777 "$OUT/tmp"
sort -u "$LIST" | while read -r f; do
  [ -e "$f" ] || continue
  mkdir -p "$OUT$(dirname "$f")"
  cp -a "$f" "$OUT$f"
done
# Nur die Befehle, die start.sh und die Zustandsprüfung brauchen
for c in sh mkdir basename wget; do ln -sf /bin/busybox "$OUT/bin/$c"; done

# Paketliste auf das Übernommene kürzen, damit Schwachstellen-Scanner genau den Inhalt des Images sehen
DB=$(readlink -f /lib/apk/db/installed)
mkdir -p "$OUT/lib/apk/db"
awk 'NR == FNR { sub(/^\//, ""); have[$0] = 1; next }
  /^F:/ { dir = substr($0, 3) }
  /^R:/ { if ((dir "/" substr($0, 3)) in have) keep = 1 }
  { rec = rec $0 "\n" }
  /^$/ { if (keep) printf "%s", rec; rec = ""; keep = 0 }
  END { if (keep) printf "%s", rec }' "$LIST" "$DB" > "$OUT/lib/apk/db/installed"
echo "Pakete: $(grep -c '^P:' "$OUT/lib/apk/db/installed") von $(grep -c '^P:' "$DB"), Größe: $(du -sh "$OUT" | cut -f1)"
