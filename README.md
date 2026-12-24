# Browser Harness

**English** · [Deutsch](README.de.md)

An AI agent for office work that runs in the browser. People open an internal web page, share a folder on their
computer, and work on their files with a language model your organization hosts itself. **Nothing to install.**
Shared knowledge collections and an Office add-in for Word, Excel, PowerPoint and Outlook are included.

![Browser Harness asks for permission before changing a file and shows the change as a tracked edit](docs/images/approval.png)

> **Language:** The user interface, the built-in prompts and the code comments are in German, and so are the detailed
> docs. An English interface does not exist yet. Contributions are welcome.

> **Status:** Early version (0.1). Read [Limitations](#limitations) before you roll it out.

## How it works

```
Browser (Edge/Chrome)                              Your server
┌──────────────────────────────────┐              ┌───────────────────────────────┐
│ Web app + agent loop (worker)    │   HTTPS      │ Gateway: sign-in, quotas,     │      ┌──────────────┐
│ Files, Python and shell run here │ ───────────► │ web search, OCR, knowledge    │ ───► │ Model server │
│ Shared local folder              │              │ SQLite or PostgreSQL          │      │ (OpenAI API) │
└──────────────────────────────────┘              └───────────────────────────────┘      └──────────────┘
```

- **The agent loop runs in the browser.** What the agent reads goes through your gateway to the model server you
  configure. The gateway does not store conversations or files, with the exceptions described in the
  [operations manual](deploy/BETRIEB.md) (German, section 7): knowledge entries and personal data that users save
  themselves, and optional feedback cases.
- **You approve changes.** By default the agent asks before every change and shows a preview. Deleted files go to a
  trash folder, and you can rewind to earlier steps.
- **Any model with an OpenAI-compatible API** and tool calling, for example through vLLM or SGLang.

## Quick start (no GPU needed)

Requires Node.js 22 or later; 26 is recommended and is what the Docker image uses.

```bash
git clone https://github.com/Kevin4092/Browser-Harness.git
cd Browser-Harness
npm install
npm run dev:gateway      # terminal 1: gateway on http://localhost:8787
npm run dev:web          # terminal 2: web app on http://localhost:5180
```

Open <http://localhost:5180/?demo=1> in Chrome or Edge. This loads a sample folder.

Without a real model, a rule-based **test model** answers. It is not an AI and only understands a few German phrases,
but it triggers real tool calls. Try:

- `liste die Dateien` (list the files)
- `lies notiz.txt` (read a file)
- `ersetze "Dienstag" durch "Mittwoch" in notiz.txt` (replace text)
- `python: print(1+1)`
- `shell: ls -la`

In development mode everyone is signed in as an administrator, and the gateway only listens on `127.0.0.1`. Never expose
this mode to a network.

To use a real model, open **Verwaltung → Modelle und Dienste** (administration) in the app, or copy `apps/gateway/config.example.json` to `apps/gateway/config.json` and adjust it. The example is a
production configuration: for local use set `auth.mode` to `dev`, remove `publicUrl`, and remove the services you do not run.

## Running it for your organization

`deploy/` contains a Docker Compose setup with the gateway, SearXNG for web search, Caddy for TLS, and optionally an office
editor and a browser that runs on the server. Sign-in works with OpenID Connect (Entra ID, Keycloak, Zitadel and others), GitHub, or OAuth 2.0.

```bash
cd deploy
cp .env.example .env     # fill in host name, secrets and sign-in
docker compose up -d --build
```

The [operations manual](deploy/BETRIEB.md) (German) covers configuration, sign-in, models, capacity, privacy and
troubleshooting.

## What is in the box

| Part | Folder | Contents |
|---|---|---|
| Web app | `apps/web` | Main interface (PWA): chat, file tree, previews, knowledge, assistants, scheduled tasks, administration |
| Gateway | `apps/gateway` | Sign-in, model proxy with queue and quotas, web search and fetch, OCR, embeddings, MCP proxy, knowledge collections, central Word and PowerPoint templates, browser sessions |
| Deep research | `packages/tools/src/research` | `/recherche <question>`: you approve a plan, then a fixed flow searches the web, files, knowledge and open browser tabs. Every quote is checked against its source |
| Browser next to the chat | `deploy/browser`, `apps/gateway` | Optional: a Chromium on your server that people see live and operate themselves. The agent reads pages of allowed sites (charts as an image), fills in whole forms at once, saves tables across all pages and detail pages as Excel, and asks before anything is submitted |
| Office add-in | `apps/office-addin` | Task pane for Word, Excel, PowerPoint and Outlook. It drafts e-mails but never sends them |
| Command line | `apps/cli` | The agent without an interface, for automated runs |
| Agent core | `packages/agent-core` | Agent loop, permissions, hooks, sub-agents, plan mode, checkpoints, context compaction, skills |
| Tools | `packages/tools` | Files, search, Office documents, PDF, e-invoices, mail merge, calendar, web, knowledge, MCP |
| Documents | `packages/documents` | Reads PDF, Word, Excel, PowerPoint, ODF and e-mail; creates DOCX, XLSX, PPTX and PDF |
| Sandbox | `packages/sandbox` | Python (Pyodide) and a simulated shell (just-bash) on the shared folder |
| File system | `packages/fs` | File System Access API, in-memory and Node variants |
| Model client | `packages/model-client` | OpenAI-compatible client with streaming and tool calls |
| Evaluations | `evals` | 16 office tasks with reference solutions for comparing models |
| Deployment | `deploy` | Dockerfile, Compose, browser policies, operations manual |

## Plugins

Browser Harness is built for local models and stays that way. If you need something of your own, add it as a plugin instead of
changing the source. A plugin is a folder with a `plugin.json` and a JavaScript module, kept outside this repository. It can

- offer additional models, with an access key you can change while the gateway runs,
- serve its own pages under `/plugins/<name>/`, behind the regular sign-in and for administrators only by default,
- store small values, secrets encrypted.

Set `BH_PLUGINS_DIR` to the folder that holds your plugins; without it nothing changes. Models that send data to an outside
service are labelled as external, and a plugin model never becomes the default model.

**Keeping your own plugins and still getting updates:** leave your mirror or fork of this repository unchanged, keep the plugins
in a separate repository or branch, and copy them into an image derived from the gateway image. Updating is then: pull,
build the gateway image, build your derived image.

Plugins are trusted server code with all the rights of the gateway. Install only what you have reviewed.
Interface, example and Dockerfile: [docs/PLUGINS.md](docs/PLUGINS.md) (German).

## Limitations

- Writing to local folders requires a Chromium browser (Edge, Chrome). Firefox and Safari work in a restricted upload mode.
- The agent cannot start real programs (no git, npm or system commands). Python and the shell are sandboxed in the browser.
- Scheduled tasks and research only run while the tab is open.
- The Office add-in has been tested against a simulated Office, not against real Office.
- The gateway's Docker image has been built and tested, including Pyodide, on Node 26. The full Compose setup with
  sign-in, TLS and a real model has seen little use so far, so test it yourself before a rollout.
- Results depend on the model. Measure yours with the [evaluations](evals/README.md) first.
- The server browser has been tested with sample pages, not yet with a real Confluence or a company single sign-on. Downloads,
  file uploads and WebGL do not work in it. It recognizes buttons that trigger something by their label, which is a precaution
  and not a guarantee.
- Research reports can contain errors. A quote check only shows that the source says it, not that it is true.
- Files and web pages can contain text that tries to manipulate the agent (prompt injection). Approvals reduce the risk
  but do not remove it.

## Development

```bash
npm test                      # all tests
npm run typecheck
npm run build                 # web app and Office add-in
npm run evals -- --reference  # check the evaluation framework without a model
```

More documentation (German): [concept and architecture](PLAN.md) · [interface design](DESIGN.md) ·
[feature comparison with Claude Code](docs/ABGLEICH-CLAUDE-CODE.md) · [ideas](docs/IDEEN.md) · [plugins](docs/PLUGINS.md)

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to contribute. Please report vulnerabilities privately as described in
[SECURITY.md](SECURITY.md).

## License

[Apache License 2.0](LICENSE). Fonts and bundled libraries keep their own licenses, see
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

This project is not related to [browser-use/browser-harness](https://github.com/browser-use/browser-harness), which
lets coding agents control a Chrome browser. It is also not affiliated with Anthropic.
