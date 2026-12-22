---
name: caffeinate
description: Keep the user's Mac awake (also with the lid closed) with `bb caffeinate`. Use when the user is about to leave, loses connection when the Mac sleeps, or asks to start, check, or turn off Caffeinate.
---

# Caffeinate

- `bb caffeinate on 8h|3d|7d` starts it (`--hours <n>` for a custom length, `--no-lid` to skip lid-close protection).
- `bb caffeinate off` stops it and restores normal sleep.
- On the Caffeinate page, **Off** beside the duration buttons stops the current timer.
- `bb caffeinate status` shows time left and whether lid-closed mode works.
- `bb caffeinate setup` prints the one-time sudoers command the user must run themselves; never run sudo for them.

Without that setup, only idle sleep is blocked and closing the lid still sleeps the Mac. Tell the user so.

When reporting an active timer in BB chat, and only if the Generative UI plugin is installed (the chat renders `ui` blocks), include this button in the final reply. Its message asks you to run `bb caffeinate off`. After stopping, report the command result.

```ui
Card("Caffeinate", [Button("Off", Send("Turn off Caffeinate on this Mac."))])
```
