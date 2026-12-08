import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hitTest } from "./hit";
import { getNote, home, listNotes, markSynced, pendingSync, upsertNote, type Note } from "./store";
import { appFetch, deviceTargets, realRun, simulatorTargets, tunnelAddress, type Run, type Target } from "./targets";

export const relayPort = () => Number(process.env.SIM_NOTE_PORT) || 4780;
const shots = () => process.env.SIM_NOTE_SHOTS || join(home(), "shots");
const json = (body: unknown, status = 200) => Response.json(body, { status });
const JSON_POST = { method: "POST", headers: { "Content-Type": "application/json" } };

export function createRelay(run: Run = realRun, port = relayPort()) {
  const targets = new Map<string, Target>();
  let stale = false;
  const pictureTries = new Map<string, number>();
  let ready: Promise<void> | undefined;

  function replace(kind: Target["kind"], found: Target[]) {
    for (const [id, t] of targets) if (t.kind === kind) targets.delete(id);
    for (const t of found) targets.set(t.id, t);
  }
  const discoverSims = async () => replace("simulator", await simulatorTargets(run));
  const discoverDevices = async () => replace("device", await deviceTargets(run));
  async function keepalive() {
    const udids = new Set([...targets.values()].filter((t) => t.kind === "device").map((t) => t.udid));
    for (const udid of udids) await tunnelAddress(run, udid);
  }

  /** Request to the app. Connection failure or a 401 means it relaunched: drop the target and rediscover. */
  async function call(t: Target, path: string, init?: RequestInit): Promise<Response> {
    try {
      const r = await appFetch(t, path, init);
      if (r.status === 401) throw new Error("401 from app");
      return r;
    } catch (e) {
      if (targets.get(t.id) === t) targets.delete(t.id);
      stale = true;
      throw e;
    }
  }

  async function savePng(t: Target, id: string, which: "full" | "crop"): Promise<string | null> {
    try {
      const r = await call(t, `/notes/${id}/${which}.png`);
      if (!r.ok) return null;
      const dir = join(shots(), t.bundleId);
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${id}-${which}.png`);
      writeFileSync(file, new Uint8Array(await r.arrayBuffer()));
      return file;
    } catch {
      return null;
    }
  }

  async function pushState(t: Target, n: Note) {
    const r = await call(t, `/notes/${n.id}/state`, { ...JSON_POST, body: JSON.stringify({ status: n.status, thread: n.thread }) });
    // 404: the app no longer has this note, so there is nothing left to push to.
    if (r.ok || r.status === 404) markSynced(n.id, n.updatedAt);
  }

  async function syncTarget(t: Target) {
    const r = await call(t, "/notes?unsynced=1");
    if (!r.ok) return;
    for (const n of ((await r.json()).notes ?? []) as Note[]) {
      // The id becomes part of a file name, so it must be a plain token.
      if (!/^[\w-]+$/.test(n?.id ?? "") || typeof n.createdAt !== "string") continue;
      const old = getNote(n.id);
      const full = (await savePng(t, n.id, "full")) ?? old?.screenshotFull ?? null;
      const crop = (await savePng(t, n.id, "crop")) ?? old?.screenshotCrop ?? null;
      upsertNote({ ...n, context: { ...n.context, bundleId: n.context?.bundleId || t.bundleId, udid: t.udid }, screenshotFull: full, screenshotCrop: crop });
      // Without both pictures the note stays unconfirmed so the next round tries again, but only 3 times in all.
      const tries = full && crop ? 0 : (pictureTries.get(n.id) ?? 0) + 1;
      if (tries >= 3 || !tries) {
        pictureTries.delete(n.id);
        await pushState(t, getNote(n.id)!);
      } else pictureTries.set(n.id, tries);
    }
    for (const n of pendingSync(t.udid)) if (n.context.bundleId === t.bundleId) await pushState(t, n);
  }

  let chain: Promise<void> = Promise.resolve();
  /** One sync pass over every target. Passes never overlap. */
  const round = () =>
    (chain = chain
      .then(async () => {
        await Promise.all([...targets.values()].map((t) => syncTarget(t).catch(() => {})));
        if (stale) {
          stale = false;
          await discoverSims();
        }
      })
      .catch(() => {}));

  const page = () =>
    readFileSync(join(import.meta.dir, "window.html"), "utf8").replace("/*HIT_TEST*/", () => hitTest.toString());

  async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!hosts.includes(req.headers.get("host") ?? "")) return json({ error: "bad host" }, 403);
    const origin = req.headers.get("origin");
    if (req.method === "POST" && origin && !hosts.some((h) => origin === `http://${h}`)) return json({ error: "bad origin" }, 403);

    const p = url.pathname;
    if (req.method === "GET") {
      if (p === "/") return new Response(page(), { headers: { "Content-Type": "text/html; charset=utf-8" } });
      if (p === "/api/health") return json({ ok: true, app: "sim-note", pid: process.pid, port });
      if (p === "/api/targets") {
        await ready;
        return json([...targets.values()].map(({ id, kind, udid, name, bundleId }) => ({ id, kind, udid, name, bundleId })));
      }
      if (p === "/api/notes") {
        const id = url.searchParams.get("target");
        const i = id ? id.indexOf(":") : -1;
        const filter = id ? { udid: id.slice(0, i), bundleId: id.slice(i + 1) } : {};
        return json(listNotes(filter).reverse());
      }
      const img = p.match(/^\/api\/notes\/([^/]+)\/(crop|full)\.png$/);
      if (img) {
        const n = getNote(decodeURIComponent(img[1]));
        const file = img[2] === "crop" ? n?.screenshotCrop : n?.screenshotFull;
        if (!file || !existsSync(file)) return json({ error: "no picture" }, 404);
        return new Response(Bun.file(file), { headers: { "Content-Type": "image/png" } });
      }
    }
    const m = p.match(/^\/api\/targets\/([^/]+)\/(screenshot|elements|info|notes|mode)$/);
    if (m) {
      const post = m[2] === "notes" || m[2] === "mode";
      if (req.method !== (post ? "POST" : "GET")) return json({ error: "method not allowed" }, 405);
      const t = targets.get(decodeURIComponent(m[1]));
      if (!t) return json({ error: "target not found" }, 404);
      try {
        const r = await call(t, `/${m[2]}`, post ? { ...JSON_POST, body: await req.text() } : undefined);
        const body = await r.arrayBuffer();
        // Pull the new note into the store before answering, so the window lists it at once.
        if (m[2] === "notes" && r.ok) await round();
        return new Response(body, { status: r.status, headers: { "Content-Type": r.headers.get("content-type") ?? "application/json" } });
      } catch {
        return json({ error: "app not reachable" }, 502);
      }
    }
    return json({ error: "not found" }, 404);
  }

  function listen() {
    const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: handle });
    port = server.port!;
    return server;
  }

  /** Background work: sync every 2 s, simulators every 5 s, devices every 10 s, tunnel keepalive every 5 s. */
  function loop() {
    ready = discoverSims();
    setInterval(discoverSims, 5000);
    // devicectl is slow: each job skips its turn while its last run is still going, so calls never stack.
    const every = (ms: number, job: () => Promise<unknown>) => {
      let busy = false;
      const tick = async () => {
        if (busy) return;
        busy = true;
        await job().catch(() => {});
        busy = false;
      };
      void tick();
      setInterval(tick, ms);
    };
    every(10_000, discoverDevices);
    every(5000, keepalive);
    void (async () => {
      for (;;) {
        await round();
        await Bun.sleep(2000);
      }
    })();
  }

  return { targets, discoverSims, discoverDevices, keepalive, round, handle, listen, loop };
}

type Health = { pid: number; port: number };
export async function relayHealth(port = relayPort()): Promise<Health | null> {
  try {
    const j = await (await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) })).json();
    return j.app === "sim-note" ? j : null;
  } catch {
    return null;
  }
}

/** `sim-note relay`: foreground, single instance. */
export async function runRelay() {
  const live = await relayHealth();
  if (live) return console.log(`relay already running on port ${live.port} (pid ${live.pid})`);
  const relay = createRelay();
  const port = relay.listen().port;
  const file = join(home(), "relay.json");
  mkdirSync(home(), { recursive: true });
  writeFileSync(file, JSON.stringify({ pid: process.pid, port }) + "\n");
  const bye = () => {
    rmSync(file, { force: true });
    process.exit(0);
  };
  process.on("SIGINT", bye);
  process.on("SIGTERM", bye);
  relay.loop();
  console.log(`relay on http://127.0.0.1:${port}/`);
}

/** Starts the relay detached unless one already answers. Returns its port. */
export async function ensureRelay(): Promise<number> {
  const port = relayPort();
  if (await relayHealth(port)) return port;
  mkdirSync(home(), { recursive: true });
  const log = openSync(join(home(), "relay.log"), "a");
  spawn(process.execPath, [join(import.meta.dir, "cli.ts"), "relay"], { detached: true, stdio: ["ignore", log, log] }).unref();
  for (let i = 0; i < 50; i++) {
    await Bun.sleep(100);
    if (await relayHealth(port)) return port;
  }
  throw new Error(`relay did not start, see ${join(home(), "relay.log")}`);
}
