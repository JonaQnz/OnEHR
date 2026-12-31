# Security

## Report a vulnerability

Please do not open a public issue. Report it privately on GitHub:
[Report a vulnerability](https://github.com/JonaQnz/OnEHR/security/advisories/new). Only the maintainers can read it.

Helpful are

- the version or commit,
- the steps that lead to the problem, and what somebody could do with it,
- the relevant settings, for example the sign-in method and the plugins that are switched on.

**Never send patient data, passwords or tokens.** An example with invented patients is enough; the
[demo](docs/demo.md) is a good place to reproduce a problem.

onEHR is a small open-source project. Reports are taken seriously, but there is no guaranteed response time and no bug bounty.

## Supported versions

Fixes go into the newest version. While onEHR is a beta, older versions do not receive any.

## What onEHR protects, and what it does not

- Form scripts are treated as foreign code and run isolated. A way out of this isolation is a vulnerability.
- **Plugins are trusted code** and run with all rights of the server. What an installed plugin can do is not a vulnerability;
  getting one installed without an administrator is. See the [security model](docs/security/scripts-and-plugins.md).
- Every signed-in user can open every patient of the installation. This and other limits are listed under
  [known limits](docs/limitations.md).
- The demo has accounts without a password, and the stack in `docker-compose.yml` has known ones. Both are meant for one
  computer and listen on `127.0.0.1` only.

To run onEHR for others, follow the [deployment guide](docs/deployment.md): HTTPS in front, passwords of your own, regular
backups. The beta is meant for test systems with invented patients.
