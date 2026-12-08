<p align="center">
  <img src="docs/images/logo.png" width="120" alt="sim-note">
</p>

<h1 align="center">sim-note</h1>

<p align="center">
  Point at something in your running iOS app, say what is wrong with it, and your coding agent gets the note with the element, the screen and a picture attached. Simulator and iPhone.
</p>

<p align="center">
  <img src="docs/images/hero.png" width="960" alt="Three screens of the INVNCIBLE gym app with sim-note: the New Comment sheet with a comment typed about the Guest Passes row, the home screen in comment mode with a numbered pin on that row, and the thread for the note">
</p>

<p align="center">
  <sub>Debug builds only. Free. Requires macOS with Xcode, Bun, and an app that targets iOS 17 or later.</sub>
</p>

On the web you can click an element, type what you want changed, and hand that
to the agent. On iOS the same feedback is a screenshot and a paragraph: "the
price in the second row, no, the other second row". The agent then guesses which
view you meant.

sim-note removes the guess. You tap the element or click it, write the comment,
and the agent receives the accessibility identifier, the label, the frame, the
path of containers it sits in, the screen name, and a crop of exactly that
element. It answers in the same thread, and the pin on the element changes
colour when the work is done.

<p align="center">
  <img src="docs/images/overlay.png" width="320" alt="The INVNCIBLE gym app's home screen in comment mode: a Comment Mode bar with a Done button and a gray pin on the Guest Passes row, which means the agent picked the note up">
</p>

There are two places to comment and they feed one queue. In the app, a
two-finger long press turns comment mode on: tap an element, type, Add. On the
Mac, `sim-note open` shows the live screen in a window: click an element, type,
Command Enter. A note made in one shows up in the other.

## Install

```sh
git clone https://github.com/advegaf/sim-note.git ~/sim-note
ln -s ~/sim-note/bin/sim-note ~/.local/bin/sim-note
gem install xcodeproj
```

It needs [Bun](https://bun.sh) and Xcode's command line tools. There is nothing
to build and no packages to install: the Mac side is TypeScript that Bun runs
directly.

If you use Claude Code, link the skill too, so the agent knows the loop:

```sh
ln -s ~/sim-note/skill ~/.claude/skills/sim-note
```

## Add it to an app

```sh
sim-note wire path/to/App.xcodeproj
```

That copies a small Swift package to `Packages/SimNote` next to your project and
links it to the app target. It adds about fifteen lines to `project.pbxproj` and
does not touch your Swift. Then add two snippets to your app's entry file, which
`wire` prints for you:

```swift
#if DEBUG && canImport(SimNote)
import SimNote
#endif

// in the launch code
#if DEBUG && canImport(SimNote)
SimNote.start()
#endif
```

Build Debug and run. Nothing looks different until you ask for it.

To see it work before touching your own project, there is a demo app in
[`examples/Demo`](examples/Demo). [Try the demo](docs/try-the-demo.md) walks
through it in five minutes.

## It never ships

The package runs a small server inside your app, so it must not reach a user.
Every file in it is wrapped in `#if DEBUG`, and a Release build compiles it to
nothing. You do not have to take that on trust:

```sh
sim-note doctor --release path/to/Built.app
```

That reads the symbols and strings of every binary in the built app and fails if
anything from the tool is there. On the app this was built for, a Debug build
carries 2,299 SimNote symbols and the Release build carries none.

With comment mode off the app is untouched as well: screenshots of the same
screens taken with and without the start line are byte for byte identical.

## What the agent gets

```sh
sim-note watch
```

`watch` waits until a comment is pending and prints it. This is one, trimmed:

```json
{
  "id": "c92d743c-5b1e-4c0a-9d6f-2a7e41f0b8d3",
  "status": "pending",
  "intent": "fix",
  "severity": "important",
  "comment": "Price sits a point lower than the others. Line it up.",
  "element": {
    "identifier": "menu.cold-brew",
    "label": "Cold Brew, Steeped 18 hours, $5.00",
    "frame": { "x": 16, "y": 370, "w": 370, "h": 78 },
    "path": "menu.cold-brew",
    "nearbyText": ["Steeped 18 hours", "Flat White, Double shot, oat milk, $4.50"]
  },
  "context": { "screen": "Order", "device": "iPhone18,1", "os": "27.0", "appearance": "dark", "dynamicType": "L" },
  "screenshotCrop": "/Users/you/.sim-note/shots/dev.simnote.demo/c92d743c-5b1e-4c0a-9d6f-2a7e41f0b8d3-crop.png",
  "screenshotFull": "/Users/you/.sim-note/shots/dev.simnote.demo/c92d743c-5b1e-4c0a-9d6f-2a7e41f0b8d3-full.png"
}
```

The agent searches the code for the identifier or the label, reads the crop, and
makes the change. Then it tells you, where you are looking:

```sh
sim-note ack c92d            # the pin turns gray: picked up
sim-note reply c92d "Baseline was off by one point. Fixing."
sim-note resolve c92d --summary "Price column now shares the row baseline"
```

The pin turns green and the summary appears in the thread, in the app and in the
Mac window. A question gets a reply and stays open. Something the agent will not
do gets `dismiss` with a reason.

There is no server to register with an agent and no config file per project.
Any agent with a shell can run the command. The full list of verbs is in the
[reference](docs/reference.md).

## Simulator and iPhone

The app listens and the Mac comes to it. On a simulator that is the loopback
address. On an iPhone it is the tunnel Xcode already keeps to a paired device,
so there is no Local Network prompt, no Info.plist key and no Wi-Fi setup.

Comments you make with the phone unplugged are kept in the app and arrive the
next time the Mac reaches it. Several simulators can run at once: each app picks
its own port.

[How it works](docs/how-it-works.md) has the whole picture, including why the
server only answers the Mac that built the app.

## Limits

An element with no accessibility label and no identifier cannot be picked. Give
it `.accessibilityIdentifier("area.element")` and it can.

The accessibility tree does not say which SwiftUI view or which file an element
came from. The agent finds the code by searching for the identifier or the
label, so identifiers that read like `menu.cold-brew` pay for themselves.

A tap picks the smallest element under your finger. On a row that is often the
text inside it, and the row's own identifier is then in `path`.

Views that an app hides from screen capture come out black in the pictures. The
element data is still right.

## Work on it

```sh
bun test
```

Thirty eight tests, no simulator needed: `src/fake-app.ts` stands in for the
in-app server and is what the relay tests run against. `CONTRIBUTING.md` says
how the pieces fit and what a change needs before it goes in.

## How I built it

I built this with Claude Code working like a small team. One agent plans the
work and writes a spec for each piece, subagents write the code from those
specs, and a second model reviews the result. I approve the plan before any code
gets written, I look at every screen before it is called done, and nothing ships
until the tests pass. The Release proof exists because the tool puts a server in
an app, and that is the kind of thing I check myself.

## Credit

Built by [Angel Vega](https://github.com/advegaf).

The in-app listener, the element collection and the pass-through window started
from the iOS templates in [gstack](https://github.com/garrytan/gstack) by Garry
Tan, which are MIT licensed. The notice is kept in the files that came from
them and in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Licence

MIT. See [LICENSE](LICENSE).
