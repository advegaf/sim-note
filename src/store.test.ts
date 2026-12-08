import { beforeEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addThreadMessage, getNote, listNotes, markSynced, pendingSync, setStatus, upsertNote, type Note } from "./store";

const mk = (id: string, over: Partial<Note> = {}): Note => ({
  id,
  createdAt: "2026-12-01T10:00:00.000Z",
  origin: "overlay",
  status: "pending",
  intent: "fix",
  severity: "important",
  comment: "too tight",
  thread: [{ role: "human", content: "hi", ts: "2026-12-01T10:00:01.000Z" }],
  updatedAt: "2026-12-01T10:00:00.000Z",
  element: {
    identifier: "btn", label: "Join", value: null, traits: ["button"],
    frame: { x: 1, y: 2, w: 3, h: 4 }, path: "Root > Join", nearbyText: ["Welcome"], sourceHint: "A.swift:9",
  },
  context: {
    screen: "Home", bundleId: "com.x", appVersion: "1.0", build: "5", device: "iPhone", udid: "U1",
    os: "27.0", appearance: "dark", dynamicType: "large", scale: 3,
  },
  screenshotFull: "/tmp/f.png",
  screenshotCrop: null,
  ...over,
});

beforeEach(() => {
  process.env.SIM_NOTE_DB = join(mkdtempSync(join(tmpdir(), "sn-")), "t.db");
});

test("round trip", () => {
  const n = mk("11111111-aaaa");
  upsertNote(n);
  expect(getNote(n.id)).toEqual(n);
  expect(getNote("nope")).toBeNull();
});

test("upsert twice is idempotent", () => {
  const n = mk("a-1");
  upsertNote(n);
  const first = getNote(n.id);
  upsertNote(n);
  expect(getNote(n.id)).toEqual(first!);
  expect(listNotes()).toHaveLength(1);
});

test("upsert does not move a resolved note back to pending", () => {
  upsertNote(mk("a-1"));
  expect(setStatus("a-1", "pending", "resolved")).toBe(true);
  upsertNote(mk("a-1", { comment: "edited" }));
  const n = getNote("a-1")!;
  expect(n.status).toBe("resolved");
  expect(n.comment).toBe("edited");
});

test("setStatus allowed and refused moves", () => {
  upsertNote(mk("a-1"));
  expect(setStatus("a-1", "acknowledged", "resolved")).toBe(false); // stale from
  expect(setStatus("a-1", "pending", "pending")).toBe(false);
  expect(setStatus("a-1", "pending", "acknowledged")).toBe(true);
  expect(setStatus("a-1", "acknowledged", "pending")).toBe(false);
  expect(setStatus("a-1", "pending", "dismissed")).toBe(false); // stale from
  expect(setStatus("a-1", "acknowledged", "dismissed")).toBe(true);
  expect(setStatus("a-1", "dismissed", "resolved")).toBe(false);
  expect(setStatus("zzz", "pending", "resolved")).toBe(false);
  upsertNote(mk("b-1"));
  expect(setStatus("b-1", "pending", "resolved")).toBe(true);
  expect(setStatus("b-1", "resolved", "acknowledged")).toBe(false);
});

test("thread append and merge on upsert", () => {
  upsertNote(mk("a-1"));
  expect(addThreadMessage("a-1", "agent", "on it")).toBe(true);
  expect(addThreadMessage("nope", "agent", "x")).toBe(false);
  upsertNote(mk("a-1", { thread: [{ role: "human", content: "hi", ts: "2026-12-01T10:00:01.000Z" }, { role: "human", content: "more", ts: "2026-12-01T10:05:00.000Z" }] }));
  const t = getNote("a-1")!.thread;
  expect(t.map((m) => m.content)).toEqual(["hi", "on it", "more"]);
});

test("dirty flag set and cleared", () => {
  upsertNote(mk("a-1"));
  expect(pendingSync()).toHaveLength(0);
  setStatus("a-1", "pending", "acknowledged");
  expect(pendingSync().map((n) => n.id)).toEqual(["a-1"]);
  expect(pendingSync("other")).toHaveLength(0);
  expect(pendingSync("U1")).toHaveLength(1);
  markSynced("a-1");
  expect(pendingSync()).toHaveLength(0);
  addThreadMessage("a-1", "agent", "hello");
  expect(pendingSync()).toHaveLength(1);
});

test("list filters", () => {
  upsertNote(mk("a-1"));
  upsertNote(mk("b-1", { context: { ...mk("x").context, bundleId: "com.y", udid: "U2" } }));
  setStatus("a-1", "pending", "resolved");
  expect(listNotes({ status: "pending" }).map((n) => n.id)).toEqual(["b-1"]);
  expect(listNotes({ bundleId: "com.x" }).map((n) => n.id)).toEqual(["a-1"]);
  expect(listNotes({ udid: "U2" })).toHaveLength(1);
});
