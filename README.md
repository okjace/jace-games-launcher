# Jace Games Launcher

**Every game in one launcher.** Free, open source, and light: it uses your system's own web view
instead of bundling a browser, so it starts fast and uses little memory.

**Website:** https://game.jace.company

## Download

| System | File |
| --- | --- |
| Windows 10/11 | `JaceGamesLauncher-windows-x64-setup.exe` |
| Mac with Apple Silicon (M1 and newer) | `JaceGamesLauncher-macos-arm64.dmg` |
| Mac with Intel | `JaceGamesLauncher-macos-x64.dmg` |
| Linux | `JaceGamesLauncher-linux-x86_64.AppImage` |

Get them from [the latest release](https://github.com/okjace/jace-games-launcher/releases/latest).

- **Windows:** run the setup file. A setup wizard installs it for you (no admin needed), adds
  Start menu and desktop shortcuts, and lists it under Settings → Apps so you can uninstall it.
- **Mac:** open the .dmg and open the app; it offers to put itself in Applications. The app isn't
  notarized yet, so the first time, right-click it and choose **Open**.
- **Linux:** `chmod +x` the AppImage and run it. It offers to install itself in `~/Applications`
  with a menu entry and a desktop shortcut.

## What it does

- **Library:** everything you play in one place, with favorites, search and playtime.
- **Steam:** finds the games you've installed with Steam (it reads Steam's library files; nothing
  in Steam is changed) and starts them through Steam.
- **Any game or app:** Minecraft, Jace Launcher, Prism, Epic, Battle.net, GOG and others are found
  automatically, or pick any program or add a link.
- **Store:** every game is free. Jace Games' browser games play right in the launcher, plus free
  games from [Jace Store](https://jace-store-deb.vercel.app).
- **In-game overlay:** press **Shift+Tab** while a game you started from the launcher is running:
  the time, how long you've played, notes and quick links. The key is only taken while a game is
  running. It works best with games in windowed or borderless mode.
- **Stays out of the way:** hides while you play and comes back when the game closes.

## Build it yourself

You need [Node.js](https://nodejs.org) 20+ and [Rust](https://rustup.rs). On Linux also:
`libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev`.

```bash
npm ci
npx tauri dev      # run it
npx tauri build    # build an installer for this computer
```

`npm run dev` alone opens the window in a normal browser with sample games (handy for working on
the look).

Every push builds all four installers on GitHub Actions (see `.github/workflows/build.yml`), with
Rust and npm caches so later builds are quick. Pushing a tag like `v0.1.1` publishes a release.

## License

MIT
