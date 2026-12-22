# Security policy

## Reporting a vulnerability

Please **do not open a public issue**. Report it privately on GitHub: on the
[Security tab](https://github.com/Kevin4092/Browser-Harness/security) choose **Report a vulnerability**.
English and German are both fine.

Helpful details are the affected part (web app, gateway, add-in), the steps to reproduce, and the possible impact.
Please do not include real company data.

This is a volunteer project, so there is no guaranteed response time. Please give us a reasonable amount of time to
publish a fix before you disclose the problem.

## Supported versions

There are no maintained release branches yet. Fixes go to the `main` branch only.

## Things to know when running it

- **Development mode** (`auth.mode: "dev"`) signs everyone in as an administrator. It is only meant for `localhost`, and the
  gateway refuses to start with it on any other address unless `BH_DEV_OFFEN=1` is set.
- **Prompt injection:** documents and web pages can contain text that tries to steer the agent. Permission prompts, path
  rules and the web access lists reduce the risk but do not remove it. Think twice before allowing changes without asking.
- **Folder settings:** a folder can bring its own permission rules and scripts (`.harness/`, `.claude/`). They only take effect
  after the person confirms that they trust the folder. Say yes only if you know where the settings come from.
- **Command line:** Python is off by default. With `--python` it runs in a restricted process, but its network access is only
  blocked on Node.js 25 or later.
- **Additional identity providers:** their users count as external. They do not see company-wide content, but they can use the
  configured MCP servers, so do not add outside organizations if those servers expose internal data.
- **Server browser:** it acts with the sign-ins of the person using it. Keep the list of allowed sites short, never publish its
  debug port, and rebuild its image at least once a week, because Chromium receives security updates very often.
- **Secrets** belong in `deploy/.env` or in environment variables, never in the repository.
- **Use a separate origin:** do not run other applications under the same host name and port, because the browser grants
  folder access per origin.

The [operations manual](deploy/BETRIEB.md) (German) describes the protections in detail.
