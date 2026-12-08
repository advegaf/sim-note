# Contributing

## Run it

```sh
bun test
```

No install step and no simulator. `src/fake-app.ts` stands in for the in-app
server and follows [docs/app-protocol.md](docs/app-protocol.md), so the relay,
the store and the command are tested end to end against it.

To try a change by hand without a simulator, see "Trying the relay with no
simulator" in [docs/reference.md](docs/reference.md). To try it against a real
app, use [examples/Demo](docs/try-the-demo.md).

## Where things are

| Path | What it is |
| --- | --- |
| `swift/SimNote/` | The package that goes into an app. `Server.swift` listens, `Elements.swift` reads the accessibility tree, `Capture.swift` takes pictures, `Overlay.swift` is comment mode, `NoteStore.swift` keeps notes on the device, `SimNote.swift` routes requests. |
| `src/store.ts` | Notes in SQLite and the status rules |
| `src/targets.ts` | Finding apps on simulators and paired iPhones |
| `src/relay.ts` | Pulling notes, pushing answers, serving the Mac window |
| `src/window.html`, `src/hit.ts` | The Mac window and its hit test |
| `src/cli.ts`, `src/doctor.ts` | The command |
| `bin/wire.rb` | Links the package into an Xcode project |
| `skill/SKILL.md` | What a coding agent is told |

[docs/how-it-works.md](docs/how-it-works.md) explains why it is shaped this way.

## Rules a change has to keep

1. **Nothing in a Release build.** Every file in `swift/SimNote` starts with
   `#if DEBUG && canImport(UIKit)` and ends with `#endif`. No public API beyond
   `SimNote.start()`. If you add a user-visible string to the overlay, add it to
   the patterns in `src/doctor.ts` so the Release proof looks for it.
2. **Hidden means unchanged.** With comment mode off the package adds no window,
   takes no touches and changes no layout.
3. **The app protocol is a contract.** A change to a route or a field goes into
   `docs/app-protocol.md`, `src/fake-app.ts` and the Swift package together.
4. **A note is stored before it is confirmed**, and a status change is one
   conditional update that names the status it expects.
5. **No packages.** The Mac side runs on Bun's standard library. The Swift side
   uses only Apple frameworks.
6. **Apple tools by absolute path.** `/usr/bin/xcrun`, never whatever is first
   on `PATH`.

## Before you open a pull request

- `bun test` passes, with a test for what you changed.
- For a change under `swift/`: wire the demo app, build it in Debug and Release,
  and run `sim-note doctor examples/Demo/Demo.xcodeproj --release <Release app>`.
- For a change to the overlay or the Mac window: a before and after picture.
- Plain prose in docs and comments. Say what it does and why.

## README pictures

The pictures in `docs/images` are simulator screenshots of the INVNCIBLE gym
app, used with the gym's permission. `hero.png` is three of them side by side
at 1440 by 900: the composer, the home screen with a pin, and the thread.
`overlay.png` is the home screen after the agent acknowledged the note.
