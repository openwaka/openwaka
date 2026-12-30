# Security policy

For how OpenWaka limits what the agent can do (approvals, untrusted content, the sandbox, skills, credentials and where data lives), see the [security overview](docs/security.md).

## Report a vulnerability

Do not report security problems in public issues, pull requests or discussions.

Report them privately with GitHub's private vulnerability reporting: open the repository's **Security** tab and select **Report a vulnerability** ([direct link](https://github.com/setall-ai/openwaka/security/advisories/new)). Include:

- the affected area (route, channel, agent tool, script) and the commit you tested;
- steps to reproduce, or a proof of concept;
- the impact: what an attacker can read, change or run.

Maintainers reply in the advisory and coordinate the fix and its disclosure there.

## Testing

Test against a local stack ([Docker Compose](README.md#run-with-docker-compose) or [from source](CONTRIBUTING.md#set-up)) or a deployment you own. Do not test against deployments run by others.

## Supported versions

Fixes land on `main`. Self-hosted deployments get them by redeploying from the latest `main`.
