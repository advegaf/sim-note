# Changelog

## Unreleased

- The two-finger long press now works over maps and pinch views. A map used to claim both fingers first, so comment mode never opened there. A slow pinch no longer opens it by mistake.
- `sim-note` finds Bun anywhere on your path, such as a Homebrew install. It used to look only in `~/.bun/bin`.
- A test covers unplugging the phone mid session and plugging it back in: comments made on either side in between arrive.

## 0.1.0

First public release.

### What you can do

- Comment on any element of a running iOS app, in the app or from a Mac window, on a simulator or a paired iPhone. Both places feed one queue.
- Hand the queue to a coding agent with one command. `sim-note watch` blocks until a comment is pending and prints it with the element's identifier, label, frame, container path, screen name and two pictures.
- Answer where the person is looking. `ack`, `reply`, `resolve` and `dismiss` change the pin on the element and add to the thread, on the device and in the Mac window.
- Add it to a project with `sim-note wire <App.xcodeproj>`: a vendored Swift package, about fifteen added lines in `project.pbxproj`, and two snippets you paste.
- Prove it stays out of shipped builds with `sim-note doctor --release <Built.app>`, which reads the symbols and strings of every binary in the app.
- Keep commenting with the phone unplugged. Notes are stored in the app and arrive when the Mac next reaches it.

### Included

- `swift/SimNote`: the Debug-only package. In-app server on a system-chosen port with a bearer token and a loopback or device-tunnel peer check, the comment overlay, and the note store.
- `src/`: the relay, the SQLite store, the command, and the Mac window. Bun, no packages.
- `skill/SKILL.md`: the loop for Claude Code.
- `examples/Demo`: a small app to try it on.
- 38 tests that run without a simulator.

### Known limits

- An element needs an accessibility label or identifier to be picked.
- Views hidden from screen capture come out black in the pictures.
