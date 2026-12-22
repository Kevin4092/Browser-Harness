#!/bin/sh
# Startet Chromium ohne Oberfläche. Die Schalter entsprechen chromiumArgs() in
# apps/gateway/src/server-browser/launch.ts: Nichts darf am Proxy des Gateways vorbei.
set -eu

PROXY_HOST="${BH_PROXY_HOST:-gateway}"
PROXY_PORT="${BH_PROXY_PORT:-8788}"

# Zertifikate der Firmen-CA (deploy/zertifikate/browser/*.crt) in den Speicher von Chromium übernehmen
DB="$HOME/.pki/nssdb"
mkdir -p "$DB"
[ -f "$DB/cert9.db" ] || certutil -N -d "sql:$DB" --empty-password
for f in /zertifikate/*.crt; do
  [ -e "$f" ] || continue
  certutil -A -d "sql:$DB" -n "$(basename "$f" .crt)" -t "C,," -i "$f"
done

# Chromium nimmt Debug-Verbindungen nur auf 127.0.0.1 an; socat reicht sie an das Gateway weiter.
# Dieser Port ist nur im internen Netz "browser" erreichbar und darf nie veröffentlicht werden.
socat TCP-LISTEN:9222,fork,reuseaddr TCP:127.0.0.1:9223 &

# Ohne Grafik-Zwischenspeicher: Die C-Bibliothek von Alpine (musl) schreibt ihn mit einem Systemaufruf, den die Sandbox von
# Chromium verbietet; der Grafikprozess stürzt dann ab. Die Sandbox bleibt an, der Zwischenspeicher ist hier ohnehin nutzlos.
exec /usr/lib/chromium/chromium \
  --disable-gpu-shader-disk-cache \
  --disable-gpu-program-cache \
  --headless=new \
  --remote-debugging-port=9223 \
  --remote-debugging-address=127.0.0.1 \
  --user-data-dir=/tmp/profil \
  --proxy-server="http://$PROXY_HOST:$PROXY_PORT" \
  --proxy-bypass-list='<-loopback>' \
  --host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE $PROXY_HOST" \
  --disable-quic \
  --force-webrtc-ip-handling-policy=disable_non_proxied_udp \
  --webrtc-ip-handling-policy=disable_non_proxied_udp \
  --disable-background-networking \
  --disable-component-update \
  --disable-domain-reliability \
  --disable-sync \
  --disable-extensions \
  --disable-breakpad \
  --disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,DnsOverHttps \
  --no-first-run \
  --no-default-browser-check \
  --password-store=basic \
  --mute-audio \
  --lang=de-DE \
  about:blank
