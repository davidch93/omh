# Security policy

## Report a vulnerability

**[Report it privately on GitHub](https://github.com/davidch93/omh/security/advisories/new), and not in a public issue.** Only the maintainer reads it there. Say:

- which OpenCode you run, from `opencode --version`, and which OMH: `/plugins` in OpenCode shows the start of its commit
- what you did, what happened, and what someone could gain by it

Take out real tokens and private code first, also from OMH's files if you attach one: [nothing in them is masked](docs/reference/files.md#what-they-say-about-your-work).

## What counts as a vulnerability

OMH breaks what [the security page](docs/explanation/security.md) says about what it runs, reads, keeps and sends. For example, the Critic can change a file, or another account on your machine can open OMH's own files.

These go elsewhere:

- **A push that went out unchecked** is a bug, so [open an issue](https://github.com/davidch93/omh/issues/new/choose). OMH's guard is [no security boundary](docs/explanation/security.md#what-it-doesnt-protect-you-from).
- **Anything else that OMH [doesn't protect you from](docs/explanation/security.md#what-it-doesnt-protect-you-from)** is known, so a public issue is fine for it.
- **A vulnerability in OpenCode itself** goes to OpenCode. Read [its policy](https://github.com/anomalyco/opencode/security/policy) first: it takes no report that AI wrote, and bans whoever sends one.

## What happens next

The maintainer answers in your report. One person maintains OMH, so no reply time is promised. Once a fix is released, the report is published, with your name if you want it there.

## Which versions get fixes

The [latest release](https://github.com/davidch93/omh/releases/latest) only. A fix comes out as a new release, and [`opencode plugin update`](README.md#upgrade) installs it. If your config names a version, as in `#v<version>`, change that by hand.
