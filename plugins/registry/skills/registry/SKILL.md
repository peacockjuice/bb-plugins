---
name: registry
description: "Inspect the local bb skills and plugin registry, check updates on request, or link already-installed shared skills to public GitHub sources."
---

Use `bb registry list --json` to inspect the global inventory, including update and runtime status. Use `bb registry check` on a request to check updates. It contacts bb plugin sources and public GitHub repositories. It installs nothing.

To connect an installed skill to its public source, run `bb registry track https://github.com/owner/repo` or supply a GitHub tree URL for one folder. Only matching files in `~/.agents/skills` get linked. After adding a source, run `bb registry check`.

If GitHub rate-limits anonymous reads, `bb registry track <URL> --gh` and `bb registry check --gh` can use an authenticated GitHub CLI on the bb server for that command. Skill sources must still be public.

Open **Registry** in the sidebar to review individual changes, update, or restore a shared skill. Plugin updates use bb's compatible version selection. For details, open the plugin's management page from the row. The registry never overwrites modified skills. Backups live in `~/.agents/registry-backups` outside the discovery paths. Only the latest backup is available for one-click restore. This registry runs on the bb server machine and covers global skills, not project-local ones.
