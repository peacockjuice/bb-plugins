---
name: caffeinate
description: Keep the user's Mac awake (also with the lid closed) with `bb caffeinate`. Use when the user is about to leave, loses connection when the Mac sleeps, or asks to start, check, or turn off Caffeinate.
---

# Caffeinate

- `bb caffeinate on 8h|3d|7d` starts it (`--hours <n>` for a custom length, `--no-lid` to skip lid-close protection).
- `bb caffeinate on 8h --until-idle` also turns it off 3 minutes after the last bb thread finishes, and a Mac with a closed lid then goes to sleep. The time stays the upper limit. Use it when the user wants the Mac awake only until the threads are done. It needs lid-close protection, so it cannot be combined with `--no-lid`.
- `bb caffeinate off` stops it and restores normal sleep.
- On the Caffeinate page, **Off** beside the duration buttons stops the current timer.
- `bb caffeinate status` shows time left, whether lid-closed mode works and, with `--until-idle`, how many threads still work or how long until it turns off.
- To change this for a running timer without a restart, the user ticks **Turn off when bb threads finish** on the Caffeinate page; `on` always starts a new timer.
- `bb caffeinate setup` prints the one-time sudoers command the user must run themselves; never run sudo for them.

A thread that waits for the user's answer does not keep the Mac awake in `--until-idle` mode. Your own running thread does.

Without that setup, only idle sleep is blocked and closing the lid still sleeps the Mac. Tell the user so.

When reporting an active timer in BB chat, and only if the Generative UI plugin is installed (the chat renders `ui` blocks), include this button in the final reply. Its message asks you to run `bb caffeinate off`. After stopping, report the command result.

```ui
Card("Caffeinate", [Button("Off", Send("Turn off Caffeinate on this Mac."))])
```
