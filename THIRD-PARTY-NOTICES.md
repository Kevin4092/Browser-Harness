# Third-party notices

Browser Harness itself is licensed under the [Apache License 2.0](LICENSE). The material below keeps its own license.

## Included in this repository

| What | Where | License |
|---|---|---|
| Hanken Grotesk (font), © 2021 The Hanken Grotesk Project Authors | `packages/kreide/fonts/` | SIL Open Font License 1.1, [text](packages/kreide/fonts/OFL.txt) |
| Montserrat (font), © 2024 The Montserrat.Git Project Authors | `deploy/schriften/` | SIL Open Font License 1.1, [text](deploy/schriften/Montserrat-OFL.txt) |
| Phosphor Icons (a selection, converted to Office shapes), © 2020 Phosphor Icons | `packages/documents/src/icon-paths.ts` | MIT, [text](packages/documents/PHOSPHOR-LICENSE.txt) |
| SheetJS Community Edition 0.20.3 (unmodified npm package) | `vendor/xlsx-0.20.3.tgz` | Apache 2.0, text inside the archive (`package/LICENSE`) |

SheetJS is vendored because current versions are published on the SheetJS CDN and not on the npm registry.

## Installed by `npm install`

All other libraries come from the npm registry; versions and licenses are recorded in `package-lock.json`.
Most use permissive licenses (MIT, ISC, BSD, Apache 2.0). These are worth knowing about:

| Package | License | Used for |
|---|---|---|
| `pyodide` | MPL 2.0 | Python in the browser. The additional Python packages it loads have their own licenses |
| `elkjs` | EPL 2.0 or GPL 3.0 or later | diagram layout, pulled in by Mermaid |
| `dompurify` | MPL 2.0 or Apache 2.0 | HTML sanitizing |
| `jszip` | MIT or GPL 3.0 or later | ZIP files; used here under MIT |
| `lightningcss` | MPL 2.0 | build tool only |
| `node-liblzma` | LGPL 3.0 | optional dependency of `just-bash`, used in Node only |
| `@fontsource-variable/jetbrains-mono` | OFL 1.1 | font for code blocks |

If you distribute a built version (a web bundle or a container image), you are responsible for passing on the
license texts of the libraries it contains.

## Run as separate services

`deploy/docker-compose.yml`, `deploy/Dockerfile` and `deploy/browser/Dockerfile` download these programs. They are not part of this repository
and run unmodified as separate programs.

| Program | License |
|---|---|
| Euro-Office Document Server (optional) | AGPL 3.0 |
| SearXNG | AGPL 3.0 |
| Caddy | Apache 2.0 |
| PostgreSQL (optional) | PostgreSQL License |
| Chromium (optional, inside the browser image) | BSD 3-Clause and others |
| Alpine Linux packages in the browser image, e.g. socat, BusyBox, FFmpeg, NSS, fonts | GPL 2.0, LGPL, MPL 2.0, OFL 1.1 and others; listed in the image under `/lib/apk/db/installed` |

## Trademarks

Product names mentioned in this repository belong to their owners and are used only to describe compatibility or to
compare features. This project is not affiliated with or endorsed by Anthropic, Microsoft, Alibaba Cloud, or any other
company named here.
