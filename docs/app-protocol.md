# App protocol

The SimNote package runs a small HTTP server inside a Debug build. The Mac relay is its only client. The app serves, the Mac pulls.

## Finding the app

On launch the app writes `Library/Caches/sim-note/endpoint.json` in its data container:

```json
{"port": 60182, "token": "hex", "bundleId": "com.example.app", "appVersion": "1.4", "build": "99", "pid": 123}
```

- Simulator: `xcrun simctl get_app_container <udid> <bundleId> data`, then read the file. Host is `127.0.0.1`.
- iPhone: `xcrun devicectl device copy from --device <udid> --domain-type appDataContainer --domain-identifier <bundleId> --source Library/Caches/sim-note/endpoint.json --destination <tmp>`. Host is the tunnel address from `xcrun devicectl device info details --device <udid> --json-output <tmp>` at `result.connectionProperties.tunnelIPAddress`, used as `http://[addr]:port`. Running that `info details` command every 5 seconds keeps the tunnel up.

The port changes on every launch. A connection refused or a 401 means the app relaunched: read `endpoint.json` again.

## Auth

Every request except `GET /healthz` needs `Authorization: Bearer <token>`. Otherwise 401.

## Endpoints

All JSON unless noted. Frames are in points, origin top left of the screen.

`GET /healthz` returns `{"ok": true}`.

`GET /info` returns the context object plus the current mode:

```json
{"screen": "Home", "bundleId": "", "appVersion": "", "build": "", "device": "iPhone18,1", "os": "27.0",
 "appearance": "dark", "dynamicType": "large", "scale": 3, "width": 402, "height": 874, "mode": false}
```

`GET /elements` returns `{"width": 402, "height": 874, "elements": [Element]}`. Front-most first. The first call after launch can take up to 2 seconds while the app turns on its accessibility tree.

```json
{"identifier": "topbar.profile", "label": "Profile", "value": "", "traits": ["button"],
 "frame": {"x": 16, "y": 70, "w": 40, "h": 40}, "path": "topbar.profile", "nearbyText": ["Search"]}
```

`nearbyText` is filled only on a stored note. `GET /elements` leaves it out, so the list stays small.


`GET /screenshot` returns `image/png` of the whole screen at device scale, without the sim-note overlay.

`GET /notes` returns `{"notes": [Note]}`. `GET /notes?unsynced=1` returns only notes the relay has not confirmed. A note is the shape in the README, except the two screenshot fields are absent (fetch the PNGs instead) and `context.udid` is absent (the relay fills it).

`GET /notes/<id>/full.png` and `GET /notes/<id>/crop.png` return `image/png`.

`POST /notes` creates a note from the Mac. The app takes the screenshots and fills context. Body:

```json
{"comment": "text", "intent": "change", "severity": "suggestion", "element": Element}
```

Returns the created note with `origin` set to `mac`.

`POST /notes/<id>/state` is how the relay confirms a note and pushes Mac-side changes. Body: `{"status": "acknowledged", "thread": [ThreadMessage]}`. Both keys optional. The app replaces its status and thread with these and marks the note synced. The Mac store owns the thread, so the push replaces the app's copy. Returns `{"ok": true}`. 404 for an unknown id.

`POST /mode` with `{"on": true}` turns comment mode on or off on the device. Returns `{"mode": true}`.
