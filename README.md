# Caffeinate for bb

Keeps a Mac awake for a set time from a button in [bb](https://getbb.app), also with the lid closed.

## Install

```sh
bb plugin install https://github.com/peacockjuice/bb-plugin-caffeinate.git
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
bb caffeinate status
bb caffeinate off
```

The timer keeps running when bb restarts. When it ends, normal sleep comes back.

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
bb plugin build
```

## License

[MIT](LICENSE). Parts of the UI come from bb and shadcn/ui, see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
