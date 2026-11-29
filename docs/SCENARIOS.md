# Scenarios

Recurring checks for PortPilot. Each is a situation, a check made from outside the code, and what a pass looks like.

**Automated** rows run with `npm run test:e2e` (real Electron, a throwaway config and OS-picked free ports; never your real PortPilot or ports 9222-9240). **Manual** rows need something a script cannot hold: a signed-in extension install, a second machine, a published build.

Unit checks (`npm run test:unit`, `npm run test:mcp`) cover the logic; these scenarios cover what a person sees.

## Desktop app

| Situation | Check from outside | Pass looks like | Run by |
|---|---|---|---|
| An app is stopped, then started from its row | Read the row's state cell before and after clicking Start | `Stopped`, then `Running` with an uptime and `you` | `tests/desktop-apps.e2e.js` |
| Claude started an app (MCP stamps the runtime sidecar) | Reload the list after a `claude` / `mcp` start is recorded for the live pid | The state cell reads `claude a3f2`, the short session id | `desktop-apps.e2e.js` |
| A running app has served a page | Wait for the row after the first thumbnail capture | One 32 x 18 preview on the running row, none on stopped rows; hovering or focusing it opens a 256 x 144 popover without changing the row height | `desktop-apps.e2e.js`, `desktop-preview.e2e.js` |
| A stranger process holds a stopped app's port | Start a node server on the port, wait for a rescan, read the card and the bell | The card still reads `stopped` (or `crashed` if it had crashed), with no badge or note, and the alerts bell does not count it | `tests/redesign-localhost.e2e.js`, `tests/redesign-shell.e2e.js`, `tests/journeys/day-one.journey.js` |
| You press Start on an app whose port a stranger holds | Click Start on the card, or run Start from the palette | `<app> cannot start: :port is held by <process> (pid n).`; the app is not started and the stranger is not touched; Go to Ports opens Ports filtered to that port | `tests/redesign-localhost.e2e.js`, `tests/redesign-shell.e2e.js` |
| You press Kill & start | Click twice (the first only arms it), check the stranger's pid | The stranger is gone and the app is `Running` on its own port | `desktop-apps.e2e.js` |
| An app exits non-zero seconds after starting | Watch for the toast, then the card and the bell | A sticky toast: `<app> crashed`, `:port · exit N`, the last output lines, Restart / Logs / Dismiss (no Ask Claude); the card reads `Crashed`, `Exited with code N`; the alerts bell counts the crash | `tests/journeys/day-one.journey.js` |
| You open Logs or Dismiss from the toast | Click each | Logs opens the crashed app's output over the current screen; Dismiss closes the toast only: the card and the bell keep the crash | `tests/journeys/day-one.journey.js` |
| You press Restart on the toast or the bell's crash line | Click it, ask the port | The toast closes and the app starts; the card reads running for the new run, never the old crash | `tests/journeys/day-one.journey.js` |
| PortPilot is quit and opened again after a crash | Relaunch, read the card and `portpilot-runtime.json` | The card still reads `Crashed` with its exit code and the bell still counts it, from the runtime file's `crashed` stamp; Dismiss in the bell removes the stamp and the card reads stopped | `tests/journeys/day-one.journey.js` |
| PortPilot is quit with an app it started still running | Quit, ask the app's port, read `runs.json` and `portpilot-runtime.json`, relaunch | "Stop PortPilot-started apps on quit" is off by default: the same server process still answers, its run stays open and the relaunch adopts it (same run, card `Running`). Ticked, quit stops it, closes its run as `stop` and drops its runtime entry. Terminal and VS Code servers and browsers are never touched | `tests/journeys/restarts.journey.js` |
| You press Stop on an app PortPilot started before a quit (adopted on relaunch) | Click Stop on its card, or call MCP `stop_app`; ask the port | The port goes quiet, the run closes as `stop`, the card reads stopped. The desktop kills only a listener whose parent chain climbs to the shell PortPilot recorded, created at the recorded start | `tests/journeys/restarts.journey.js`, `tests/quit-apps.test.cjs` |
| History has stopped and crashed runs | Open the History tab, filter, pin | Rows labelled by state, crashed run pinned | `tests/history-ui.e2e.js` |

## Localhost auto-tracking

| Situation | Check from outside | Pass looks like | Run by |
|---|---|---|---|
| A dev server nobody registered is started from a terminal (absolute script path in a folder with a `package.json`) | Wait on `history/runs.json` | Within ~40 s a run for the folder's name, folder, port, `startCommand` and `startedBy.kind: detected`; no app was registered | `tests/journeys/day-one.journey.js` |
| That server answers a page with a `<title>` | Wait for the run's `page` | A thumbnail file under `history/thumbs/` and `page.title` set | `desktop-detect.e2e.js` |
| You open the History tab | Read the row | A `detected` tag, the thumbnail, state `Running`, Open URL enabled, no Start again | `desktop-detect.e2e.js` |
| A registered app's server is started outside PortPilot (a terminal, an agent) | Wait on `runs.json`, read the History row | A `detected` run under the registered app's id (never a second open run for an app PortPilot started), with a thumbnail and Open URL; it closes when the server stops | `desktop-detect.e2e.js` |
| A detected server has no project folder on its command line | Read the History row label | The page title is the label, not `node`; with a folder the folder name stays | `desktop-detect.e2e.js` |
| The server is killed | Wait for the run and press Start again | The run closes (`endedBy: stop`); Start again is enabled; pressing it registers one app for the folder, the port answers again and the URL is opened | `desktop-detect.e2e.js` |
| A browser-named process holds a port (a control server beside it is recorded) | Wait several scans | No run for the browser-named one | `desktop-detect.e2e.js` |
| Settings > Track every localhost server is turned off | Start a new server, wait several scans, turn it back on | Open runs close, nothing new is recorded while off, the same server is recorded once on | `desktop-detect.e2e.js` |

## Browsers tab

| Situation | Check from outside | Pass looks like | Run by |
|---|---|---|---|
| Three saved profiles | Open the tab | `0 running · 3 stopped`, Apps and History hidden | `tests/browsers-ui.e2e.js` |
| Start a profile | Click Start, then ask its debug port for `/json/version` | Real Brave answers; the row says Running and `In use by PortPilot desktop`, sorts first, and cannot be duplicated or removed | `browsers-ui.e2e.js` |
| Extensions dialog | Open it on a profile with an extension on disk | The extension's name and version are listed | `browsers-ui.e2e.js` |
| Duplicate a signed-in profile | Duplicate, then look at the new folder | Settings and extensions copied; `Cookies` not copied; the source keeps its own | `browsers-ui.e2e.js` |
| Add with a name that exists (any case) | Submit the dialog | A plain `already exists` error; the dialog stays open | `browsers-ui.e2e.js` |
| A profile's port is changed to one a stranger holds | Edit the port, read the row | `Port held`, `:port is held by <process> (PID n)`; the stranger is not touched | `browsers-ui.e2e.js` |
| Stop a running profile | Click Stop, then ask the port again | The port stops answering | `browsers-ui.e2e.js` |
| Remove a stopped profile | Remove, confirm | The row goes; its folder stays on disk | `browsers-ui.e2e.js` |
| Start a profile, open a page whose address carries `?token=...`, stop | Read `history/browser-runs.json` | One entry: stopped, ended by the desktop, the tab stored as `...?token=***&view=1` with its title; the secret is nowhere in the file | `tests/browsers-history.e2e.js` |
| Expand History under a profile | Read the expander at 1440 and 390 px | Each session shows when, who, tab count, how it ended, its tab titles and redacted URLs, and Open again; no horizontal scroll | `browsers-history.e2e.js` |
| Click Open again on a past session | Ask the profile's debug port for `/json` | A fresh browser is up and the page is open in a new tab; the hidden secret is not restored; a second session is recorded | `browsers-history.e2e.js` |
| Two Claude sessions want the same profile | `start_browser` from both, with live heartbeats | The first wins; the second gets `IN_USE` naming the owner, and no second browser starts. A dead owner or `takeover:true` lets it through; `name: "any"` finds a free one | `tests/browser-api-lease.test.cjs`, `tests/mcp-browser.test.mjs` |
| "Access Google Search Console" with a profile whose purpose says so | `POST /api/browser/start_browser` with `for` set to that sentence, then ask the profile's port | The profile starts on its own port; `matchedBy.reason` names the purpose or site; a different site or no `for` match is `NO_MATCH` listing the profiles and starts nothing | `tests/browser-purpose-api.test.cjs`, `tests/browsers-purpose.e2e.js` |
| Two profiles fit a request about equally | `start_browser` with `for` set to a host both list | `AMBIGUOUS` with both names; nothing starts | `tests/browser-match.test.cjs`, `tests/browser-purpose-api.test.cjs` |
| A conversation starts with browser profiles set up | Read the first message's context (`prompt.context`) | One block lists name, port, mode, purpose and sites; no folder path, no URL query, at most 25 profiles and 2 KB; none when there are no profiles | `plugin/hooks/register.test.ts` (`claude plugin test plugin`), `tests/browser-match.test.cjs` |
| A headed profile has a saved window and keep in front | Start it through `for`, then ask the browser itself for its window bounds and Windows for the window's always-on-top style | The window is where the profile says (within 20 px) and, on Windows, always-on-top; reusing the running browser puts it back after it was moved | `tests/browsers-purpose.e2e.js` (opens one headed Brave for a few seconds; `PORTPILOT_E2E_NO_HEADED=1` skips it) |
| Capture current position on a running profile whose window was moved | Move the window, press Capture, Save | The four fields hold the real window's numbers; the saved profile has them | `tests/browsers-purpose.e2e.js` |
| Duplicate a profile that holds a saved password | Duplicate in a real, signed-in install | The new profile asks for the password-manager sign-in once; no password was copied | Manual: needs a Web Store install |

## Web portal

| Situation | Check from outside | Pass looks like | Run by |
|---|---|---|---|
| The preload and the browser bridge expose the same calls | Build both from the channel table and compare | Same method names and channels; desktop-only channels get `403 NOT_ALLOWED` over `/api` | `tests/portal-bridge.test.cjs` |
| Start an app in a portal tab | Read the desktop window's row and the port | The window shows it running; the port answers | `tests/web-portal-mirror.e2e.js` |
| Stop it in the window | Read the tab's row | The tab shows it stopped without a reload | `web-portal-mirror.e2e.js` |
| Another client edits the apps list | Write the config, read the tab | The change shows in the tab without a reload | `web-portal-mirror.e2e.js` |
| A tab tries to turn the portal off | `POST /api` with `agent:stop` | `403`; the portal keeps answering | `web-portal-mirror.e2e.js` |
| The portal is turned off while a tab is open | Turn it off in the window, read the tab | The switch finishes; the tab shows a banner, not an empty apps list | `web-portal-mirror.e2e.js` |
| `npm run agent` on its own | Load the page, call a desktop-only handler | The new UI renders; Electron-only actions say `Needs the desktop app` | `tests/web-portal-standalone.e2e.js` |

## Not yet automated

| Situation | Pass looks like | Why not yet |
|---|---|---|
| The plugin in a real `claude` session starts an app | `start_app` shows `claude <id>` in the desktop row | Needs `claude` in a pty (next phase) |
| The VS Code view lists running first, ports name their app, crashes alert | Matches the desktop rows | Needs an Extension Development Host with a throwaway `--user-data-dir` (next phase) |
## Running them

```
npm run test:e2e            # all of them, about 4 minutes
node tests/browsers-ui.e2e.js   # one; skips without Brave
node tests/browsers-history.e2e.js   # browser history and Open again; skips without Brave
node tests/browsers-purpose.e2e.js   # purpose, sites, window, for, capture; one headed Brave; skips without Brave
```

The unit tests need the MCP server's dependencies: `npm ci --prefix mcp-server` once per checkout. In a git worktree with a junctioned `node_modules`, run the specs from the worktree; Electron comes from the junction.
