# Gateway des Browser Harness: Node 24, LibreOffice (headless), Schriftarten, gebaute Web-App und Office-Add-in.
# Build-Kontext ist die Wurzel des Monorepos:  docker build -f deploy/Dockerfile -t browser-harness-gateway .

# ---------- Stufe 1: Bauen ----------
FROM node:24-bookworm-slim AS build
WORKDIR /app

# bzip2: zum Entpacken der Pyodide-Distribution (fehlt im schlanken Image)
RUN apt-get update && apt-get install -y --no-install-recommends bzip2 ca-certificates && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json tsconfig.json tsconfig.base.json vitest.config.ts LICENSE NOTICE THIRD-PARTY-NOTICES.md ./
COPY vendor ./vendor
COPY packages ./packages
COPY apps ./apps
COPY evals ./evals
# Ohne Installationsskripte: Das von esbuild scheitert beim Bauen im Container gelegentlich (ETXTBSY), gebraucht wird keines.
RUN npm ci --ignore-scripts

# Web-App (apps/web/dist) und Office-Add-in (apps/office-addin/dist)
RUN npm run build

# Pyodide für den Offline-Betrieb (mehrere hundert MB, braucht beim Bauen Internet).
# Ohne Pyodide:  docker build --build-arg FETCH_PYODIDE=0 ...
ARG FETCH_PYODIDE=1
RUN if [ "$FETCH_PYODIDE" = "1" ]; then node packages/sandbox/scripts/fetch-pyodide.mjs /app/pyodide; else mkdir -p /app/pyodide; fi

# ---------- Stufe 2: Laufzeit ----------
FROM node:24-bookworm-slim
ENV NODE_ENV=production \
    BH_CONFIG=/config/config.json \
    BH_DATA_DIR=/data \
    BH_HOST=0.0.0.0 \
    BH_PORT=8787 \
    BH_PYODIDE_DIR=/app/pyodide \
    BH_FONTS_DIR=/usr/local/share/fonts/firma \
    TZ=Europe/Berlin

# LibreOffice nur mit den nötigen Teilen (Konvertierung doc/xls/ppt -> docx/xlsx/pptx/pdf) plus Schriften,
# die Word-Vorlagen sauber darstellen (Carlito = Calibri, Caladea = Cambria, Liberation = Arial/Times).
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libreoffice-writer libreoffice-calc libreoffice-impress \
      fonts-liberation2 fonts-dejavu-core fonts-crosextra-carlito fonts-crosextra-caladea fonts-noto-core \
      tini ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

# Hausschriften: für LibreOffice (PDF-Umwandlung) und die Vorschau der Web-App
COPY deploy/schriften /usr/local/share/fonts/firma
RUN fc-cache -f

WORKDIR /app
COPY --from=build /app /app
RUN mkdir -p /data /config && chown -R node:node /data /app/apps/gateway

USER node
EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:${BH_PORT}/healthz || exit 1

ENTRYPOINT ["tini", "--"]
CMD ["node_modules/.bin/tsx", "apps/gateway/src/main.ts"]
