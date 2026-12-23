# Security policy

[What OMH runs, reads, keeps and sends, and what it doesn't protect you from](docs/explanation/security.md) is on a page of its own.

## Report a hole

**[Report it privately on GitHub](https://github.com/davidch93/omh/security/advisories/new), and not in a public issue.** Only the maintainer reads it there. Say:

- which version of OMH and of OpenCode you run: `/plugins` in OpenCode shows the start of OMH's commit
- what you did, what happened, and what someone could gain by it

Take out real tokens and private code first, also from OMH's files if you attach one: [nothing in them is masked](docs/reference/files.md#what-they-say-about-your-work).

What the page above names as something that OMH doesn't protect you from is known, so a public issue is fine for that.

## Which versions get fixes

The [latest release](https://github.com/davidch93/omh/releases/latest) only. A fix comes out as a new release, and [`opencode plugin update`](README.md#upgrade) installs it. If your config names a version, as in `#v0.3.0`, change that by hand.
