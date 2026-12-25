# Contribute to OMH

Thank you for helping. One person maintains OMH, and it stays small on purpose. What helps most is a report of what went wrong in your real work.

Everyone here follows the [code of conduct](CODE_OF_CONDUCT.md).

## Report a bug, share an idea or ask a question

[Open an issue](https://github.com/davidch93/omh/issues/new/choose) and pick a form, or a blank issue for a question. Before you report a bug, see [when OMH isn't running](README.md#when-omh-isnt-running) and [the known limits](docs/reference/known-limits.md).

An issue stays open only if it will be built. Any other is closed with an answer, and new evidence in a comment can open it again.

**A vulnerability never goes in an issue**: [report it privately](SECURITY.md).

## Send a pull request

**Ask in an issue first**, so that you don't build what can't be merged. A small fix, such as a typo or a wrong line in the docs, needs no issue.

1. Fork the repo, and make a branch from `main`.
2. Install git and [Bun](https://bun.sh), in the version that `package.json` names under `packageManager`. Then run what CI runs:

   ```sh
   bun install
   bun run check
   ```

3. Make the change, with a test for new behaviour. [`AGENTS.md`](AGENTS.md) has the layout, the rules and how to word a commit, for people and agents alike, and [the docs index](docs/README.md#change-omh) names the page to read for each part of the code.
4. Run `bun run check` again. If you changed `packages/opencode2`, also run `bun run host-check`, which needs OpenCode but no model.
5. Open the pull request and fill in its template. The maintainer sets the labels. Until a pull request of yours has been merged, CI also waits for their approval.

**You may use a coding agent.** Read and try what it wrote before you send it: you answer for it. Leave its name out of the commits and the pull request.

## Licence

What you contribute is under OMH's [MIT licence](LICENSE), and there is nothing to sign.
