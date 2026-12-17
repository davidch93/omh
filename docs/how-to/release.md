# Release OMH

This guide publishes a version. Users install OMH from a git tag, with no registry. OpenCode builds nothing when it installs one, and can't install a package that has `workspaces`, as this repo's root does. So the tag names a commit that holds only the built package, and that commit's parent is the source on `main` it was built from.

You need Bun, the GitHub CLI and the OpenCode releases that `packages/opencode2/src/version.ts` supports.

## 1. Prepare the version, in a PR

1. Set `version` in `packages/opencode2/package.json`.
2. Put the same version in the README's install command and in the example in `docs/reference/configuration.md`.
3. Add its section at the top of `CHANGELOG.md`. A test compares the three with the package.
4. Run `bun run check` and `bun run host-check`, which also installs the built package from a git tag.
5. Run [the smoke test](smoke-test.md), and paste the results into the PR.

## 2. Build the package

Once the PR is merged, on an up-to-date `main`:

```sh
bun run pack
```

It commits the built package and prints the commit. No branch moves.

## 3. Tag it

Run the two commands that `bun run pack` printed. They create the tag and push it.

Then install it as a user does, in an empty OpenCode home:

```sh
export VERSION=0.1.0
(
  export HOME="$(mktemp -d)"
  git init -q "$HOME/project" && cd "$HOME/project"
  opencode plugin add "github:davidch93/omh#v$VERSION"
  opencode --standalone
)
```

In OpenCode, `/plugins` lists `omh` with the start of the commit's id, and without the word `failed`. `/agents` lists `conductor`.

## 4. Publish the notes

```sh
gh release create "v$VERSION" --verify-tag --title "v$VERSION" \
  --notes "$(awk '/^## /{n++; next} n==1' CHANGELOG.md)"
```

Never move a published tag: OpenCode keeps the commit it installed, so users would run different code under one version. Release a new version instead.
