import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type Role = "human" | "agent";
export type Status = "pending" | "acknowledged" | "resolved" | "dismissed";
export type Msg = { role: Role; content: string; ts: string };
export type Note = {
  id: string;
  createdAt: string;
  origin: "overlay" | "mac";
  status: Status;
  intent: "fix" | "change" | "question" | "approve";
  severity: "blocking" | "important" | "suggestion";
  comment: string;
  thread: Msg[];
  updatedAt: string;
  element: {
    identifier: string | null;
    label: string | null;
    value: string | null;
    traits: string[];
    frame: { x: number; y: number; w: number; h: number };
    path: string;
    nearbyText: string[];
    sourceHint?: string;
  };
  context: {
    screen: string | null;
    bundleId: string;
    appVersion: string;
    build: string;
    device: string;
    udid: string;
    os: string;
    appearance: string;
    dynamicType: string;
    scale: number;
  };
  screenshotFull: string | null;
  screenshotCrop: string | null;
};

const ALLOWED: Record<string, Status[]> = {
  pending: ["acknowledged", "resolved", "dismissed"],
  acknowledged: ["resolved", "dismissed"],
};

export const home = () => process.env.SIM_NOTE_HOME || join(homedir(), ".sim-note");

let db: Database | undefined;
let dbPath = "";

function open(): Database {
  const path = process.env.SIM_NOTE_DB || join(home(), "store.db");
  if (db && path === dbPath) return db;
  db?.close();
  mkdirSync(dirname(path), { recursive: true });
  db = new Database(path);
  dbPath = path;
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA busy_timeout = 5000");
  db.run(`CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY, status TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
    bundleId TEXT, udid TEXT, dirty INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL)`);
  return db;
}

type Row = { id: string; status: Status; updatedAt: string; data: string };
const toNote = (r: Row): Note => ({ ...JSON.parse(r.data), id: r.id, status: r.status, updatedAt: r.updatedAt });
const now = () => new Date().toISOString();

export function upsertNote(note: Note): void {
  const d = open();
  d.transaction(() => {
    const row = d.query("SELECT * FROM notes WHERE id = ?").get(note.id) as Row | null;
    if (!row) {
      const n = { ...note, thread: note.thread ?? [], status: note.status ?? "pending", updatedAt: note.updatedAt ?? note.createdAt };
      d.query("INSERT INTO notes (id, status, createdAt, updatedAt, bundleId, udid, data) VALUES (?,?,?,?,?,?,?)")
        .run(n.id, n.status, n.createdAt, n.updatedAt, n.context?.bundleId ?? null, n.context?.udid ?? null, JSON.stringify(n));
      return;
    }
    const old = JSON.parse(row.data) as Note;
    const thread = [...old.thread];
    for (const m of note.thread ?? [])
      if (!thread.some((t) => t.role === m.role && t.content === m.content && t.ts === m.ts)) thread.push(m);
    const merged = {
      ...old,
      element: note.element,
      context: note.context,
      comment: note.comment,
      screenshotFull: note.screenshotFull,
      screenshotCrop: note.screenshotCrop,
      thread,
    };
    const json = JSON.stringify(merged);
    if (json === row.data) return;
    d.query("UPDATE notes SET data = ?, updatedAt = ?, bundleId = ?, udid = ? WHERE id = ?")
      .run(json, now(), merged.context?.bundleId ?? null, merged.context?.udid ?? null, note.id);
  })();
}

export function getNote(id: string): Note | null {
  const r = open().query("SELECT * FROM notes WHERE id = ?").get(id) as Row | null;
  return r ? toNote(r) : null;
}

export function listNotes(f: { status?: string; bundleId?: string; udid?: string } = {}): Note[] {
  const rows = open()
    .query(
      `SELECT * FROM notes WHERE (?1 IS NULL OR status = ?1) AND (?2 IS NULL OR bundleId = ?2)
       AND (?3 IS NULL OR udid = ?3) ORDER BY createdAt, id`,
    )
    .all(f.status ?? null, f.bundleId ?? null, f.udid ?? null) as Row[];
  return rows.map(toNote);
}

export function setStatus(id: string, from: Status, to: Status): boolean {
  if (!ALLOWED[from]?.includes(to)) return false;
  return open().query("UPDATE notes SET status = ?, updatedAt = ?, dirty = 1 WHERE id = ? AND status = ?").run(to, now(), id, from).changes > 0;
}

export function addThreadMessage(id: string, role: Role, content: string): boolean {
  const d = open();
  return d.transaction(() => {
    const row = d.query("SELECT * FROM notes WHERE id = ?").get(id) as Row | null;
    if (!row) return false;
    const data = JSON.parse(row.data);
    data.thread.push({ role, content, ts: now() });
    d.query("UPDATE notes SET data = ?, updatedAt = ?, dirty = 1 WHERE id = ?").run(JSON.stringify(data), now(), id);
    return true;
  })();
}

export function pendingSync(udid?: string): Note[] {
  const rows = open()
    .query("SELECT * FROM notes WHERE dirty = 1 AND (?1 IS NULL OR udid = ?1) ORDER BY createdAt, id")
    .all(udid ?? null) as Row[];
  return rows.map(toNote);
}

/** Clears the dirty flag, but only if the note has not changed since `updatedAt` was read. */
export function markSynced(id: string, updatedAt?: string): void {
  open().query("UPDATE notes SET dirty = 0 WHERE id = ?1 AND (?2 IS NULL OR updatedAt = ?2)").run(id, updatedAt ?? null);
}

/** Resolve an id or unique prefix (4+ chars). Throws on unknown or ambiguous. */
export function resolveId(prefix: string): string {
  if (prefix.length < 4) throw new Error(`id prefix too short: ${prefix}`);
  const ids = open().query("SELECT id FROM notes WHERE substr(id, 1, ?1) = ?2").all(prefix.length, prefix) as { id: string }[];
  if (ids.length === 0) throw new Error(`no note matches ${prefix}`);
  if (ids.length > 1) throw new Error(`ambiguous id prefix ${prefix}`);
  return ids[0].id;
}
