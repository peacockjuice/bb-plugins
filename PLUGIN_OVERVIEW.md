Start a timer before you leave, and the Mac stays up until it ends, so agents keep working and remote access stays available.

## What you get

- A **Caffeinate** page in the sidebar with buttons for 8 hours, 3 days and 7 days.
- Lid-closed mode, which also stops the sleep that closing the lid causes.
- `bb caffeinate on`, `off` and `status`, with any length up to 14 days through `--hours`.
- A skill, so you can ask an agent to keep the Mac awake.

## How it works

The plugin runs the `caffeinate` tool that ships with macOS. The timer keeps running when bb restarts, and normal sleep comes back when it ends.

## Lid-closed mode

macOS needs root to ignore the lid. `bb caffeinate setup` prints a command that you run once in Terminal. It adds a sudoers rule for exactly two commands: `pmset -a disablesleep 0` and `pmset -a disablesleep 1`. Without it, only idle sleep is blocked.

## Requirements

macOS. Keep the charger plugged in and the Mac ventilated: a closed Mac in a bag can overheat.
