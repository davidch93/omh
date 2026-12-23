# Release OMH

This guide publishes a version. Users install OMH from a git tag, with no registry: `stable`, which each release moves, or `v<version>`, which never moves. OpenCode builds nothing when it installs one, and can't install a package that has `workspaces`, as this repo's root does. So the tag names a commit that holds only the built package, and that commit's parent is the source on `main` it was built from.

You need the Bun version that `package.json` pins, the GitHub CLI, `jq` and the OpenCode releases that `packages/opencode2/src/version.ts` supports.

## 1. Prepare the version, in a PR

1. Set `version` in `packages/opencode2/package.json`, then run `bun install`, which copies it into `bun.lock`.
2. Put its section at the top of `CHANGELOG.md`: rename `Unreleased` if it is there. A test compares both with the package.
3. If the version takes an option out, check that `REMOVED` in `packages/core/src/config.ts` has it. Then OMH ignores the option, and an upgrade never stops on it. If OMH would check less by ignoring it, leave it out of `REMOVED`: it stays an error, and the changelog says to take it out first.
4. Run `bun run check`, then `bun run host-check` on the oldest and the newest OpenCode release that OMH supports. It also installs the built package from a git tag, and upgrades it.
5. Run [the smoke test](smoke-test.md), and paste the results into the PR.

## 2. Build the package

Once the PR is merged, on an up-to-date `main`:

```sh
bun run pack
```

It installs the packages that `bun.lock` pins, commits the built package and prints the commit. No branch moves.

The commit takes its author and date from its source, so the same source gives the same commit on any machine. That is how to check a release later: check out the tag's parent and run `bun run pack`, which prints the commit that the tag names.

## 3. Tag it

Run the two commands that `bun run pack` printed. They create the tag and push it.

Then install it as a user does, in an empty OpenCode home:

```sh
export VERSION="$(jq -r .version packages/opencode2/package.json)"
(
  export HOME="$(mktemp -d)"
  git init -q "$HOME/project" && cd "$HOME/project"
  opencode plugin add "github:davidch93/omh#v$VERSION"
  opencode --standalone
)
```

In OpenCode, `/plugins` lists `omh` under TUI, and under Server with the start of the commit's id, neither with the word `failed`. The prompt box says Conductor.

## 4. Publish the notes

```sh
gh release create "v$VERSION" --verify-tag --title "v$VERSION" \
  --notes "$(awk '/^## /{n++; next} n==1' CHANGELOG.md)"
```

Never move a version's tag: OpenCode keeps the commit it installed, so users would run different code under one version. Release a new version instead.

## 5. Move `stable`

```sh
git push --force origin "v$VERSION^{commit}:refs/tags/stable"
```

Then upgrade as a user does: in a project that you have open in OpenCode, run `opencode plugin update`, and `/plugins` lists `omh` with the start of the new commit's id, without the word `failed`. Look for that word: when the new version can't load, `/plugins` lists it all the same, and the old one runs on until OpenCode restarts.

From here on, new users install this version, and `opencode plugin update` moves the others to it. So this step comes last: `stable` only ever names a release that you have installed and tried. It is the one forced push in this repo, and the rulesets for `main` and for the `v*` tags don't hold it.

**`stable` is a tag, and must never be a branch.** OpenCode follows a branch by itself, so each release would reach every user unasked, before they could read what it changes:

| The entry names                 | At each start, and every 24 hours                           | `opencode plugin check` | `opencode plugin update`      |
| ------------------------------- | ----------------------------------------------------------- | ----------------------- | ----------------------------- |
| `#v0.2.0`, a tag that stays     | nothing                                                     | `current`               | `No plugin updates available` |
| `#stable`, a tag that has moved | `/plugins` says `update available`                          | `update available`      | installs the new release      |
| a branch that has moved         | installs the new release, whatever OpenCode's `update` says | `current`, once it has  | nothing is left to do         |

Measured with `github:davidch93/omh` on OpenCode 2.5.1, 2.6.1 and 2.6.7, and [OpenCode's docs](https://opencode.ai/docs/plugins) say the same. An update takes effect at once, also over a version that failed to load. The host check holds the row of `stable`.
