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

- **Development mode** (`auth.mode: "dev"`) signs everyone in as an administrator. It is only meant for `localhost`.
- **Prompt injection:** documents and web pages can contain text that tries to steer the agent. Permission prompts, path
  rules and the web access lists reduce the risk but do not remove it. Think twice before allowing changes without asking.
- **Server browser:** it acts with the sign-ins of the person using it. Keep the list of allowed sites short, never publish its
  debug port, and rebuild its image at least once a week, because Chromium receives security updates very often.
- **Secrets** belong in `deploy/.env` or in environment variables, never in the repository.
- **Use a separate origin:** do not run other applications under the same host name and port, because the browser grants
  folder access per origin.

The [operations manual](deploy/BETRIEB.md) (German) describes the protections in detail.
