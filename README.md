[![Version](https://img.shields.io/badge/version-5.1.1-blue.svg)](https://github.com/m4cd4r4/PortPilot/releases/tag/v5.1.1)
[![Tests](https://img.shields.io/badge/tests-Playwright%20E2E-blue.svg)](tests/)
[![Licence](https://img.shields.io/badge/licence-MIT-green.svg)](LICENSE)
[![MCP](https://img.shields.io/badge/MCP-26%20tools-purple.svg)](docs/REFERENCE.md#mcp-tools-26)
[![VS Code Marketplace](https://vsmarketplacebadges.dev/version-short/macdara.portpilot.svg)](https://marketplace.visualstudio.com/items?itemName=macdara.portpilot)

[Website](https://m4cd4r4.github.io/PortPilot/) · [Install](#install) · [How it works](#how-it-works) · [Features](#features) · [VS Code extension](https://marketplace.visualstudio.com/items?itemName=macdara.portpilot) · [Changelog](CHANGELOG.md)

A day of local work leaves dev servers on ports you no longer track, and an AI assistant that cannot see them starts a second copy on the next port. When it needs a browser, it opens a fresh one on a port it picked, signed in to nothing.

<picture>
  <source media="(max-width: 600px)" srcset="docs/img/teaser-narrow.png">
  <img src="docs/img/teaser.png" width="100%" alt="A sketch titled Claude asks PortPilot for a server or a browser, and never picks a port. On the left, a card for Claude Code, marked unchanged, holds two real requests: start_app examworthy-web, and start_browser with for set to search console. On the right, a card outlined in green, numbered 1, is PortPilot's list, each row with its port: examworthy-web on :3000, up, with a green dot; harbor-api on :8000, crashed, exit 1, marked 4 in purple; google on :9226, search.google.com, marked 2 in amber; and github on :9240, github.com, with an amber dot. Two blue arrows, numbered 3, run from each request to its row. Under the first, the answer: already up on :3000. Under the second: cdpUrl, signed in. Below, a dashed grey panel headed without PortPilot shows the same two jobs going wrong: npm run dev leads to a second copy on :3001, and chrome --remote-debugging-port=9222 leads to a fresh browser, signed out.">
</picture>

PortPilot keeps every local app and every signed-in browser in one list, each with its port, and assistants ask it for a server or a browser instead of picking a port.

1. **One list: every local server, whoever started it.** Apps you registered, servers you started in a terminal and servers Claude started, each with its port, state and a live preview of the page.
2. **A browser per job: signed in once, on its own port.** One profile per purpose (Search Console, GitHub, a staging admin), each with its own sign-ins and debug port.
3. **Ask, don't pick: assistants get a server or a browser from PortPilot.** Claude calls `start_app`, or `start_browser` with `for` set to the site: a running server is left as it is, and the matching profile comes back with its `cdpUrl`. A second copy of a running server is turned away.
4. **On record: every run and crash, and who started it.** A crash keeps its exit code and last stderr line, and every run keeps its git state and says whether you or a Claude session started it.

It works on its own; the assistant link is optional. Local-first: no account, no telemetry, no cloud.

## Install

| Platform | Download |
|----------|----------|
| Windows installer | [PortPilot-5.1.1-x64.exe](https://github.com/m4cd4r4/PortPilot/releases/download/v5.1.1/PortPilot-5.1.1-x64.exe) (120 MB) |
| Windows portable | [PortPilot-5.1.1-portable.exe](https://github.com/m4cd4r4/PortPilot/releases/download/v5.1.1/PortPilot-5.1.1-portable.exe) (119 MB) |
| Linux AppImage | [PortPilot-5.1.1-x86_64.AppImage](https://github.com/m4cd4r4/PortPilot/releases/download/v5.1.1/PortPilot-5.1.1-x86_64.AppImage) (130 MB) |
| Debian / Ubuntu | [PortPilot-5.1.1-amd64.deb](https://github.com/m4cd4r4/PortPilot/releases/download/v5.1.1/PortPilot-5.1.1-amd64.deb) (91 MB) |

Windows 10/11 and Linux. Install it, click Scan, then add your projects. Then connect Claude Code (in Claude Code):

```text
/plugin marketplace add m4cd4r4/PortPilot
/plugin install portpilot@portpilot
```

The MCP server is bundled, so there is no `npm install`.

- Other assistants (Claude Desktop, Cursor, Windsurf, Cline, any MCP client) use the same MCP server without the plugin: [mcp-server/README.md](mcp-server/README.md).
- macOS: build from source ([Getting started](docs/GETTING-STARTED.md)); it is supported but not officially tested. Older builds are on [Releases](https://github.com/m4cd4r4/PortPilot/releases).

<details>
<summary><b>Make Claude use PortPilot by default</b></summary>

The plugin does most of this on its own:

- The dev-server guard routes starts through PortPilot.
- A skill tells Claude never to start a server with bare Bash.
- The start of every conversation lists your browser profiles.

The skill is the part Claude decides to load. For a firm default, add this to `~/.claude/CLAUDE.md` (all projects) or a project's `CLAUDE.md`:

```text
## Local servers and browsers: use PortPilot
- Start, stop and check dev servers with the PortPilot MCP tools (list_running, check_port, start_app, add_app), never a bare `npm run dev &` or `kill`. Reuse a running server.
- For any browser automation, call PortPilot `start_browser` with `for` set to the site or URL, and use the `cdpUrl` it returns. Never launch a browser with a debug port or choose a port yourself.
- On NO_MATCH or AMBIGUOUS, ask me; do not fall back to `name: "any"` for a task tied to a site.
- Never kill a port or delete an app unless I ask.
```

Then label each browser profile (what it is for, which sites it logs into), because Claude can only match what you wrote.

Other MCP assistants have no plugin, so put the same text in their instructions file.

</details>

## How it works

<picture>
  <source media="(max-width: 600px)" srcset="docs/img/how-it-works-narrow.png">
  <img src="docs/img/how-it-works.png" width="100%" alt="A diagram titled PortPilot sits beside your tools and changes none of them. On the left, a card for PortPilot lists its parts, one per row: the port scanner, the browser profiles, the MCP server and plugin, and the crash watch, with the store at the bottom, outlined in green: config, holding apps, profiles and runs. On the right, a card titled Your tools, marked unchanged, has four matching rows, each joined to its part by an arrow in its own colour. 1, Your dev servers, green, on every scan: port, state and page, whoever started it. 2, Brave or Chrome, amber, on Start: own sign-ins, own debug port. 3, Claude Code, blue, when it needs one: start_browser with for, returning a cdpUrl. 4, A crashed app, purple, when it exits: exit code and last stderr line. A green dashed arrow runs from the tools back to the store, labelled each run, and who started it. Below the store, a box for VS Code and the web portal reads the same store.">
</picture>

One config file and one run record sit behind every surface, so an app you add in one shows up in the others. Your servers run as they always do, and a browser profile is the browser you already have, started with its own folder and port. Every tool, rule and setting: [reference](docs/REFERENCE.md).

## Watch it run

https://github.com/user-attachments/assets/d7ecd1d4-462c-4108-a00f-8bf896cbe7a9

*The same apps in VS Code: hover one for a page preview and its buttons. [Get the extension](https://marketplace.visualstudio.com/items?itemName=macdara.portpilot).*

*Claude asks for the `youtube` profile, PortPilot opens it on :9241 with the account signed in, and the assistant reads the newest video on the subscriptions feed: 18 seconds, silent, on a throwaway channel. [Play the film](docs/media/browsers-film.mp4) or [watch it on the site](https://m4cd4r4.github.io/PortPilot/#browsers).*

**1. Home: what you were just doing**

<img src="docs/screenshots/ui/home.png" alt="PortPilot Home: running apps as picture tiles with Stop and a menu, recently used apps and browser profiles as rows with Start" width="900">

**2. Apps: every app with a live preview of its page**

<img src="docs/screenshots/ui/apps.png" alt="Apps in the Tiles view: running sites with live page previews in their groups, a stopped app below" width="900">

**3. History: every run, with its branch, port and time**

<img src="docs/screenshots/ui/history.png" alt="History: app runs with thumbnails, branch, port and time, running ones with Open, and a switch to browser sessions" width="900">

**4. Browsers: one profile per job, each on its own port**

<img src="docs/screenshots/ui/browsers.png" alt="Browsers: three profiles with their ports and purposes" width="900">

**5. Claude Code: a second copy is turned away**

<img src="docs/media/claude-guard.webp" alt="Animation: Claude Code is turned away from a second pnpm dev because examworthy-web is already up on :3000, and reuses that server" width="900">

## Features

### In the app

- **Home** shows every running app as a picture tile with Stop and a menu, then recently used apps and your browser profiles as rows with the port, the time and Start.
- **Apps** shows every app as a tile with a live preview, running first. Switch between Rows and Tiles, and Grouped and Flat. Apps from the same repo or its worktrees share a section; apps not run or added in 30 days fold under Show older.
- **Manage** turns Apps into the editing table. Auto-detect finds Node.js, Python, Go, .NET, Rust, Ruby and Docker projects ([how detection works](docs/AUTO-DETECTION.md)).
- **Port trouble fixed in a click.** Press Start on an app whose port is taken and PortPilot names what holds it, with a link to Ports filtered to that port. A stopped app stays "stopped" even when another program holds its port. The Alerts bell counts crashes and failed starts only.
- **History** records every run with its state, port, time and the page it served; a crash reads `Crashed · exit 1`. Filter by app, branch, page or commit, open a run that is still up, or start a past one again. Servers PortPilot did not start are recorded too once they answer HTTP on two scans in a row; switch that off under Settings.
- **Browsers** starts and stops each profile's own Brave or Chrome on its port. If another program holds a profile's port, the row says which one. Browser history, window placement and routing: [reference](docs/REFERENCE.md#browser-profiles-in-detail).
- **Ports** lists every TCP port with its process, your ports first, with Kill and Find a free port. Temporary and system ports fold under one line each.
- **Scenes** start a set of apps and profiles together.
- **`Ctrl+K`**, from anywhere: type an app, a port or a profile, then start it, stop it, open it or jump to its history.
- **Settings**: the theme, close-to-tray, crash notifications and run-history options.
- **Tray**: a Stop per running app. Quitting PortPilot leaves your servers running; it picks them up again on the next launch.

### In Claude Code

- **Status line.** Every session shows what is up, worst state first. A ✦ marks apps Claude started.
  ```text
  ⚓ 1 crashed · 7 up · :3000 examworthy-web
  ```
- **Dev-server guard.** A start on a busy port is turned away with the URL to reuse. A clean start goes through PortPilot. If the guard can't tell what a command does, it lets it run.
- **Crash band with Fix it.** When an app Claude started crashes, the session gets a band with Restart, Logs and Fix it. Fix it hands Claude the crash and the stderr tail.
- **Browsers by purpose.** Claude calls `start_browser` with `for` set to the site and gets the matching profile and its `cdpUrl`. A profile one session started is held for it until that session ends; a second session is told it is in use and steered to a free one.
- **The PortPilot tools**: list, start, stop, scan, kill, group, find a past run and manage browsers, as the 26 [MCP tools](docs/REFERENCE.md#mcp-tools-26).
- Ask in plain language: "What's running on :3000?", "Start statewise", "Kill whatever is on port 8000". More views (status line, crash band, `find_run`): [reference](docs/REFERENCE.md#more-claude-code-views).

### In VS Code and the browser

- **VS Code extension** ([Marketplace](https://marketplace.visualstudio.com/items?itemName=macdara.portpilot)): picture tiles for your apps and browser profiles at the top of the sidebar, then the tree, a status bar item and a crash toast. Running apps come first, stopped ones fold away, and a ✦ marks anything Claude started.

  <img src="docs/screenshots/vscode-v4-tiles.png" alt="The PortPilot sidebar in VS Code: tiles for five running apps with page pictures and three browser profiles, then the Apps list grouped as Work and Personal and the Active Ports list of dev servers" width="420">

- **Web portal** ([details](docs/REFERENCE.md#web-portal)): the desktop window in a browser tab, every screen, on the same apps and browsers. Turn it on in Settings, "Web portal", then "Open in browser". A start or stop in the tab shows in the window, and the other way round. It binds `127.0.0.1` only and needs a per-session token. `npm run agent` runs it without the desktop app, minus the folder picker and page pictures.

## More

Everything else (the 26 MCP tools, badges, keyboard shortcuts, config file, web portal, development and testing) is in the [reference](docs/REFERENCE.md). What changed in each version: [CHANGELOG.md](CHANGELOG.md) and [GitHub Releases](https://github.com/m4cd4r4/PortPilot/releases).

Pull requests are welcome. Bugs and ideas: [open an issue](https://github.com/m4cd4r4/PortPilot/issues).

<sub>MIT, see [LICENSE](LICENSE).</sub>
