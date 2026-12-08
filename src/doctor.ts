import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { relayHealth } from "./relay";
import { home } from "./store";
import { discover, readApps } from "./targets";

const pkg = join(import.meta.dir, "..", "swift", "SimNote");
const XCRUN = "/usr/bin/xcrun";
const LEAK = /7SimNote|sim-note\/|_AXSSetAutomationEnabled|Comment Mode|New Comment/;
const MACHO = new Set(["feedface", "feedfacf", "cafebabe", "cefaedfe", "cffaedfe", "bebafeca"]);

const out = (argv: string[]) => Bun.spawnSync(argv, { stdout: "pipe", stderr: "ignore", stdin: "ignore" });
const isMachO = (f: string) => {
  try {
    return MACHO.has(readFileSync(f).subarray(0, 4).toString("hex"));
  } catch {
    return false;
  }
};

/** Every file under dir as a path relative to dir. */
function files(dir: string, skip = (_name: string) => false): string[] {
  const all: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (skip(e.name)) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) all.push(p.slice(dir.length + 1));
    }
  };
  walk(dir);
  return all;
}

function drift(dest: string): string[] {
  const want = ["Package.swift", ...files(join(pkg, "Sources")).map((f) => join("Sources", f))];
  const have = existsSync(join(dest, "Sources")) ? files(join(dest, "Sources")).map((f) => join("Sources", f)) : [];
  const same = (f: string) => {
    try {
      return readFileSync(join(pkg, f)).equals(readFileSync(join(dest, f)));
    } catch {
      return false;
    }
  };
  return [...new Set([...want, ...have])].filter((f) => !(want.includes(f) && same(f)));
}

/** Matching lines from nm and strings for one binary. */
function leaks(bin: string) {
  const lines = (argv: string[], re: RegExp) => out(argv).stdout.toString().split("\n").filter((l) => re.test(l));
  return { nm: lines([XCRUN, "nm", "-j", bin], /7SimNote/), strings: lines(["/usr/bin/strings", "-a", bin], LEAK) };
}

function release(app: string): string {
  if (!app.endsWith(".app") || !existsSync(app) || !statSync(app).isDirectory()) return `FAIL release: ${app} is not a built .app`;
  const plist = out(["/usr/bin/plutil", "-extract", "CFBundleExecutable", "raw", "-o", "-", join(app, "Info.plist")]);
  const name = plist.exitCode === 0 && plist.stdout.toString().trim() ? plist.stdout.toString().trim() : basename(app, ".app");
  const exe = join(app, name);
  if (!existsSync(exe) || !statSync(exe).isFile()) return `FAIL release: no executable ${name} in ${app}`;
  const bins = [exe];
  for (const f of files(app)) {
    const p = join(app, f);
    if (/^[^/]+\.dylib$/.test(f) || (/^Frameworks\/[^/]+\.framework\/[^/]+$/.test(f) && isMachO(p))) bins.push(p);
  }
  const hits = { nm: [] as string[], strings: [] as string[] };
  for (const b of bins) {
    const r = leaks(b);
    hits.nm.push(...r.nm);
    hits.strings.push(...r.strings);
  }
  const walk = (d: string): string[] =>
    readdirSync(d, { withFileTypes: true }).flatMap((e) => [...(/simnote/i.test(e.name) ? [join(d, e.name)] : []), ...(e.isDirectory() ? walk(join(d, e.name)) : [])]);
  const names = walk(app);
  if (!hits.nm.length && !hits.strings.length && !names.length) return "ok release build contains no SimNote";
  const first = (l: string[]) => l.slice(0, 3).map((x) => x.trim().slice(0, 80)).join(" | ");
  return `FAIL release build contains SimNote: nm ${hits.nm.length} [${first(hits.nm)}], strings ${hits.strings.length} [${first(hits.strings)}], names ${names.length} [${first(names)}]`;
}

export async function doctor(project?: string, releaseApp?: string): Promise<string[]> {
  const r: string[] = [`ok bun ${Bun.version}`];
  r.push(existsSync(XCRUN) ? `ok ${XCRUN} exists` : `FAIL ${XCRUN} missing: install the Xcode command line tools`);
  r.push(out(["ruby", "-e", "require 'xcodeproj'"]).exitCode === 0 ? "ok ruby xcodeproj gem" : "FAIL ruby xcodeproj gem missing: gem install xcodeproj");
  const live = await relayHealth();
  r.push(live ? `ok relay running on port ${live.port} (pid ${live.pid})` : `warn relay not running${existsSync(join(home(), "relay.json")) ? " (stale relay.json)" : ""}: sim-note open starts it`);
  const apps = readApps();
  r.push(apps.length ? `ok apps registered: ${apps.join(", ")}` : "warn no apps registered: run sim-note wire or sim-note apps add <bundle id>");
  const t = await discover();
  r.push(t.length ? `ok targets: ${t.map((x) => x.id).join(", ")}` : "warn no targets found right now");
  if (project) {
    const proj = resolve(project);
    const dir = dirname(proj);
    const dest = join(dir, "Packages", "SimNote");
    if (!existsSync(dest)) r.push("FAIL Packages/SimNote missing: run sim-note wire");
    else {
      const d = drift(dest);
      r.push(d.length ? `warn Packages/SimNote differs from this repo (${d.join(", ")}): run sim-note wire to refresh` : "ok Packages/SimNote matches this repo");
    }
    let pbx = "";
    try {
      pbx = readFileSync(join(proj, "project.pbxproj"), "utf8");
    } catch {}
    r.push(pbx.includes('XCLocalSwiftPackageReference "SimNote"') ? "ok project links the SimNote package" : "FAIL project.pbxproj has no XCLocalSwiftPackageReference \"SimNote\": run sim-note wire");
    const skip = (n: string) => n.startsWith(".") || ["Packages", "build", "DerivedData"].includes(n);
    const started = existsSync(dir) && files(dir, skip).some((f) => f.endsWith(".swift") && readFileSync(join(dir, f), "utf8").includes("SimNote.start()"));
    r.push(started ? "ok SimNote.start() found" : "warn no SimNote.start() in the project: add the start line");
  }
  if (releaseApp) r.push(release(resolve(releaseApp)));
  return r;
}
