# Branch Update & Push

A [bb](https://getbb.app) plugin that adds five Git buttons to the thread header.
Git runs on the bb server. Only **Resolve conflict** starts an agent.

## Buttons

| Button | What it does |
| --- | --- |
| **Update main** | Runs `git pull --ff-only` in the checkout that holds the branch, or `git fetch origin main:main` if none does. The button carries the branch's name. |
| **Merge main into this branch** | Fetches the base you choose and merges it into the thread's worktree. No rebase, no squash. |
| **Push** | Shows how many commits origin lacks. Sends them after you confirm. |
| **Force push** | Shows how many commits on origin will be lost. Sends with `--force-with-lease` after a two-second delay and your confirmation. |
| **Find line author** | Takes `src/Button.tsx:42` and shows who last changed that line, with the commit and date. |

Every action opens a dialog with the Git commands, their output and the result.

The buttons are hidden in threads without a Git repository. They are disabled,
with the reason in the tooltip, when the worktree is on another machine or no
branch is checked out. Without a remote named `origin`, only **Find line author**
works.

## Install

```sh
bb plugin install git:github.com/peacockjuice/bb-plugins@main --plugin branch-update-push
```

Requires bb 0.48 or later (tested on 0.52), Git, and access to origin that needs no password
prompt. The branch list comes from the Git plugin included with bb.

## Which branch is the base

By default it is the default branch of origin (`origin/HEAD`). If that is not
known locally, the plugin takes the first of `main`, `master`, `develop`,
`staging`, `production` that exists on origin.

To use another branch for **Update** in one project, open the merge dialog →
**Project settings**, choose the branch and press **Save for project**.

## Settings

| Key | Default | Meaning |
| --- | --- | --- |
| `projectBranches` | `{}` | JSON object: project ID → branch that **Update** updates |
| `defaultBase` | empty | Base preselected in the merge dialog; empty means the default branch of origin |
| `providerId`, `model`, `reasoningLevel` | empty | Agent that resolves conflicts; empty means the project's defaults |
| `prompt` | see settings | Instructions for that agent |

## Safety

- **Update** never creates a merge commit. It stops on edited tracked files and on
  diverged history. Untracked files stay; Git refuses to overwrite them.
- **Merge** needs a clean tree without untracked files. If a Git hook or commit signing stops the merge,
  the plugin undoes it and shows the message.
- **Push** stops before confirmation when origin has commits your branch lacks. After
  an amend or rebase, use **Force push**; otherwise merge the branch from origin.
- A confirmation covers one commit, branch and push URL. It works once and
  expires after five minutes. Tags are not sent.
- **Force push** is disabled for `main`, `master`, `develop`, `staging`,
  `production`, the default branch of origin, `defaultBase` and the project's
  **Update** branch.
- Fetch, merge and push stop after 10 minutes, other Git commands after one.
- Passwords in HTTP URLs are removed from logs. Logs stay in memory, up to 24,000
  characters per thread, until the plugin reloads.

## Conflicts

The dialog lists the conflicted files and shows up to 32,000 characters of the
diff. **Abort merge** runs `git merge --abort`. **Resolve conflict** starts a
thread in the same worktree. Its prompt holds the file list and that diff, so they
go to your agent provider. It tells the agent to resolve, stage and commit, and not
to push.

Closing the dialog keeps the conflict. Press the merge button again to see it, open
the resolver thread or abort. Merges started outside the plugin are not touched.

## Limits

- Only the remote named `origin`, with a single push URL.
- When origin has separate fetch and push URLs, the first push of a new branch
  counts its whole history instead of only the new commits.
- **Find line author** reads tracked UTF-8 files up to 256 KiB and 20,000 lines.
- Two operations never run at once in one repository, but the plugin does not know
  about Git commands you run elsewhere.

## Development

```sh
npm install
npm test            # real Git in temporary repositories
npm run check-types
npm run build
```

The tests replace the agent with a stub, so they do not show that an agent
resolves a real conflict.

## License

[MIT](./LICENSE). Third-party code: [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md).
