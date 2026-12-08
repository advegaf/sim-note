import { beforeEach, expect, test } from "bun:test";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const bin = join(import.meta.dir, "..", "bin", "sim-note");
const pkg = join(import.meta.dir, "..", "swift", "SimNote");
let dir: string;
let env: Record<string, string>;

async function sn(...args: string[]) {
  const p = Bun.spawn([bin, ...args], { env, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sn-doc-"));
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = String(probe.port);
  probe.stop(true);
  env = {
    ...(process.env as Record<string, string>),
    SIM_NOTE_DB: join(dir, "t.db"), SIM_NOTE_HOME: join(dir, "home"), SIM_NOTE_SHOTS: join(dir, "shots"),
    SIM_NOTE_PORT: port, SIM_NOTE_XCRUN: "/usr/bin/false",
  };
});

const hasClang = Bun.spawnSync(["/usr/bin/xcrun", "clang", "--version"], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;
if (!hasClang) console.log("SKIPPED: /usr/bin/xcrun clang is unavailable, the --release fixture tests cannot run");

/** A fake X.app whose executable is a real Mach-O built from `source`, compiled inside `srcDir`. */
function fakeApp(srcDir: string, source: string) {
  mkdirSync(srcDir, { recursive: true });
  writeFileSync(join(srcDir, "main.c"), source);
  const app = join(dir, "X.app");
  mkdirSync(app);
  writeFileSync(join(app, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>Xbin</string></dict></plist>
`);
  const r = Bun.spawnSync(["/usr/bin/xcrun", "clang", "-g", "-o", join(app, "Xbin"), join(srcDir, "main.c")]);
  expect(r.exitCode).toBe(0);
  return app;
}

test.skipIf(!hasClang)("doctor --release fails on a build that contains SimNote", async () => {
  const app = fakeApp(join(dir, "src"), 'const char *e = "sim-note/endpoint.json";\nvoid $s7SimNote4testyyF(void) {}\nint main(void) { $s7SimNote4testyyF(); return e[0]; }\n');
  const r = await sn("doctor", "--release", app);
  expect(r.code).toBe(1);
  expect(r.out).toMatch(/^FAIL release build contains SimNote/m);
});

test.skipIf(!hasClang)("doctor --release passes a clean build made inside a path containing simnote", async () => {
  const app = fakeApp(join(dir, "wt-simnote-thing"), "int main(void) { return 0; }\n");
  const r = await sn("doctor", "--release", app);
  expect(r.out).toContain("ok release build contains no SimNote");
  expect(r.code).toBe(0);
});

test("doctor --release fails on something that is not an app", async () => {
  const r = await sn("doctor", "--release", join(dir, "nope.app"));
  expect(r.code).toBe(1);
  mkdirSync(join(dir, "Empty.app"));
  expect((await sn("doctor", "--release", join(dir, "Empty.app"))).code).toBe(1);
});

test("doctor with a project: missing package fails, drift warns", async () => {
  const proj = join(dir, "proj");
  mkdirSync(join(proj, "App.xcodeproj"), { recursive: true });
  writeFileSync(join(proj, "App.xcodeproj", "project.pbxproj"), '/* XCLocalSwiftPackageReference "SimNote" */\n');
  writeFileSync(join(proj, "AppMain.swift"), "func f() { SimNote.start() }\n");
  const missing = await sn("doctor", join(proj, "App.xcodeproj"));
  expect(missing.code).toBe(1);
  expect(missing.out).toContain("FAIL Packages/SimNote missing");

  cpSync(pkg, join(proj, "Packages", "SimNote"), { recursive: true });
  const same = await sn("doctor", join(proj, "App.xcodeproj"));
  expect(same.code).toBe(0);
  expect(same.out).toContain("ok Packages/SimNote matches");
  expect(same.out).toContain("ok SimNote.start() found");

  appendFileSync(join(proj, "Packages", "SimNote", "Sources", "SimNote", "SimNote.swift"), " ");
  const drifted = await sn("doctor", join(proj, "App.xcodeproj"));
  expect(drifted.code).toBe(0);
  expect(drifted.out).toMatch(/warn Packages\/SimNote differs .*SimNote\.swift/);
});

test("doctor with a project that has no link or start line", async () => {
  const proj = join(dir, "proj");
  mkdirSync(join(proj, "App.xcodeproj"), { recursive: true });
  writeFileSync(join(proj, "App.xcodeproj", "project.pbxproj"), "{}\n");
  cpSync(pkg, join(proj, "Packages", "SimNote"), { recursive: true });
  const r = await sn("doctor", join(proj, "App.xcodeproj"));
  expect(r.code).toBe(1);
  expect(r.out).toContain("FAIL project.pbxproj has no XCLocalSwiftPackageReference");
  expect(r.out).toContain("warn no SimNote.start()");
});

test("wire links the package, registers the bundle id, and is safe to run twice", async () => {
  const proj = join(dir, "App.xcodeproj");
  const make = Bun.spawnSync(["ruby", "-e", `require 'xcodeproj'
p = Xcodeproj::Project.new(ARGV[0])
t = p.new_target(:application, 'App', :ios, '17.0')
t.build_configurations.each { |c| c.build_settings['PRODUCT_BUNDLE_IDENTIFIER'] = 'com.example.wired' }
p.save`, proj]);
  if (make.exitCode !== 0) return console.log("SKIPPED: xcodeproj gem could not create a project");
  const pbx = join(proj, "project.pbxproj");
  const before = readFileSync(pbx, "utf8");

  const first = await sn("wire", proj);
  expect(first.code).toBe(0);
  expect(first.out).toContain("SimNote.start()");
  expect(first.out).toContain("added com.example.wired");
  const after = readFileSync(pbx, "utf8");
  expect(after).toContain('XCLocalSwiftPackageReference "SimNote"');
  expect(after).toContain("XCSwiftPackageProductDependency");
  expect(after).toContain("productRef = ");
  const b = new Set(before.split("\n"));
  const a = new Set(after.split("\n"));
  expect([...a].filter((l) => !b.has(l)).length).toBeLessThan(30);
  expect([...b].filter((l) => !a.has(l))).toEqual([]);
  expect(readFileSync(join(dir, "Packages", "SimNote", "VERSION"), "utf8").trim()).toMatch(/^[0-9a-f]{7,}$/);
  expect((await sn("apps", "list")).out.trim()).toBe("com.example.wired");

  const second = await sn("wire", proj);
  expect(second.code).toBe(0);
  expect(second.out).toContain("already linked");
  expect(readFileSync(pbx, "utf8")).toBe(after);
  expect(Bun.spawnSync(["ruby", "-e", "require 'xcodeproj'; Xcodeproj::Project.open(ARGV[0])", proj]).exitCode).toBe(0);
  expect((await sn("apps", "list")).out.trim()).toBe("com.example.wired");
  expect((await sn("doctor", proj)).out).toContain("ok project links the SimNote package");
});

test("wire fails on a missing project", async () => {
  expect((await sn("wire", join(dir, "Nope.xcodeproj"))).code).toBe(1);
});
