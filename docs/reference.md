# Reference

Everything the `sim-note` command does, the files it keeps, and the shape of a
note. For the reasons behind the design see [How it works](how-it-works.md). For
the HTTP contract between the app and the Mac see [App protocol](app-protocol.md).

## Verbs

```
sim-note list [--pending] [--status <s>] [--bundle <id>] [--json]
sim-note show <id> [--json]
sim-note ack <id>
sim-note reply <id> <message>
sim-note resolve <id> [--summary <text>]
sim-note dismiss <id> --reason <text>
sim-note watch [--timeout <seconds>] [--bundle <id>]
sim-note import <file.json>
sim-note apps add <bundleId> | remove <bundleId> | list
sim-note relay
sim-note open
sim-note targets [--json]
sim-note toggle [--target <id>] [on|off]
sim-note wire <App.xcodeproj> [--target <name>]
sim-note doctor [<App.xcodeproj>] [--release <Built.app>]
sim-note help
```

A note id can be any unique prefix of at least 4 characters.

Exit codes: 0 ok, 1 runtime error, 2 `watch` timed out, 64 usage error.

### Reading notes

| Verb | What it does |
| --- | --- |
| `list` | One line per note. `--pending` is short for `--status pending`. `--bundle` keeps one app. `--json` prints the full notes as an array. |
| `show <id>` | One note with its thread and picture paths. `--json` prints the stored object. |
| `watch` | Starts the relay if it is not running, blocks until a pending note exists, prints every pending note as a JSON array and exits 0. After `--timeout` seconds (default 300) it prints `[]` and exits 2. |

### Answering notes

| Verb | Status move | Shown on the device |
| --- | --- | --- |
| `ack <id>` | pending to acknowledged | The pin turns gray |
| `reply <id> <message>` | none | The message is added to the thread |
| `resolve <id> [--summary <text>]` | pending or acknowledged to resolved | The pin turns green, the summary is added to the thread |
| `dismiss <id> --reason <text>` | pending or acknowledged to dismissed | The pin goes away, the reason is added to the thread |

Nothing leaves resolved or dismissed. A status change is one conditional update
that names the status it expects, so two agents answering the same note cannot
both win.

### Apps and targets

| Verb | What it does |
| --- | --- |
| `apps add <bundleId>` | Registers an app in `~/.sim-note/apps.json`. The relay only looks for registered apps. `wire` does this for you. |
| `apps remove <bundleId>`, `apps list` | As named. |
| `targets` | Running apps the relay can reach right now. A target id is `<udid>:<bundleId>`. |
| `toggle [--target <id>] [on\|off]` | Turns comment mode on the device on or off, or flips it when neither is given. With one target it needs no `--target`. |

### Relay and window

| Verb | What it does |
| --- | --- |
| `relay` | Runs the relay in the foreground, one instance per port. If one already answers on the port it says so and exits 0. |
| `open` | Starts the relay detached if needed and opens `http://127.0.0.1:4780/`. |

`open` and `watch` start the relay detached with its output in
`~/.sim-note/relay.log`.

### Setting up an app

`sim-note wire <App.xcodeproj> [--target <name>]`

1. Copies `swift/SimNote` to `Packages/SimNote` next to the project and writes a
   `VERSION` file there with the sim-note commit it came from.
2. Links the package to the first app target, or to `--target`, with six text
   inserts in `project.pbxproj`. Nothing else in the file moves.
3. Registers the target's bundle id. If the bundle id is a build setting such as
   `$(PRODUCT_BUNDLE_IDENTIFIER)`, it tells you to run `sim-note apps add`
   yourself.
4. Prints the two snippets to add to the app entry file. It never edits Swift.

Running it again refreshes the package copy and changes nothing else. It needs
the `xcodeproj` Ruby gem.

`sim-note doctor [<App.xcodeproj>] [--release <Built.app>]`

Prints one line per check, each starting with `ok`, `warn` or `FAIL`, and exits
1 if any is `FAIL`.

| Check | When | Result if wrong |
| --- | --- | --- |
| Bun, `/usr/bin/xcrun`, the `xcodeproj` gem | always | `FAIL` |
| Relay running | always | `warn` |
| Apps registered, targets found | always | `warn` |
| `Packages/SimNote` exists | with a project | `FAIL` |
| `Packages/SimNote` matches this repo byte for byte | with a project | `warn`, lists the files |
| The project links the package | with a project | `FAIL` |
| Some Swift file calls `SimNote.start()` | with a project | `warn` |
| The built app contains nothing from the tool | with `--release` | `FAIL` with counts and the first matches |

The Release proof reads the main executable, every `.dylib` in the app and every
binary in `Frameworks/*.framework`. In `nm` output it counts the mangled module
name `7SimNote`. In `strings` output it counts `7SimNote`, `sim-note/`,
`_AXSSetAutomationEnabled`, `Comment Mode` and `New Comment`. It also fails on
any file under the app whose name contains `simnote`. It does not search symbols
for the plain word, because a build made from a directory with that word in its
path puts the path into thousands of unrelated symbols. A path that is not a
built app is a `FAIL`, never a silent pass.

### Import

`sim-note import <file.json>` adds notes from a JSON file, one object or an
array. Importing a note whose id already exists updates its element, context,
comment, pictures and thread, and never changes its status.

## In the app

`SimNote.start()` is the whole Swift API. Call it once at launch inside
`#if DEBUG && canImport(SimNote)`.

| Way in | What it does |
| --- | --- |
| Two-finger long press, 0.7 seconds | Turns comment mode on or off. In the simulator hold Option to get two fingers. |
| `sim-note toggle` | The same, from the Mac. |
| `SIMNOTE_MODE=1` in the launch environment | Starts with comment mode on. |

In comment mode a tap picks the smallest element under the finger and opens the
composer. A pin marks every open note whose element is on screen: white with a
number while pending, gray once acknowledged, green with a check when resolved.
A resolved pin stays for a day, and a dismissed note has no pin. Tapping a pin shows the thread. The Comment Mode bar can be dragged out of the
way, and Done leaves comment mode.

## The Mac window

Left is the live screen. Moving the pointer outlines elements, and a click
selects one for a note. Command Enter adds it and Escape cancels. Right is the
target picker, the comment mode switch, and the notes with their status and
replies. The page refreshes each second, holds the picture still while a note is
being written, and stops while the tab is hidden.

## A note

| Group | Fields |
| --- | --- |
| Identity | `id` (UUID made by the app), `createdAt` and `updatedAt` (ISO 8601), `origin` (`overlay` or `mac`) |
| Lifecycle | `status` (`pending`, `acknowledged`, `resolved`, `dismissed`), `intent` (`fix`, `change`, `question`, `approve`), `severity` (`blocking`, `important`, `suggestion`), `comment`, `thread` (list of `{role, content, ts}`, role `human` or `agent`) |
| `element` | `identifier`, `label`, `value`, `traits`, `frame` (`{x, y, w, h}` in points), `path` (identifiers and labels of the containers, outermost first), `nearbyText`, optional `sourceHint` |
| `context` | `screen`, `bundleId`, `appVersion`, `build`, `device`, `udid`, `os`, `appearance`, `dynamicType`, `scale` |
| Pictures | `screenshotFull`, `screenshotCrop`: absolute paths, or null when a picture could not be fetched |

`context.screen` is the navigation title, or the first header on screen, or the
selected tab.

## Files

| Path | What it holds |
| --- | --- |
| `~/.sim-note/store.db` | The notes, SQLite in WAL mode |
| `~/.sim-note/apps.json` | Registered bundle ids |
| `~/.sim-note/relay.json` | `{pid, port}` of the running relay, removed on exit |
| `~/.sim-note/relay.log` | Output of a detached relay |
| `~/.sim-note/shots/<bundleId>/` | `<id>-full.png` and `<id>-crop.png` for each note |
| `Library/Caches/sim-note/endpoint.json` in the app's container | The port and token of the in-app server |
| `Application Support/sim-note/` in the app's container | Notes kept on the device until the Mac has them |

## Environment

| Variable | Default | What it changes |
| --- | --- | --- |
| `SIM_NOTE_HOME` | `~/.sim-note` | Directory for the store, `apps.json`, `relay.json`, `relay.log` and `shots` |
| `SIM_NOTE_DB` | `$SIM_NOTE_HOME/store.db` | The store path only |
| `SIM_NOTE_PORT` | `4780` | Relay port |
| `SIM_NOTE_SHOTS` | `$SIM_NOTE_HOME/shots` | Where note pictures are saved |
| `SIM_NOTE_XCRUN` | `/usr/bin/xcrun` | The `xcrun` the relay uses. For tests and for trying the relay with no simulator. |

Apple tools are always called by absolute path, never through `PATH`.

## Trying the relay with no simulator

`src/fake-app.ts` is a stand-in for the in-app server. It follows the app
protocol and is what the tests run against.

```sh
bun src/fake-app.ts /tmp/sim-note-try
```

It serves a fake screen with one note waiting, writes an `endpoint.json` and a
stand-in `xcrun` into that directory, and prints the environment to export. With
that exported, run `sim-note apps add com.example.fake`, then `sim-note relay`,
then open the address it prints.
