# Release OMH

This guide publishes a version. Users install OMH from a git tag, with no registry. OpenCode builds nothing when it installs one, and can't install a package that has `workspaces`, as this repo's root does. So the tag names a commit that holds only the built package, and that commit's parent is the source on `main` it was built from.

You need the Bun version that `package.json` pins, the GitHub CLI, `jq` and the OpenCode releases that `packages/opencode2/src/version.ts` supports.

## 1. Prepare the version, in a PR

1. Set `version` in `packages/opencode2/package.json`, then run `bun install`, which copies it into `bun.lock`.
2. Put the same version in the README's install command and in the example in `docs/reference/configuration.md`.
3. Put its section at the top of `CHANGELOG.md`: rename `Unreleased` if it is there. A test compares all of these with the package.
4. Run `bun run check`, then `bun run host-check` on the oldest and the newest OpenCode release that OMH supports. It also installs the built package from a git tag.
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

Never move a published tag: OpenCode keeps the commit it installed, so users would run different code under one version. Release a new version instead.
