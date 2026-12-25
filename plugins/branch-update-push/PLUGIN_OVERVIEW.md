## Five Git buttons in the thread header

- **Update main** fast-forwards the local copy of your base branch, in whichever
  checkout holds it. The button carries the name of your branch.
- **Merge main into this branch** fetches a base you choose and merges it into the
  thread's worktree.
- **Push** shows how many commits will be sent and waits for confirmation.
- **Force push** shows how many commits on origin will be lost, then waits two
  seconds before you can confirm. It uses `--force-with-lease`.
- **Find line author** takes `src/Button.tsx:42` and shows who last changed that
  line. Hover other lines to see their authors.

## When a merge conflicts

The dialog lists the conflicted files with a diff. Abort the merge, or start an
agent in the same worktree to resolve and commit it. The agent is told not to
push. No other button starts an agent.

## Shared branches

Force push is disabled for `main`, `master`, `develop`, `staging`, `production`,
the default branch of origin, and the base branches you set in the settings.

## Requirements

- Git, and access to origin that needs no password prompt.
- A thread whose worktree is on the machine that runs the bb server. In other
  threads the buttons are disabled; without a Git repository they are hidden.
- The Git plugin included with bb, which supplies the branch list.
