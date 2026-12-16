import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ELEMENTS, fakeApp } from "./fake-app";
import { hitTest } from "./hit";
import { createRelay } from "./relay";
import { getNote, listNotes, pendingSync } from "./store";
import { deviceTargets, simulatorTargets, writeApps, type Run } from "./targets";

const BUNDLE = "com.example.fake";
const UDID = "SIM-1";
const bin = join(import.meta.dir, "..", "bin", "sim-note");
let dir: string;
let container: string;
let app: ReturnType<typeof fakeApp>;
let calls: string[][];
const stops: (() => void)[] = [];

/** Canned simctl: one booted simulator with BUNDLE installed in `container`. No devices. */
const run: Run = async (argv) => {
  calls.push(argv);
  if (argv[1] === "simctl" && argv[2] === "list")
    return { code: 0, stdout: JSON.stringify({ devices: { rt: [{ udid: UDID, name: "Test Phone", state: "Booted" }] } }) };
  if (argv[1] === "simctl" && argv[2] === "get_app_container")
    return argv[3] === UDID && argv[4] === BUNDLE ? { code: 0, stdout: container + "\n" } : { code: 2, stdout: "" };
  return { code: 1, stdout: "" };
};

async function sn(...args: string[]) {
  const p = Bun.spawn([bin, ...args], { env: process.env as Record<string, string>, stdout: "pipe", stderr: "pipe" });
  expect(await p.exited).toBe(0);
}
const isPng = (b: Uint8Array) => b[0] === 137 && b[1] === 80 && b[2] === 78 && b[3] === 71;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sn-relay-"));
  container = join(dir, "container");
  Object.assign(process.env, { SIM_NOTE_HOME: join(dir, "home"), SIM_NOTE_DB: join(dir, "t.db"), SIM_NOTE_SHOTS: join(dir, "shots") });
  delete process.env.SIM_NOTE_XCRUN;
  writeApps([BUNDLE, "com.not.installed"]);
  calls = [];
  app = fakeApp({ bundleId: BUNDLE });
  app.writeEndpoint(container);
  stops.push(app.stop);
});
afterEach(() => {
  for (const s of stops.splice(0)) s();
});

test("hit test picks the smallest element containing the point", () => {
  const f = (x: number, y: number, w: number, h: number) => ({ frame: { x, y, w, h } });
  const big = f(0, 0, 100, 100), mid = f(10, 10, 50, 50), small = f(20, 20, 10, 10), twin = f(20, 20, 10, 10);
  expect(hitTest([big, mid, small, twin], 25, 25)).toBe(small);
  expect(hitTest([big, mid, small], 40, 40)).toBe(mid);
  expect(hitTest([big, mid, small], 90, 90)).toBe(big);
  expect(hitTest([big, mid, small], 30, 30)).toBe(mid); // right and bottom edges are outside
  expect(hitTest([big], 100, 5)).toBeNull();
  expect(hitTest([], 1, 1)).toBeNull();
});

test("discovery finds a simulator target and calls xcrun by absolute path", async () => {
  const found = await simulatorTargets(run);
  expect(found).toEqual([
    { id: `${UDID}:${BUNDLE}`, kind: "simulator", udid: UDID, name: "Test Phone", bundleId: BUNDLE, baseUrl: `http://127.0.0.1:${app.port}`, token: app.token },
  ]);
  expect(calls.length).toBe(3);
  expect(calls.every((c) => c[0] === "/usr/bin/xcrun")).toBe(true);
  expect(calls[0].slice(1)).toEqual(["simctl", "list", "devices", "booted", "--json"]);
});

test("a stale endpoint.json from a dead app is not listed", async () => {
  app.stop();
  expect(existsSync(join(container, "Library/Caches/sim-note/endpoint.json"))).toBe(true);
  expect(await simulatorTargets(run)).toEqual([]);
});

test("no registered apps means no commands run", async () => {
  writeApps([]);
  expect(await simulatorTargets(run)).toEqual([]);
  expect(await deviceTargets(run)).toEqual([]);
  expect(calls).toEqual([]);
});

test("discovery finds a paired device over its tunnel address", async () => {
  const phone = fakeApp({ bundleId: BUNDLE, hostname: "::1" });
  stops.push(phone.stop);
  const flag = (argv: string[], name: string) => argv[argv.indexOf(name) + 1];
  const dev = (udid: string, tunnelState: string, pairingState = "paired") => ({
    hardwareProperties: { udid }, deviceProperties: { name: `Phone ${udid}` }, connectionProperties: { tunnelState, pairingState },
  });
  const deviceRun: Run = async (argv) => {
    calls.push(argv);
    const a = argv.slice(1, 5).join(" ");
    if (a === "devicectl list devices --json-output")
      writeFileSync(argv[5], JSON.stringify({ result: { devices: [dev("D1", "connected"), dev("D2", "unavailable"), dev("D3", "connected", "unpaired")] } }));
    else if (a === "devicectl device copy from") {
      if (flag(argv, "--domain-identifier") !== BUNDLE || flag(argv, "--source") !== "Library/Caches/sim-note/endpoint.json") return { code: 1, stdout: "" };
      writeFileSync(flag(argv, "--destination"), JSON.stringify({ port: phone.port, token: phone.token }));
    } else if (a === "devicectl device info details")
      writeFileSync(flag(argv, "--json-output"), JSON.stringify({ result: { connectionProperties: { tunnelIPAddress: "::1" } } }));
    else return { code: 1, stdout: "" };
    return { code: 0, stdout: "" };
  };
  expect(await deviceTargets(deviceRun)).toEqual([
    { id: `D1:${BUNDLE}`, kind: "device", udid: "D1", name: "Phone D1", bundleId: BUNDLE, baseUrl: `http://[::1]:${phone.port}`, token: phone.token },
  ]);
  expect(calls.every((c) => c[0] === "/usr/bin/xcrun")).toBe(true);
  expect(calls.some((c) => c.includes("D2") || c.includes("D3"))).toBe(false);

  // The relay keepalive asks for the tunnel details of each active device.
  const relay = createRelay(deviceRun, 0);
  await relay.discoverDevices();
  calls = [];
  await relay.keepalive();
  expect(calls.map((c) => c.slice(1, 7))).toEqual([["devicectl", "device", "info", "details", "--device", "D1"]]);
});

test("a phone that is unplugged mid session picks up both sides' changes when it is plugged back in", async () => {
  const phone = fakeApp({ bundleId: BUNDLE });
  stops.push(phone.stop);
  // Each plug in gets a new way to reach the same running app. Unplugged, requests hang instead of being refused.
  const cable = () => {
    const c = { up: true, port: 0 };
    const s = Bun.serve({
      hostname: "::1", port: 0,
      fetch: async (req) => {
        if (!c.up) return new Promise<Response>(() => {});
        const u = new URL(req.url);
        const body = req.method === "POST" ? await req.text() : undefined;
        return fetch(`http://127.0.0.1:${phone.port}${u.pathname}${u.search}`, { method: req.method, headers: { Authorization: req.headers.get("authorization") ?? "" }, body });
      },
    });
    stops.push(() => s.stop(true));
    c.port = s.port!;
    return c;
  };
  let plug = cable();
  const deviceRun: Run = async (argv) => {
    const out = argv[argv.indexOf("--json-output") + 1];
    const a = argv.slice(1, 5).join(" ");
    if (a.startsWith("devicectl list devices"))
      writeFileSync(out, JSON.stringify({ result: { devices: [{ hardwareProperties: { udid: "D1" }, deviceProperties: { name: "Phone" }, connectionProperties: { pairingState: "paired", tunnelState: plug.up ? "connected" : "unavailable" } }] } }));
    else if (a === "devicectl device copy from" && plug.up && argv.includes(BUNDLE))
      writeFileSync(argv[argv.indexOf("--destination") + 1], JSON.stringify({ port: plug.port, token: phone.token }));
    else if (a === "devicectl device info details")
      writeFileSync(out, JSON.stringify({ result: { connectionProperties: plug.up ? { tunnelIPAddress: "::1" } : {} } }));
    else return { code: 1, stdout: "" };
    return { code: 0, stdout: "" };
  };

  const relay = createRelay(deviceRun, 0);
  await relay.discoverDevices();
  const before = phone.addNote({ comment: "Before" });
  await relay.round();
  expect(getNote(before.id)?.comment).toBe("Before");

  plug.up = false;
  const during = phone.addNote({ comment: "While unplugged" });
  await sn("resolve", before.id, "Fixed");
  await relay.round(); // gives up on the hanging request and drops the phone
  expect(relay.targets.size).toBe(0);
  await relay.discoverDevices();
  expect(relay.targets.size).toBe(0);
  expect(getNote(during.id)).toBeNull();
  expect(phone.notes.get(before.id).status).toBe("pending");

  plug = cable();
  await relay.discoverDevices();
  await relay.round();
  expect(getNote(during.id)?.comment).toBe("While unplugged");
  expect(phone.notes.get(before.id).status).toBe("resolved");
  expect(listNotes()).toHaveLength(2);
  expect(pendingSync("D1")).toHaveLength(0);
}, 20_000);

test("an unsynced note lands in the store with both pictures, and a second round changes nothing", async () => {
  const relay = createRelay(run, 0);
  await relay.discoverSims();
  const n = app.addNote({ comment: "Too tight" });
  await relay.round();

  const got = getNote(n.id)!;
  expect(got).toMatchObject({ comment: "Too tight", status: "pending", origin: "overlay" });
  expect(got.context.udid).toBe(UDID);
  expect(got.screenshotFull).toBe(join(dir, "shots", BUNDLE, `${n.id}-full.png`));
  expect(got.screenshotCrop).toBe(join(dir, "shots", BUNDLE, `${n.id}-crop.png`));
  expect(isPng(readFileSync(got.screenshotFull!))).toBe(true);
  expect(isPng(readFileSync(got.screenshotCrop!))).toBe(true);
  expect(app.stateCalls).toEqual([{ id: n.id, body: { status: "pending", thread: [] } }]);
  expect(app.synced.has(n.id)).toBe(true);

  await relay.round();
  expect(app.stateCalls).toHaveLength(1);
  expect(getNote(n.id)).toEqual(got);
  expect(listNotes()).toHaveLength(1);
});

test("a note whose picture cannot be fetched is stored anyway and confirmed once the picture arrives", async () => {
  const relay = createRelay(run, 0);
  await relay.discoverSims();
  const n = app.addNote();
  // An unwritable shots folder: a file sits where the directory should be.
  writeFileSync(join(dir, "shots"), "");
  await relay.round();
  expect(getNote(n.id)).toMatchObject({ screenshotFull: null, screenshotCrop: null });
  expect(app.stateCalls).toHaveLength(0);

  process.env.SIM_NOTE_SHOTS = join(dir, "shots2");
  await relay.round();
  expect(existsSync(getNote(n.id)!.screenshotCrop!)).toBe(true);
  expect(app.stateCalls).toHaveLength(1);
});

test("reply and resolve reach the app, and wait while the app is down", async () => {
  const relay = createRelay(run, 0);
  await relay.discoverSims();
  const n = app.addNote();
  await relay.round();

  await sn("reply", n.id, "on it");
  await sn("resolve", n.id, "--summary", "padding fixed");
  expect(pendingSync(UDID).map((x) => x.id)).toEqual([n.id]);
  await relay.round();
  const last = app.stateCalls.at(-1)!;
  expect(last.body.status).toBe("resolved");
  expect(last.body.thread.map((m: any) => `${m.role}:${m.content}`)).toEqual(["agent:on it", "agent:Resolved: padding fixed"]);
  expect(app.notes.get(n.id).status).toBe("resolved");
  expect(pendingSync()).toEqual([]);

  // App goes down, the agent keeps writing.
  const { port, token } = app;
  app.stop();
  await sn("reply", n.id, "also checked dark mode");
  await relay.round();
  await relay.round();
  expect(relay.targets.size).toBe(0);
  expect(pendingSync().map((x) => x.id)).toEqual([n.id]);

  // Same app comes back on the same port with its notes.
  const back = fakeApp({ bundleId: BUNDLE, port, token });
  stops.push(back.stop);
  back.notes.set(n.id, app.notes.get(n.id));
  await relay.discoverSims();
  await relay.round();
  expect(back.stateCalls.at(-1)!.body.thread).toHaveLength(3);
  expect(pendingSync()).toEqual([]);
});

test("a relaunched app on a new port with a new token is picked up again", async () => {
  const relay = createRelay(run, 0);
  await relay.discoverSims();
  await relay.round();

  app.stop();
  const next = fakeApp({ bundleId: BUNDLE });
  stops.push(next.stop);
  next.writeEndpoint(container);
  const n = next.addNote({ comment: "after relaunch" });
  await relay.round(); // connection refused: drop, rediscover
  expect(relay.targets.get(`${UDID}:${BUNDLE}`)!.token).toBe(next.token);
  await relay.round();
  expect(getNote(n.id)!.comment).toBe("after relaunch");

  // A 401 (token no longer valid) takes the same path.
  relay.targets.get(`${UDID}:${BUNDLE}`)!.token = "wrong";
  const m = next.addNote({ comment: "after 401" });
  await relay.round();
  await relay.round();
  expect(getNote(m.id)!.comment).toBe("after 401");
});

test("relay HTTP: host and origin checks, proxies, notes and pictures", async () => {
  const relay = createRelay(run, 0);
  const server = relay.listen();
  stops.push(() => server.stop(true));
  await relay.discoverSims();
  const base = `http://127.0.0.1:${server.port}`;
  const id = encodeURIComponent(`${UDID}:${BUNDLE}`);
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

  // Host and Origin
  const badHost = await relay.handle(new Request(`${base}/api/health`, { headers: { host: "evil.example" } }));
  expect(badHost.status).toBe(403);
  expect((await relay.handle(new Request(`${base}/api/health`, { headers: { host: `localhost:${server.port}` } }))).status).toBe(200);
  expect((await post(`/api/targets/${id}/mode`, { on: true }, { Origin: "http://evil.example" })).status).toBe(403);
  expect(app.mode()).toBe(false);
  expect((await post(`/api/targets/${id}/mode`, { on: true }, { Origin: base })).status).toBe(200);
  expect(app.mode()).toBe(true);

  // Health, targets, page
  expect(await (await fetch(`${base}/api/health`)).json()).toMatchObject({ ok: true, app: "sim-note", port: server.port });
  expect(await (await fetch(`${base}/api/targets`)).json()).toEqual([{ id: `${UDID}:${BUNDLE}`, kind: "simulator", udid: UDID, name: "Test Phone", bundleId: BUNDLE }]);
  const page = await fetch(base + "/");
  expect(page.headers.get("content-type")).toContain("text/html");
  const html = await page.text();
  expect(html).toContain("function hitTest(");
  expect(html).not.toContain("HIT_TEST");

  // Proxies
  expect((await (await fetch(`${base}/api/targets/${id}/elements`)).json()).elements).toHaveLength(ELEMENTS.length);
  expect(await (await fetch(`${base}/api/targets/${id}/info`)).json()).toMatchObject({ screen: "Home", mode: true, width: 402 });
  const shot = await fetch(`${base}/api/targets/${id}/screenshot`);
  expect(shot.headers.get("content-type")).toBe("image/png");
  expect(isPng(new Uint8Array(await shot.arrayBuffer()))).toBe(true);
  expect((await fetch(`${base}/api/targets/nope/info`)).status).toBe(404);
  expect((await fetch(`${base}/api/targets/${id}/mode`)).status).toBe(405);

  // Notes: one from the device, then one from the window
  const first = app.addNote({ createdAt: "2026-12-01T10:00:00.000Z" });
  const r = await post(`/api/targets/${id}/notes`, { comment: "From the Mac", intent: "fix", severity: "blocking", element: ELEMENTS[0] });
  expect(r.status).toBe(200);
  const made = await r.json();
  expect(made).toMatchObject({ origin: "mac", comment: "From the Mac" });
  const notes = await (await fetch(`${base}/api/notes?target=${id}`)).json();
  expect(notes.map((n: any) => n.id)).toEqual([made.id, first.id]);
  expect(await (await fetch(`${base}/api/notes?target=${encodeURIComponent("OTHER:" + BUNDLE)}`)).json()).toEqual([]);
  expect((await post(`/api/targets/${id}/notes`, { intent: "fix" })).status).toBe(400);

  for (const which of ["crop", "full"]) {
    const img = await fetch(`${base}/api/notes/${made.id}/${which}.png`);
    expect(img.headers.get("content-type")).toBe("image/png");
    expect(isPng(new Uint8Array(await img.arrayBuffer()))).toBe(true);
  }
  expect((await fetch(`${base}/api/notes/unknown/crop.png`)).status).toBe(404);

  // App gone: the proxy answers 502 and the target is dropped
  app.stop();
  expect((await fetch(`${base}/api/targets/${id}/info`)).status).toBe(502);
  expect((await fetch(`${base}/api/targets/${id}/info`)).status).toBe(404);
});

test("a stale token in endpoint.json drops the target, then the next read recovers, without a rediscovery loop", async () => {
  const file = join(container, "Library/Caches/sim-note/endpoint.json");
  const fresh = readFileSync(file, "utf8");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(fresh), token: "old" }));
  const relay = createRelay(run, 0);
  await relay.discoverSims();
  expect(relay.targets.get(`${UDID}:${BUNDLE}`)!.token).toBe("old"); // /healthz needs no token
  const n = app.addNote();
  calls = [];
  await relay.round();
  await relay.round();
  expect(getNote(n.id)).toBeNull();
  expect(calls.filter((c) => c[2] === "list").length).toBeLessThanOrEqual(2); // one rediscovery per round at most
  writeFileSync(file, fresh);
  await relay.round();
  await relay.round();
  expect(getNote(n.id)).not.toBeNull();
});

test("a note whose pictures keep failing is stored and confirmed on the app after 3 tries", async () => {
  const relay = createRelay(run, 0);
  await relay.discoverSims();
  const n = app.addNote();
  writeFileSync(join(dir, "shots"), ""); // a file where the folder should be, so saving fails
  await relay.round();
  await relay.round();
  expect(app.stateCalls).toHaveLength(0);
  await relay.round();
  expect(getNote(n.id)).toMatchObject({ comment: "Too tight", screenshotFull: null, screenshotCrop: null });
  expect(app.stateCalls).toHaveLength(1);
  expect(app.synced.has(n.id)).toBe(true);
  await relay.round();
  expect(app.stateCalls).toHaveLength(1);
});

test("a state push keeps dirty for 401, 500 and a refused connection, and clears it only for 404", async () => {
  const relay = createRelay(run, 0);
  await relay.discoverSims();
  const n = app.addNote();
  await relay.round();
  await sn("reply", n.id, "one");
  expect(pendingSync().map((x) => x.id)).toEqual([n.id]);

  app.failState(500);
  await relay.round();
  expect(pendingSync().map((x) => x.id)).toEqual([n.id]);
  app.failState(401);
  await relay.round();
  expect(pendingSync().map((x) => x.id)).toEqual([n.id]);
  app.failState(0);

  const { port, token } = app;
  app.stop();
  await relay.round();
  expect(pendingSync().map((x) => x.id)).toEqual([n.id]);

  const back = fakeApp({ bundleId: BUNDLE, port, token }); // up again, but it has no such note
  stops.push(back.stop);
  await relay.discoverSims();
  await relay.round();
  expect(pendingSync()).toEqual([]);
});

test("the app's own bundle id is kept, and the target's fills in only when it is missing", async () => {
  const relay = createRelay(run, 0);
  await relay.discoverSims();
  const ctx = (bundleId: string) => ({
    screen: "Home", bundleId, appVersion: "1.0", build: "1", device: "iPhone18,1", os: "27.0", appearance: "dark", dynamicType: "large", scale: 1,
  });
  const own = app.addNote({ context: ctx("com.app.own") });
  const none = app.addNote({ context: ctx("") });
  await relay.round();
  expect(getNote(own.id)!.context.bundleId).toBe("com.app.own");
  expect(getNote(none.id)!.context.bundleId).toBe(BUNDLE);
});
