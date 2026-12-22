# Chromium für den Browser neben dem Chat (Dienst "browser" in docker-compose.yml, Profil "browser").
# Der Container hat kein Netz nach außen: Alles geht über den Ausgangs-Proxy des Gateways.
#
# Das fertige Image enthält nur, was Chromium ohne Bildschirm wirklich lädt (siehe auswahl.sh): keinen Paketmanager,
# keine Grafiktreiber, kein curl.
#
# Aktuell halten: Neue Chromium-Versionen bekommt zuverlässig nur der jeweils neueste Alpine-Zweig. Deshalb die Version hier
# bei jedem Alpine-Release (etwa alle sechs Monate) anheben und das Image mindestens wöchentlich neu bauen:
#   docker compose --profile browser build --pull --no-cache browser
FROM alpine:3.25 AS build
RUN apk upgrade --no-cache \
 && apk add --no-cache \
      chromium chromium-lang socat nss-tools tini tzdata \
      font-liberation font-dejavu font-carlito font-noto font-noto-emoji \
 && adduser -D -u 1000 browser
COPY auswahl.sh /auswahl.sh
RUN sh /auswahl.sh /out

FROM scratch
COPY --from=build /out/ /
COPY --chmod=755 start.sh /usr/local/bin/start.sh
COPY --from=build --chown=1000:1000 /home/browser /home/browser

USER browser
WORKDIR /home/browser
ENV PATH=/usr/local/bin:/usr/bin:/bin:/sbin HOME=/home/browser TZ=Europe/Berlin LANG=C.UTF-8 LANGUAGE=de
EXPOSE 9222

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -T 4 -O /dev/null http://127.0.0.1:9222/json/version || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["/usr/local/bin/start.sh"]
