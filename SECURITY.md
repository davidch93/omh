# Security policy

## Report a hole

**[Report it privately on GitHub](https://github.com/davidch93/omh/security/advisories/new), and not in a public issue.** Only the maintainer reads it there. Say:

- which OpenCode you run, from `opencode --version`, and which OMH: `/plugins` in OpenCode shows the start of its commit
- what you did, what happened, and what someone could gain by it

Take out real tokens and private code first, also from OMH's files if you attach one: [nothing in them is masked](docs/reference/files.md#what-they-say-about-your-work).

## What counts as one

A hole breaks what [the security page](docs/explanation/security.md) says about what OMH runs, reads, keeps and sends. For example, the Critic can change a file, or another account on your machine can open OMH's own files.

- **What that page says OMH doesn't protect you from** is known, so a public issue is fine for it.
- **A hole in OpenCode itself** goes to [OpenCode](https://github.com/anomalyco/opencode/security).

## What happens next

The maintainer answers in your report. One person maintains OMH, so no reply time is promised. Once a fix is released, the report is published, with your name if you want it there.

Only the [latest release](https://github.com/davidch93/omh/releases/latest) gets fixes. A fix comes out as a new release, and [`opencode plugin update`](README.md#upgrade) installs it. If your config names a version, as in `#v0.3.0`, change that by hand.
