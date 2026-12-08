# Try the demo

You will run a small coffee ordering app in the simulator, leave a comment on
one of its rows from the Mac, and answer it the way an agent would. About five
minutes, and nothing in your own projects changes.

## What you need

- macOS with Xcode and a booted iOS simulator
- [Bun](https://bun.sh)
- `sim-note` on your path and the `xcodeproj` gem, as in the
  [install steps](../README.md#install)

## Step 1: Make the project and add sim-note to it

```sh
cd ~/sim-note/examples/Demo
ruby make-project.rb
sim-note wire Demo.xcodeproj
```

`make-project.rb` writes `Demo.xcodeproj` around the one Swift file in `Demo/`.
`wire` copies the package next to it, links it, and registers the bundle id:

```
SimNote 4ad8c9d linked to Demo
added dev.simnote.demo
```

The demo's entry file already has the two snippets `wire` asks for, so there is
nothing to paste.

## Step 2: Build and run it

```sh
xcodebuild -project Demo.xcodeproj -scheme Demo -configuration Debug \
  -destination 'platform=iOS Simulator,name=iPhone 17 Pro' \
  -derivedDataPath build build
xcrun simctl install booted build/Build/Products/Debug-iphonesimulator/Demo.app
xcrun simctl launch booted dev.simnote.demo
```

Use the name of a simulator you have. The app opens on an order screen and looks
like any other app.

## Step 3: Open the Mac window and comment

```sh
sim-note open
```

A browser tab opens with the app's screen in it. Move the pointer over the
screen and elements outline as you pass them. Click the Matcha Latte row, type
"Let the second line wrap", and press Command Enter.

The note appears in the list on the right, marked Pending.

## Step 4: See it on the device

```sh
sim-note toggle on
```

The simulator now shows a Comment Mode bar and a numbered pin on the row you
commented on. Tap the pin to read the note. You can also make a note here: tap
any other element, type, Add.

## Step 5: Answer it like an agent

```sh
sim-note list --pending
```

```
4f1c09aa  pending      suggestion Matcha Latte, Ceremonial grade, $5.75: Let the second line wrap
```

```sh
sim-note show 4f1c
sim-note ack 4f1c
sim-note reply 4f1c "Removing the line limit on the detail text."
sim-note resolve 4f1c --summary "Detail text wraps to two lines"
```

Watch the simulator while you run them. After `ack` the pin turns gray. After
`resolve` it turns green with a check, and tapping it shows both messages. The
Mac window shows the same thread.

## Step 6: Prove it stays out of a Release build

```sh
xcodebuild -project Demo.xcodeproj -scheme Demo -configuration Release \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath build build
sim-note doctor --release build/Build/Products/Release-iphonesimulator/Demo.app
```

```
ok release build contains no SimNote
```

## What you built

A Debug app that takes comments on its own elements, a queue on the Mac that an
agent can read with one command, and a check that none of it reaches a Release
build. To do the same in your own app, run `sim-note wire` on your project and
add the two snippets it prints.

Next: the [reference](reference.md) for every verb, and
[How it works](how-it-works.md) for the reasons behind the design.

## If something does not work

| What you see | What to do |
| --- | --- |
| `sim-note targets` prints `no targets` | The app is not running, or was built in Release. Launch the Debug build again. |
| `no target` from `toggle` | More than one app is running. Pass `--target` with an id from `sim-note targets`. |
| `wire` fails on `require 'xcodeproj'` | `gem install xcodeproj` |
| The Mac window says the relay is not answering | `sim-note relay` in a terminal, and read what it prints. |
| Anything else | `sim-note doctor Demo.xcodeproj` prints one line per check. |
