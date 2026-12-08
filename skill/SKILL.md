---
name: sim-note
description: Read and act on comments the user leaves on iOS app elements (simulator or iPhone). Use for /sim-note, "check my comments", "I left notes on the app", "watch for my comments", after any Debug iOS build and launch when the user is reviewing UI, and when starting iOS UI work in a repo that has no SimNote package yet.
---

# sim-note

The user points at an element in a running Debug build, writes a comment, and you get it
with the element's identifier, label, path, frame, screen name and two screenshots. They
comment either inside the app (two-finger long press turns comment mode on) or in a Mac
window that shows the live screen (`sim-note open`). Both feed one queue. Full verb list:
`sim-note help`.

The tool is Debug only. It never ships: `sim-note doctor --release <Built.app>` proves a
Release build contains none of it.

## Before iOS UI work

1. `sim-note doctor <path/to/App.xcodeproj>`.
2. If it says the package is missing, run `sim-note wire <path/to/App.xcodeproj>` and add
   the two snippets it prints to the app entry file. Commit the package folder, the
   project file and the entry file together. Tell the user you added it.
3. If it warns about drift, run `sim-note wire` again to refresh the package copy.

## After every Debug build and launch

Run the loop whenever the user is looking at the app, without being asked.

1. `sim-note watch --timeout 600` blocks until a comment is pending, then prints the
   pending notes as JSON. It starts the relay itself. Exit 2 means nothing arrived.
2. For each note: `sim-note ack <id>`. The pin on the device turns gray, so the user sees
   it was picked up.
3. Read `screenshotCrop` first, then `screenshotFull` if the crop is not enough. Find the
   code by searching for `element.identifier`, then `element.label`, then the names in
   `element.path` and `element.nearbyText`. The accessibility tree does not give a view
   type or a file, so the search is the way in. `context.screen` narrows it.
4. A `question` gets `sim-note reply <id> "<answer>"` and stays open for the user.
   `approve` needs no change: resolve it. `fix` and `change` get the code change.
5. Rebuild and relaunch, check the change on the same screen, then
   `sim-note resolve <id> --summary "<what changed>"`. The pin turns green and the summary
   shows in the thread on the device and in the Mac window.
6. If you will not do it, `sim-note dismiss <id> --reason "<why>"`. Never leave a note
   acknowledged with no reply.
7. Go back to step 1.

`severity` is the order to work in: `blocking`, then `important`, then `suggestion`.

## Showing the user where to comment

- Mac: `sim-note open` opens the window. Click an element in the picture, type, Cmd+Enter.
- Device: two-finger long press (Option-click-hold in the simulator), or
  `sim-note toggle on`. Tap an element, type, Add. Done leaves comment mode.
- Comments made on an unplugged iPhone are kept in the app and arrive when the Mac next
  reaches it.

## Limits

- An element with no accessibility label and no identifier cannot be picked. If the user
  cannot select something, add `.accessibilityIdentifier("area.element")` to it.
- Views the app hides from screen capture come out black in the screenshots. The element
  data is still right.
- The relay calls `/usr/bin/xcrun` directly, so a tool that shims `xcrun` or `xcodebuild` on `PATH`
  does not change what it finds. Builds are your job.
