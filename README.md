# bb-plugins

Plugins for [bb](https://getbb.app), the agentic IDE. Each one lives in its own folder under `plugins/` and installs on
its own.

| Plugin | What it does |
| --- | --- |
| [Caffeinate](plugins/caffeinate) | Keeps a Mac awake for 8 hours, 3 days or 7 days, also with the lid closed. It can turn off by itself when bb threads finish |
| [Branch Update & Push](plugins/branch-update-push) | Git buttons in the thread header: update the base branch, merge it, push, force-push, and find who last changed a line |
| [Skill & Plugin Registry](plugins/registry) | One page for your global agent skills and bb plugins: where each came from, its version, updates, and restore for skills |

## Install

Add the collection to bb once, as a plugin marketplace:

```sh
bb marketplace add git:github.com/peacockjuice/bb-plugins@main
```

The plugins then show up in Settings → Plugins and install by id:

```sh
bb plugin install caffeinate@peacockjuice
bb plugin install branch-update-push@peacockjuice
bb plugin install registry@peacockjuice
```

Or install one straight from git:

```sh
bb plugin install git:github.com/peacockjuice/bb-plugins@main --plugin caffeinate
```

Each plugin tracks `main`: `bb plugin outdated` shows new commits, and `bb plugin update <id>` applies them. bb builds a
plugin on install.

## Requirements

- Caffeinate: macOS, bb 0.50 or later. Lid-closed mode needs a one-time setup in Terminal.
- Branch Update & Push: bb 0.48 or later, Git, and access to origin that needs no password prompt.
- Skill & Plugin Registry: bb 0.52 or later. GitHub CLI is optional.

## Develop

See [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE). Each plugin includes UI code from bb and shadcn/ui, also under MIT. See the `THIRD-PARTY-NOTICES.md` in
its folder.
