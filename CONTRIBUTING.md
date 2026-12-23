# Contributing

Thanks for your interest. Issues and pull requests are welcome in **English or German**.

## Before you start

- **Bugs:** open an issue with steps to reproduce. Do not attach real company documents, make a small example instead.
- **Larger changes:** open an issue first so we can agree on the direction.
- **Security problems:** do not open an issue, see [SECURITY.md](SECURITY.md).

## Setup

You need Node.js 22 or later; 26 is recommended (`.nvmrc`).

```bash
npm install
npm run dev:gateway      # terminal 1
npm run dev:web          # terminal 2, then open http://localhost:5180/?demo=1
```

The built-in test model is enough for most interface and tool work. No GPU is needed.

## Before you open a pull request

There is no automated CI yet, so please run the checks yourself:

```bash
npm test
npm run typecheck
npm run build
npm run evals -- --reference
```

The gateway tests run on SQLite. If you touch database code, also run them against a throwaway PostgreSQL
(each test uses its own schema): `BH_TEST_DATABASE_URL=postgres://user:password@127.0.0.1:5432/db npx vitest run apps/gateway`.
The full run opens close to 100 connections, so start the test server with `-c max_connections=300`.
Database changes go into `apps/gateway/src/db-schema.ts` as a new migration, for both databases.

Add tests for changed behavior. They run in Node (Vitest), so keep logic in plain functions rather than in components.

## Conventions

- **Language:** interface text, prompts, code comments and commit messages are in German at the moment. If you do not speak
  German, write English and say so in the pull request, and we will translate it.
- **Interface text:** friendly and factual, informal "du", no emojis.
- **Design:** follow [DESIGN.md](DESIGN.md). Use the existing design tokens, no fixed colors.
- **No external requests:** the web app must not load anything from other servers. Libraries, fonts and images come from
  the gateway, and the content security policy enforces this.
- **Privacy:** the gateway must not store or log conversations or file contents.
- **Test data:** invented names and companies only, with `.example` addresses.
- **Dependencies:** add them sparingly. Their license must be compatible with Apache 2.0. If you add files from others to the
  repository, list them in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

New evaluation tasks are very useful. [evals/README.md](evals/README.md) (German) explains how to write them.

## License of contributions

The project is licensed under the [Apache License 2.0](LICENSE). Unless you state otherwise, contributions you submit are
licensed under the same terms (section 5 of the license). Only submit work that you have the right to contribute.

Please be respectful. Maintainers may remove comments and contributions that insult or harass others.
