import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { home } from "./store";

export type Target = {
  id: string;
  kind: "simulator" | "device";
  udid: string;
  name: string;
  bundleId: string;
  baseUrl: string;
  token: string;
};
export type Run = (argv: string[]) => Promise<{ code: number; stdout: string }>;

// Absolute path on purpose: PATH on this Mac has shims that reroute `xcrun simctl`.
// SIM_NOTE_XCRUN swaps in a stand-in script for tests and the manual check.
const xcrun = () => process.env.SIM_NOTE_XCRUN || "/usr/bin/xcrun";
const ENDPOINT = "Library/Caches/sim-note/endpoint.json";

export const realRun: Run = async (argv) => {
  try {
    const p = Bun.spawn(argv, { stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout: 30_000 });
    const [stdout, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
    return { code, stdout };
  } catch {
    return { code: 127, stdout: "" };
  }
};

const appsFile = () => join(home(), "apps.json");
export function readApps(): string[] {
  try {
    const ids = JSON.parse(readFileSync(appsFile(), "utf8")).bundleIds;
    return Array.isArray(ids) ? ids.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
export function writeApps(bundleIds: string[]): void {
  mkdirSync(home(), { recursive: true });
  writeFileSync(appsFile(), JSON.stringify({ bundleIds }, null, 2) + "\n");
}

/** Authenticated request to the app. Throws on connection failure or timeout. */
export function appFetch(t: Target, path: string, init: RequestInit = {}, ms = 5000): Promise<Response> {
  return fetch(t.baseUrl + path, {
    ...init,
    headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${t.token}` },
    signal: AbortSignal.timeout(ms),
  });
}

async function healthy(baseUrl: string): Promise<boolean> {
  try {
    return (await fetch(baseUrl + "/healthz", { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
}

function endpoint(file: string): { port: number; token: string } | null {
  try {
    const e = JSON.parse(readFileSync(file, "utf8"));
    return Number.isInteger(e.port) && typeof e.token === "string" ? e : null;
  } catch {
    return null;
  }
}

export async function simulatorTargets(run: Run, bundleIds = readApps()): Promise<Target[]> {
  if (!bundleIds.length) return [];
  const list = await run([xcrun(), "simctl", "list", "devices", "booted", "--json"]);
  if (list.code !== 0) return [];
  let booted: { udid: string; name: string }[];
  try {
    booted = (Object.values(JSON.parse(list.stdout).devices).flat() as any[]).filter((d) => d.state === "Booted");
  } catch {
    return [];
  }
  const found = await Promise.all(
    booted.flatMap((d) =>
      bundleIds.map(async (bundleId): Promise<Target | null> => {
        const c = await run([xcrun(), "simctl", "get_app_container", d.udid, bundleId, "data"]);
        if (c.code !== 0) return null;
        const e = endpoint(join(c.stdout.trim(), ENDPOINT));
        if (!e) return null;
        const baseUrl = `http://127.0.0.1:${e.port}`;
        if (!(await healthy(baseUrl))) return null;
        return { id: `${d.udid}:${bundleId}`, kind: "simulator", udid: d.udid, name: d.name, bundleId, baseUrl, token: e.token };
      }),
    ),
  );
  return found.filter((t) => t !== null);
}

/** Runs a devicectl command that writes JSON to a file and returns its `result`, or null. */
async function devicectl(run: Run, dir: string, args: string[]): Promise<any> {
  const out = join(dir, `${crypto.randomUUID()}.json`);
  const r = await run([xcrun(), "devicectl", ...args, "--json-output", out]);
  if (r.code !== 0) return null;
  try {
    return JSON.parse(readFileSync(out, "utf8")).result ?? null;
  } catch {
    return null;
  }
}

/** Tunnel IPv6 address of a device. Running this is also what keeps the tunnel up. */
export async function tunnelAddress(run: Run, udid: string): Promise<string | null> {
  const dir = mkdtempSync(join(tmpdir(), "sim-note-"));
  try {
    const r = await devicectl(run, dir, ["device", "info", "details", "--device", udid]);
    const a = r?.connectionProperties?.tunnelIPAddress;
    return typeof a === "string" && a ? a : null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function deviceTargets(run: Run, bundleIds = readApps()): Promise<Target[]> {
  if (!bundleIds.length) return [];
  const dir = mkdtempSync(join(tmpdir(), "sim-note-"));
  try {
    const devices: any[] = (await devicectl(run, dir, ["list", "devices"]))?.devices ?? [];
    const out: Target[] = [];
    for (const d of devices) {
      const conn = d.connectionProperties ?? {};
      const udid = d.hardwareProperties?.udid;
      if (!udid || conn.pairingState !== "paired" || !["connected", "available"].includes(conn.tunnelState)) continue;
      let addr: string | null | undefined;
      for (const bundleId of bundleIds) {
        const file = join(dir, `${crypto.randomUUID()}.json`);
        const c = await run([
          xcrun(), "devicectl", "device", "copy", "from", "--device", udid, "--domain-type", "appDataContainer",
          "--domain-identifier", bundleId, "--source", ENDPOINT, "--destination", file,
        ]);
        const e = c.code === 0 ? endpoint(file) : null;
        if (!e) continue;
        if (addr === undefined) addr = await tunnelAddress(run, udid);
        if (!addr) break;
        const baseUrl = `http://[${addr}]:${e.port}`;
        if (!(await healthy(baseUrl))) continue;
        out.push({ id: `${udid}:${bundleId}`, kind: "device", udid, name: d.deviceProperties?.name ?? udid, bundleId, baseUrl, token: e.token });
      }
    }
    return out;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const discover = async () => (await Promise.all([simulatorTargets(realRun), deviceTargets(realRun)])).flat();
