# Skill & Plugin Registry

A [bb](https://getbb.app) page that lists your global agent skills and installed bb plugins, shows where each one
came from, and updates or restores shared skills.

![The Registry page with skills linked to their GitHub source](screenshots/registry.png)

## Install

```sh
bb plugin install git:github.com/peacockjuice/bb-plugins@main --plugin registry
```

Requires bb 0.52 or later.

## Use

Open **Registry** in the sidebar.

- The tabs **All**, **Skills**, **Plugins** and **Updates** keep your search and filters. Search covers the name,
  description, source, agent, version and the start of a commit hash (four characters or more). Press Esc to clear it.
- **Filters** → **Shared skills** shows only `~/.agents/skills`. A symbolic link to the same file does not add a second
  entry. A skill in the shared folder counts as working with Codex and Qwen Code, and with Claude Code when
  `~/.claude/skills` links to it. The registry does not check that these agents are installed.
- Click a row for its description, version, location and actions. **Manage in bb** opens the plugin's own page. Skills
  that come with a plugin update together with it.
- **Check for updates** contacts public GitHub and, through bb, the plugin sources. It installs nothing. Failed checks
  and local edits are under **Filters** → **Needs attention**.

## Link skills to GitHub

Put a skill in `~/.agents/skills/<name>/`. **GitHub source** then matches installed skills with the folders of a public
repository by name, file list, content and executable bits. It also accepts skills that lost their executable bits in a
ZIP install. Linking downloads no skills and changes no files.

Use a repository address for a whole set, or the address of one folder. If the default branch has moved on, use an
address with the exact commit you installed. Later checks follow the default branch. To change a source, open the row and
press **Unlink source**. The files stay, but the restore button goes away.

```sh
bb registry list --json
bb registry track https://github.com/mattpocock/skills
bb registry track https://github.com/mattpocock/skills/tree/main/skills/engineering/tdd
bb registry check
```

## How an update works

A check reads the current commit and file tree of each repository. Changes in other folders do not count as an update.

The new version downloads into `~/.agents/registry-backups/`. The registry verifies the files of the chosen commit, the
skill's name and your local copy, and only then swaps the folders. If you edited the skill, the swap is blocked. The
previous folder stays in the backup directory, and **Restore** brings it back. Older backups are not deleted
automatically. Links from `~/.claude/skills` keep working.

For a plugin, bb checks the compatible release again and installs only the version you confirmed. Built-in plugins update
with bb. The registry does not update itself: use its page in bb.

Review the changes on GitHub before you install. Plugin code runs with bb's permissions, and skill instructions and
scripts can change what your agents do.

## GitHub limits

Reads are anonymous by default. If GitHub rate-limits them, add `--gh` to `bb registry track <URL>` or
`bb registry check`. That command then reads repository data through the authenticated GitHub CLI on the bb server. The
registry stores no tokens. The flag does not affect the page, file downloads or plugin checks.

## Limits

- Private repositories, submodules, symbolic links inside a skill, unusual paths, very large repositories, and skills
  over 12 MB or 200 files are not supported.
- Skills inside a project are not listed.

## Develop

```sh
npm install --include=dev
npm run typecheck
npm test
npm run build
```

`REGISTRY_LIVE=1 npm test` also updates and restores a real public skill in a temporary folder. `REGISTRY_LIVE=gh` does
the same through the GitHub CLI. The downloaded scripts are never run.

## License

[MIT](LICENSE). Parts of the UI come from bb and shadcn/ui, see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
