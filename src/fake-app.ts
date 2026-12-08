// Stand-in for the in-app SimNote server, following docs/app-protocol.md.
// The tests import it. Run as a script it sets up a fake simulator for a manual check:
//   bun src/fake-app.ts <dir>
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

type Frame = { x: number; y: number; w: number; h: number };
const W = 402;
const H = 874;

/** Grayscale PNG with filled rectangles. */
export function png(w: number, h: number, rects: (Frame & { v: number })[] = []): Uint8Array {
  const raw = Buffer.alloc((w + 1) * h, 16);
  for (let y = 0; y < h; y++) raw[y * (w + 1)] = 0;
  for (const r of rects)
    for (let y = Math.max(0, r.y); y < Math.min(h, r.y + r.h); y++)
      raw.fill(r.v, y * (w + 1) + 1 + Math.max(0, r.x), y * (w + 1) + 1 + Math.min(w, r.x + r.w));
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(Bun.hash.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head[8] = 8;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

const el = (identifier: string, label: string, frame: Frame, traits: string[] = []) => ({
  identifier, label, value: "", traits, frame, path: identifier, nearbyText: [] as string[],
});
export const ELEMENTS = [
  el("topbar.profile", "Profile", { x: 16, y: 70, w: 40, h: 40 }, ["button"]),
  el("topbar.search", "Search", { x: 346, y: 70, w: 40, h: 40 }, ["button"]),
  el("home.title", "Welcome Back", { x: 16, y: 130, w: 370, h: 44 }, ["header"]),
  el("home.join", "Join Now", { x: 36, y: 232, w: 330, h: 52 }, ["button"]),
  el("home.card", "Membership Card", { x: 16, y: 200, w: 370, h: 220 }),
  el("home.list", "Recent Check Ins", { x: 16, y: 450, w: 370, h: 300 }),
  el("root", "", { x: 0, y: 0, w: W, h: H }),
];

export function fakeApp(opts: { token?: string; bundleId?: string; port?: number; hostname?: string } = {}) {
  const token = opts.token ?? crypto.randomUUID().replaceAll("-", "");
  const bundleId = opts.bundleId ?? "com.example.fake";
  const notes = new Map<string, any>();
  const synced = new Set<string>();
  const stateCalls: { id: string; body: any }[] = [];
  let mode = false;
  let stateFail = 0;
  const info = () => ({
    screen: "Home", bundleId, appVersion: "1.0", build: "1", device: "iPhone18,1", os: "27.0",
    appearance: "dark", dynamicType: "large", scale: 1, width: W, height: H,
  });
  const shot = () => png(W, H, ELEMENTS.slice(0, -1).reverse().map((e, i) => ({ ...e.frame, v: 40 + i * 30 })));

  function addNote(over: Record<string, unknown> = {}) {
    const { width, height, ...context } = info();
    const n = {
      id: crypto.randomUUID(), createdAt: new Date().toISOString(), origin: "overlay", status: "pending", intent: "change",
      severity: "suggestion", comment: "Too tight", thread: [], updatedAt: new Date().toISOString(), element: ELEMENTS[3], context, ...over,
    };
    notes.set(n.id, n);
    return n;
  }

  const png200 = (bytes: Uint8Array) => new Response(bytes, { headers: { "Content-Type": "image/png" } });
  const server = Bun.serve({
    hostname: opts.hostname ?? "127.0.0.1",
    port: opts.port ?? 0,
    async fetch(req) {
      const url = new URL(req.url);
      const p = url.pathname;
      const get = req.method === "GET";
      if (get && p === "/healthz") return Response.json({ ok: true });
      if (req.headers.get("authorization") !== `Bearer ${token}`) return Response.json({ error: "unauthorized" }, { status: 401 });
      if (get && p === "/info") return Response.json({ ...info(), mode });
      if (get && p === "/elements") return Response.json({ width: W, height: H, elements: ELEMENTS });
      if (get && p === "/screenshot") return png200(shot());
      if (get && p === "/notes") {
        const all = [...notes.values()];
        return Response.json({ notes: url.searchParams.has("unsynced") ? all.filter((n) => !synced.has(n.id)) : all });
      }
      if (!get && p === "/notes") {
        const b = await req.json();
        if (!b.comment || !b.element) return Response.json({ error: "comment and element are required" }, { status: 400 });
        return Response.json(addNote({ origin: "mac", comment: b.comment, intent: b.intent, severity: b.severity, element: b.element }));
      }
      if (!get && p === "/mode") {
        mode = !!(await req.json()).on;
        return Response.json({ mode });
      }
      const m = p.match(/^\/notes\/([^/]+)\/(full\.png|crop\.png|state)$/);
      const n = m && notes.get(m[1]);
      if (!m || !n) return Response.json({ error: "not found" }, { status: 404 });
      if (get && m[2] === "full.png") return png200(shot());
      if (get && m[2] === "crop.png") return png200(png(n.element.frame.w, n.element.frame.h, [{ x: 4, y: 4, w: n.element.frame.w - 8, h: n.element.frame.h - 8, v: 150 }]));
      if (!get && m[2] === "state") {
        if (stateFail) return Response.json({ error: "forced" }, { status: stateFail });
        const body = await req.json();
        stateCalls.push({ id: n.id, body });
        if (body.status) n.status = body.status;
        if (body.thread) n.thread = body.thread;
        synced.add(n.id);
        return Response.json({ ok: true });
      }
      return Response.json({ error: "not found" }, { status: 404 });
    },
  });

  /** Writes endpoint.json the way the app does on launch. */
  function writeEndpoint(container: string) {
    const dir = join(container, "Library/Caches/sim-note");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "endpoint.json"), JSON.stringify({ port: server.port, token, bundleId, appVersion: "1.0", build: "1", pid: process.pid }));
  }

  return { port: server.port!, token, bundleId, notes, synced, stateCalls, addNote, writeEndpoint, failState: (status: number) => (stateFail = status), mode: () => mode, stop: () => server.stop(true) };
}

/** Writes a script that answers the two simctl calls discovery makes and fails everything else. */
export function writeFakeXcrun(dir: string, container: string, udid = "FAKE-SIM-1"): string {
  const file = join(dir, "xcrun");
  writeFileSync(file, `#!/bin/sh
case "$1 $2" in
"simctl list") echo '{"devices":{"fake.runtime":[{"udid":"${udid}","name":"Fake iPhone","state":"Booted"}]}}' ;;
"simctl get_app_container") echo "${container}" ;;
*) exit 1 ;;
esac
`);
  chmodSync(file, 0o755);
  return file;
}

if (import.meta.main) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: bun src/fake-app.ts <dir>");
    process.exit(64);
  }
  const container = join(dir, "container");
  const app = fakeApp();
  app.writeEndpoint(container);
  app.addNote();
  const xcrun = writeFakeXcrun(dir, container);
  console.log(`fake app on 127.0.0.1:${app.port}, bundle id ${app.bundleId}, one note waiting`);
  console.log(`export SIM_NOTE_HOME=${join(dir, "home")} SIM_NOTE_SHOTS=${join(dir, "shots")} SIM_NOTE_XCRUN=${xcrun} SIM_NOTE_PORT=4781`);
  console.log(`then: sim-note apps add ${app.bundleId} && sim-note relay`);
}
