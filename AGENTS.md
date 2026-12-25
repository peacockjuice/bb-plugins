# Working in this repo

A collection of bb plugins. Each folder in `plugins/` is a standalone plugin with its own `package.json`, lockfile and
`node_modules`; there is no root package. `.bb/plugins.json` indexes them for `bb plugin install --plugin <name>` and for
the public marketplace crawler. `marketplace.json` lists them as the `peacockjuice` marketplace. Keep its `displayName`,
`description`, `icon` and `tags` in step with each plugin's `package.json`.

Everything in this repository is in English: interface, code, docs and commits.

## Develop a plugin

```sh
cd plugins/<name>
npm install --include=dev
bb plugin install path:$PWD      # once
bb plugin dev                    # rebuild and reload on save
```

A reload updates the UI bundle, but an open bb window keeps the old one until it reloads (⌘R).

Check before you commit:

```sh
npx tsc --noEmit
npx vitest run
bb plugin build
bb plugin publish --check
```

`dist/` and `node_modules/` are not committed: bb builds git and path installs itself.

## Plugin ids

The folder name is the plugin id. A new id is a new plugin for bb, with empty settings and a new marketplace listing.

## Releases

- One logical change per commit. The subject says what changed for the user.
- Bump `version` in the plugin's `package.json` and `package-lock.json` when it ships a change.
- A release is the tag `<name>/vX.Y.Z`, for example `caffeinate/v0.2.0`. The marketplace reads only the highest stable
  tag, never `main`. A tag without `v` or without the folder name is not listed.
- Never move a published tag. Ship a fix as a new version.
- The GitHub topic `bb-plugin` on the repository keeps the plugins listed.

## Private data

The repository is public. Keep real skill lists, project names, home paths and emails out of code, tests and screenshots.
Commit with the GitHub noreply address.

## Licences

Everything is MIT. When you copy a component from bb or another project, add it to that plugin's
`THIRD-PARTY-NOTICES.md`.
