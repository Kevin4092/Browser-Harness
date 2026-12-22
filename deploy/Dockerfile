# Gateway des Browser Harness: Node 26 auf Alpine, gebaute Web-App und Office-Add-in.
# Build-Kontext ist die Wurzel des Monorepos:  docker build -f deploy/Dockerfile -t browser-harness-gateway .

# ---------- Stufe 1: Bauen ----------
FROM node:26-alpine AS build
WORKDIR /app

COPY package.json package-lock.json tsconfig.json tsconfig.base.json vitest.config.ts LICENSE NOTICE THIRD-PARTY-NOTICES.md ./
COPY vendor ./vendor
COPY packages ./packages
COPY apps ./apps
COPY evals ./evals
# Ohne Installationsskripte: Gebraucht wird keines, und fremder Code läuft so beim Bauen nicht ungefragt.
RUN npm ci --ignore-scripts

# Web-App (apps/web/dist) und Office-Add-in (apps/office-addin/dist)
RUN npm run build

# ---------- Pyodide für den Offline-Betrieb ----------
# Mehrere hundert MB, braucht beim Bauen Internet. Eigene Stufe, damit Docker sie wiederverwendet, solange die Version gleich bleibt.
# Ohne Pyodide:  docker build --build-arg FETCH_PYODIDE=0 ...
FROM node:26-alpine AS pyodide
WORKDIR /app
COPY --from=build /app/node_modules/pyodide ./node_modules/pyodide
COPY packages/sandbox/scripts ./packages/sandbox/scripts
ARG FETCH_PYODIDE=1
RUN if [ "$FETCH_PYODIDE" = "1" ]; then node packages/sandbox/scripts/fetch-pyodide.mjs /app/pyodide; else mkdir -p /app/pyodide; fi

# ---------- Stufe 2: Nur die Pakete, die das Gateway zur Laufzeit braucht ----------
FROM node:26-alpine AS deps
WORKDIR /app
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/packages ./packages
COPY --from=build /app/vendor ./vendor
COPY --from=build /app/evals/package.json ./evals/package.json
COPY --from=build /app/apps ./apps
RUN npm ci --omit=dev --ignore-scripts --workspace @bh/gateway

# ---------- Stufe 3: Laufzeit ----------
FROM node:26-alpine
ENV NODE_ENV=production \
    BH_CONFIG=/config/config.json \
    BH_DATA_DIR=/data \
    BH_HOST=0.0.0.0 \
    BH_PORT=8787 \
    BH_PYODIDE_DIR=/app/pyodide \
    BH_FONTS_DIR=/usr/local/share/fonts/firma \
    TZ=Europe/Berlin

# Aktuelle Sicherheitsupdates; tini beendet das Gateway sauber, tzdata für die Zeitzone.
# npm wird im Betrieb nicht gebraucht und bringt nur eigene Abhängigkeiten mit.
RUN apk upgrade --no-cache \
 && apk add --no-cache tini tzdata \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx

# Hausschriften für die Vorschau der Web-App
COPY deploy/schriften /usr/local/share/fonts/firma

WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/package.json /app/tsconfig.json /app/tsconfig.base.json /app/LICENSE /app/NOTICE /app/THIRD-PARTY-NOTICES.md ./
COPY --from=build /app/packages/model-client ./packages/model-client
COPY --from=build /app/apps/gateway ./apps/gateway
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY --from=build /app/apps/office-addin/dist ./apps/office-addin/dist
COPY --from=pyodide /app/pyodide ./pyodide
RUN mkdir -p /data /config && chown node:node /data

USER node
EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${BH_PORT}/healthz" || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node_modules/.bin/tsx", "apps/gateway/src/main.ts"]
