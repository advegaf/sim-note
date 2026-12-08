# How it works

Three parts: a Swift package inside the app, a relay on the Mac, and a command
the agent runs. This page says what each does and why it is built that way. The
exact verbs and fields are in the [reference](reference.md), and the HTTP
contract is in [App protocol](app-protocol.md).

```
   iPhone or simulator                         Mac
 ┌──────────────────────┐          ┌──────────────────────────────┐
 │ your app (Debug)     │          │ relay  127.0.0.1:4780        │
 │  ┌────────────────┐  │  pulls   │  ├─ store.db (SQLite)        │
 │  │ SimNote        │◀─┼──────────┼──┤  ├─ shots/<bundle>/*.png   │
 │  │  server :port  │  │  pushes  │  └─ Mac window  /            │
 │  │  notes.json    │──┼─────────▶│                              │
 │  │  overlay       │  │          │ sim-note list | watch | ack  │
 │  └────────────────┘  │          │          reply | resolve     │
 └──────────────────────┘          └──────────────▲───────────────┘
                                                  │
                                            coding agent
```

## The problem

An agent that changes iOS UI needs to know which element you mean. A screenshot
and a sentence does not say. The accessibility tree does: every element on
screen has a label, often an identifier, a frame, and a place in a hierarchy.
The work is getting that from a running app to the agent at the moment you point
at something, on a simulator and on a real phone, without the tool ever reaching
a user.

## The app serves, the Mac pulls

The package starts a small HTTP server inside the app. The Mac connects to it.
The other direction, the app calling out to the Mac, would be simpler to write
and worse to live with: on a real iPhone it means a Local Network permission
prompt, an Info.plist key, and both machines on the same Wi-Fi.

Xcode already keeps an encrypted tunnel to a paired iPhone. The relay asks
`devicectl` for the phone's address on that tunnel and connects there. Nothing
is added to the app's Info.plist and iOS shows no prompt. On a simulator the
same server is reached on the loopback address.

The server binds port 0, so the system picks a free port. That is what lets
several simulators run the same app at once. The app writes the port and a
random token to `Library/Caches/sim-note/endpoint.json` in its own container,
and the relay reads that file with `simctl` or `devicectl`, tools that only work
for the Mac that owns the simulator or is paired with the phone.

What was given up: the relay polls. It asks each app for new notes every two
seconds, so a comment takes up to two seconds to reach the agent. A push would
be instant and would need the permission prompt.

## Who the server answers

Three checks, all of them required:

1. The peer must be the loopback address or an address in the tunnel's range
   (`fc00::/7`). A request from the Wi-Fi network is dropped before it is read.
2. Every route except the health check needs the bearer token from
   `endpoint.json`.
3. On the Mac, the relay answers only requests addressed to `127.0.0.1` or
   `localhost`, and refuses a POST that comes from another site's page, so a web
   page you happen to have open cannot drive your phone.

## Why it cannot ship

Xcode links a package into every configuration. It cannot leave one out of
Release. So the guarantee lives in the source: every file in the package is
wrapped in `#if DEBUG && canImport(UIKit)`, the package defines `DEBUG` only for
the debug configuration, and a Release build compiles the whole thing to an
empty module.

That is a claim about a compiler flag, so it is checked on the product.
`sim-note doctor --release` reads the symbols and strings of the built app and
fails if the module name, the endpoint path, the overlay's labels, or the
accessibility switch appears anywhere.

The trade-off is that the package has no public API beyond `SimNote.start()`.
Helpers such as a modifier to name a screen would need a symbol that exists in
Release, and then the proof could not be "zero".

## Reading the screen

The package walks the accessibility tree of every visible window and keeps the
elements that have a label or an identifier and are at least 4 points wide and
tall. Elements covered by a presented screen are dropped, so you cannot comment
on something you cannot see.

SwiftUI builds its accessibility tree only when something asks for it. With
nothing asking, a SwiftUI screen reports no elements at all. The package turns
on the same switch UI tests use, `_AXSSetAutomationEnabled`, when comment mode
comes on or the Mac asks for elements, and turns it back off when the app goes
to the background. It is a private call. It is acceptable here because it is
compiled only into Debug, and it is one of the strings the Release proof looks
for.

The tree gives a label, an identifier, a frame and a hierarchy. It does not give
the SwiftUI view type or a source file. The agent gets from a note to the code
by searching for the identifier, then the label, then the names in the path.

## The overlay

Comment mode is its own window above everything else in the app, including
alerts. The window is created the first time comment mode comes on and is
hidden whenever it is off, so the app's own touches, key window and layout are
exactly what they were. The only thing added to the app's windows is the
two-finger long press, which never cancels a touch. This is why screenshots with
and without the tool are identical.

The window sits well above alert level. Apps sometimes put their own windows
just over alerts, and an overlay one level up would end under them.

The pictures attached to a note are taken before the composer opens and leave
the overlay out, so what the agent sees is the screen you were commenting on.

## Notes live in two places

The app keeps notes in its own Application Support folder. A comment made with
the phone unplugged is stored there and marked unsynced. When the relay next
reaches the app it pulls the note and both pictures, stores them, and only then
tells the app the note is safe. A note is always stored before it is confirmed.

The Mac store owns the status and the thread. When the agent acknowledges,
replies or resolves, the relay pushes the new state to the app, and a push that
fails is tried again on the next round. If a picture cannot be fetched after
three rounds the note goes through without it. A note is never lost because a
picture failed.

## A command, not a server

The agent side is a command line tool with a SQLite file behind it. An agent
with a shell can use it with nothing to register, and `watch` blocks until there
is something to do, which is all a loop needs. A protocol server would need a
config entry in every project and would do the same job.

Status changes are single conditional updates: "set resolved where the status is
pending or acknowledged". Two agents answering one note cannot both succeed, and
nothing leaves resolved or dismissed.

## The Mac window

The relay serves one page. It shows the latest picture from the app, draws the
element frames over it, and uses the same hit test as the app: the smallest
element containing the point. The function lives in `src/hit.ts`, is tested
there, and the relay puts that exact function into the page when it serves it,
so the tested copy is the one that runs.

A comment made in the window is posted to the app, not to the store. The app
makes the note, takes the pictures and shows the pin, and the note then comes
back through the same path as one made on the device.
