The **Registry** page in the sidebar puts global agent skills and installed bb plugins in one list, so you can check what you run and where it came from.

## What you get

- One searchable list, with filters by source and status. Tabs separate skills, plugins and updates.
- Details for each entry: version, commit, file location, and the agents a skill works with.
- **Check for updates**, which compares linked skills with their GitHub source and asks bb about plugin updates. It installs nothing.
- Update and restore for shared skills. The previous version is kept and can be restored from the same row.
- `bb registry list`, `check` and `track`, and a skill so that an agent can run them for you.

## How it works

Skills in `~/.agents/skills` have no record of their origin. Paste the address of a public GitHub repository, and the registry links every installed skill whose files match it. Nothing is downloaded at that point.

An update shows the exact commit and waits for your confirmation. The files are verified before they replace the current folder. If you edited a skill, its update is blocked.

Plugin updates go through bb, which picks the compatible version. The new version runs with full plugin permissions.

## Limits

- It covers global skills on the machine that runs the bb server, not skills inside a project.
- Skill sources must be public GitHub repositories. A skill can have up to 200 files and 12 MB.
- GitHub limits anonymous requests. The commands accept `--gh` to read through an authenticated GitHub CLI, which is a separate install.
