import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeApp, writeFakeXcrun } from "./fake-app";

const bin = join(import.meta.dir, "..", "bin", "sim-note");
let dir: string;
let env: Record<string, string>;

const note = (id: string) => ({
  id, createdAt: "2026-12-01T10:00:00.000Z", origin: "overlay", status: "pending", intent: "fix",
  severity: "blocking", comment: "bad", thread: [], updatedAt: "2026-12-01T10:00:00.000Z",
  element: { identifier: "b", label: "Join", value: null, traits: [], frame: { x: 0, y: 0, w: 1, h: 1 }, path: "R", nearbyText: [] },
  context: { screen: "Home", bundleId: "com.x", appVersion: "1", build: "1", device: "d", udid: "U", os: "27", appearance: "dark", dynamicType: "l", scale: 3 },
  screenshotFull: null, screenshotCrop: null,
});

function spawn(...args: string[]) {
  return Bun.spawn([bin, ...args], { env, stdout: "pipe", stderr: "pipe" });
}
async function sn(...args: string[]) {
  const p = spawn(...args);
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
}
function importNotes(...ids: string[]) {
  const f = join(dir, `n-${Math.random()}.json`);
  writeFileSync(f, JSON.stringify(ids.map(note)));
  return sn("import", f);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sn-cli-"));
  // watch starts a relay: give it its own home and port, and an xcrun that finds nothing.
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = String(probe.port);
  probe.stop(true);
  env = {
    ...(process.env as Record<string, string>),
    SIM_NOTE_DB: join(dir, "t.db"), SIM_NOTE_HOME: join(dir, "home"), SIM_NOTE_SHOTS: join(dir, "shots"),
    SIM_NOTE_PORT: port, SIM_NOTE_XCRUN: "/usr/bin/false",
  };
});

afterEach(() => {
  const f = join(dir, "home", "relay.json");
  if (existsSync(f)) process.kill(JSON.parse(readFileSync(f, "utf8")).pid);
});

test("import then list --pending --json", async () => {
  expect((await importNotes("aaaa1111-x")).code).toBe(0);
  const r = await sn("list", "--pending", "--json");
  expect(r.code).toBe(0);
  expect(JSON.parse(r.out).map((n: any) => n.id)).toEqual(["aaaa1111-x"]);
});

test("ack, reply, resolve change show output", async () => {
  await importNotes("aaaa1111-x");
  const show = async () => JSON.parse((await sn("show", "aaaa1111-x", "--json")).out);
  expect((await sn("ack", "aaaa")).code).toBe(0);
  expect((await show()).status).toBe("acknowledged");
  expect((await sn("reply", "aaaa", "looking", "now")).code).toBe(0);
  expect((await sn("resolve", "aaaa", "--summary", "fixed spacing")).code).toBe(0);
  const n = await show();
  expect(n.status).toBe("resolved");
  expect(n.thread.map((m: any) => `${m.role}:${m.content}`)).toEqual(["agent:looking now", "agent:Resolved: fixed spacing"]);
  const again = await sn("ack", "aaaa");
  expect(again.code).toBe(1);
  expect(again.err).toContain("cannot move");
});

test("dismiss needs a reason", async () => {
  await importNotes("aaaa1111-x");
  expect((await sn("dismiss", "aaaa")).code).toBe(64);
  expect((await sn("dismiss", "aaaa", "--reason", "by design")).code).toBe(0);
  const n = JSON.parse((await sn("show", "aaaa", "--json")).out);
  expect(n.status).toBe("dismissed");
  expect(n.thread[0].content).toBe("Dismissed: by design");
});

test("id prefix and ambiguity", async () => {
  await importNotes("abcd1111-x", "abcd2222-y");
  expect((await sn("show", "abcd1")).code).toBe(0);
  const amb = await sn("show", "abcd");
  expect(amb.code).toBe(1);
  expect(amb.err).toContain("ambiguous");
  expect((await sn("show", "zzzz")).code).toBe(1);
  expect((await sn("show", "ab")).code).toBe(1);
});

test("unknown verb prints help and exits 64", async () => {
  const r = await sn("wire");
  expect(r.code).toBe(64);
  expect(r.err).toContain("watch");
});

test("watch times out with []", async () => {
  const r = await sn("watch", "--timeout", "1");
  expect(r.code).toBe(2);
  expect(JSON.parse(r.out)).toEqual([]);
});

test("watch unblocks on import", async () => {
  const w = spawn("watch", "--timeout", "30");
  await Bun.sleep(700);
  const t = Date.now();
  await importNotes("aaaa1111-x");
  const out = await new Response(w.stdout).text();
  expect(await w.exited).toBe(0);
  expect(Date.now() - t).toBeLessThan(2000);
  expect(JSON.parse(out)).toHaveLength(1);
});

test("apps add, list, remove", async () => {
  expect((await sn("apps", "list")).out.trim()).toBe("no apps");
  await sn("apps", "add", "com.x.y");
  await sn("apps", "add", "com.x.y");
  await sn("apps", "add", "com.x.z");
  expect(JSON.parse(readFileSync(join(dir, "home", "apps.json"), "utf8"))).toEqual({ bundleIds: ["com.x.y", "com.x.z"] });
  await sn("apps", "remove", "com.x.y");
  expect((await sn("apps", "list")).out.trim()).toBe("com.x.z");
  expect((await sn("apps", "add")).code).toBe(64);
});

test("watch starts one relay, a second relay exits 0", async () => {
  expect((await sn("watch", "--timeout", "0")).code).toBe(2);
  const { pid, port } = JSON.parse(readFileSync(join(dir, "home", "relay.json"), "utf8"));
  expect(String(port)).toBe(env.SIM_NOTE_PORT);
  const health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
  expect(health).toMatchObject({ ok: true, pid });
  const again = await sn("relay");
  expect(again.code).toBe(0);
  expect(again.out).toContain("already running");
  process.kill(pid, "SIGTERM");
  await Bun.sleep(300);
  expect(existsSync(join(dir, "home", "relay.json"))).toBe(false);
});

test("targets and toggle reach the app found through xcrun", async () => {
  const app = fakeApp({ bundleId: "com.x.y" });
  try {
    app.writeEndpoint(join(dir, "container"));
    env.SIM_NOTE_XCRUN = writeFakeXcrun(dir, join(dir, "container"));
    expect((await sn("toggle", "on")).code).toBe(1);
    await sn("apps", "add", "com.x.y");
    const t = JSON.parse((await sn("targets", "--json")).out);
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ id: "FAKE-SIM-1:com.x.y", kind: "simulator", name: "Fake iPhone" });
    expect(t[0].token).toBeUndefined();
    expect((await sn("toggle", "on")).out).toContain("comment mode on");
    expect(app.mode()).toBe(true);
    expect((await sn("toggle")).out).toContain("comment mode off");
    expect(app.mode()).toBe(false);
    expect((await sn("toggle", "--target", "nope", "on")).code).toBe(1);
    expect((await sn("toggle", "maybe")).code).toBe(64);
  } finally {
    app.stop();
  }
});
