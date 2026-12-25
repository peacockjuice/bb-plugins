# Caffeinate for bb

Keeps a Mac awake for a set time from a button in [bb](https://getbb.app), also with the lid closed.

## Install

```sh
bb plugin install git:github.com/peacockjuice/bb-plugins@main --plugin caffeinate
```

Requires macOS and bb 0.50 or later.

## Turn on lid-closed mode (once per Mac)

Without this step only idle sleep is blocked, and closing the lid still puts the Mac to sleep.

```sh
bb caffeinate setup
```

It prints a command. Run that command in Terminal yourself. It adds `/etc/sudoers.d/bb-caffeinate`, which lets your
user run exactly two commands without a password: `pmset -a disablesleep 0` and `pmset -a disablesleep 1`.

## Use

Open **Caffeinate** in the sidebar, or use the CLI:

```sh
bb caffeinate on 8h          # or 3d, 7d
bb caffeinate on --hours 12  # any length up to 14 days
bb caffeinate on 8h --no-lid # let the lid still put the Mac to sleep
bb caffeinate on 8h --until-idle # turn off earlier, when bb threads finish
bb caffeinate status
bb caffeinate off
```

The timer keeps running when bb restarts. When it ends, normal sleep comes back.

### Turn off when bb threads finish

Tick **Turn off when bb threads finish** on the page, also while a timer runs, or start with `--until-idle`.
Caffeinate then turns off after 3 minutes in a row without work, and a Mac with a closed lid goes to sleep.
The timer stays the upper limit.

- **Work** is a thread that is starting, running or stopping, background agents, commands and workflows, and a queued
  message due within 10 minutes. Hidden threads count too.
- **Not work** is a thread that waits for your answer, and a message or retry scheduled for later.
- Closing the lid is safe in this mode: it turns lid-closed mode on, so it cannot be combined with `--no-lid`.
  Without the one-time setup above, closing the lid still puts the Mac to sleep right away.
  After the setup, untick and tick the option again to protect a running timer.
- With an external display connected, a closed Mac is not forced to sleep.
- If bb quits or its thread list cannot be read for 10 minutes, Caffeinate turns off by itself.
  A shorter bb restart changes nothing.

The plugin setting `untilIdle` turns the option on by default. An explicit `--no-lid` then starts without it.

Keep the charger plugged in and the Mac ventilated: a closed Mac in a bag can overheat.

## Uninstall

```sh
bb caffeinate off
bb plugin remove caffeinate
sudo rm /etc/sudoers.d/bb-caffeinate
```

## Develop

```sh
npm install
npx tsc --noEmit
npm test
bb plugin build
```

The tests start real shell processes, but with fake `caffeinate`, `pmset`, `sudo` and `ioreg`, so they never change the
power settings.

## License

[MIT](LICENSE). Parts of the UI come from bb and shadcn/ui, see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
