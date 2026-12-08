import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ensureRelay, runRelay } from "./relay";
import { addThreadMessage, getNote, listNotes, resolveId, setStatus, upsertNote, type Note } from "./store";
import { doctor } from "./doctor";
import { appFetch, discover, readApps, writeApps } from "./targets";

const HELP = `sim-note <verb>
  list [--pending] [--status <s>] [--bundle <id>] [--json]   list notes
  show <id> [--json]                                         show one note
  ack <id>                                                   pending to acknowledged
  reply <id> <message>                                       add an agent reply
  resolve <id> [--summary <text>]                            mark resolved
  dismiss <id> --reason <text>                               mark dismissed
  watch [--timeout <seconds>] [--bundle <id>]                start the relay if needed, block until a note is pending
  import <file.json>                                         add notes from a JSON file
  apps add <bundleId> | remove <bundleId> | list             apps the relay looks for
  relay                                                      run the relay in the foreground
  open                                                       start the relay if needed and open the Mac window
  targets [--json]                                           running apps the relay can reach
  toggle [--target <id>] [on|off]                            comment mode on the device
  wire <App.xcodeproj> [--target <name>]                     add the SimNote package to an app target
  doctor [<App.xcodeproj>] [--release <Built.app>]           check the setup; --release proves a build has no SimNote
  help                                                       this text`;

class Usage extends Error {}

const BOOL = new Set(["json", "pending"]);
function parse(argv: string[]) {
  const pos: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) pos.push(a);
    else if (BOOL.has(a.slice(2))) flags[a.slice(2)] = true;
    else if (i + 1 < argv.length) flags[a.slice(2)] = argv[++i];
    else throw new Usage(`${a} needs a value`);
  }
  return { pos, flags };
}

const line = (n: Note) =>
  `${n.id.slice(0, 8)}  ${n.status.padEnd(12)} ${n.severity.padEnd(10)} ${n.element.label ?? n.element.identifier ?? "?"}: ${n.comment}`;
const show = (n: Note) =>
  [
    `${n.id}  ${n.status}  ${n.intent}  ${n.severity}`,
    `screen: ${n.context.screen ?? "?"}  element: ${n.element.label ?? n.element.identifier ?? "?"}  (${n.element.path})`,
    `comment: ${n.comment}`,
    `crop: ${n.screenshotCrop ?? "none"}`,
    `full: ${n.screenshotFull ?? "none"}`,
    ...n.thread.map((m) => `  [${m.role}] ${m.content}`),
  ].join("\n");

function target(pos: string[], i = 0) {
  if (!pos[i]) throw new Usage("missing id");
  return resolveId(pos[i]);
}

function move(id: string, to: "acknowledged" | "resolved" | "dismissed") {
  const n = getNote(id)!;
  if (!setStatus(id, n.status, to)) throw new Error(`cannot move ${id.slice(0, 8)} from ${n.status} to ${to}`);
}

async function run(argv: string[]) {
  const [verb, ...rest] = argv;
  if (verb === "help") return console.log(HELP);
  const { pos, flags } = parse(rest);
  const json = flags.json === true;
  switch (verb) {
    case "list": {
      const status = flags.pending ? "pending" : (flags.status as string | undefined);
      const notes = listNotes({ status, bundleId: flags.bundle as string | undefined });
      if (json) console.log(JSON.stringify(notes, null, 2));
      else console.log(notes.map(line).join("\n") || "no notes");
      return;
    }
    case "show": {
      const n = getNote(target(pos))!;
      console.log(json ? JSON.stringify(n, null, 2) : show(n));
      return;
    }
    case "ack": {
      const id = target(pos);
      move(id, "acknowledged");
      return console.log(`acknowledged ${id.slice(0, 8)}`);
    }
    case "reply": {
      const id = target(pos);
      if (!pos[1]) throw new Usage("missing message");
      addThreadMessage(id, "agent", pos.slice(1).join(" "));
      return console.log(`replied to ${id.slice(0, 8)}`);
    }
    case "resolve": {
      const id = target(pos);
      move(id, "resolved");
      if (typeof flags.summary === "string") addThreadMessage(id, "agent", `Resolved: ${flags.summary}`);
      return console.log(`resolved ${id.slice(0, 8)}`);
    }
    case "dismiss": {
      if (typeof flags.reason !== "string" || !flags.reason) throw new Usage("--reason is required");
      const id = target(pos);
      move(id, "dismissed");
      addThreadMessage(id, "agent", `Dismissed: ${flags.reason}`);
      return console.log(`dismissed ${id.slice(0, 8)}`);
    }
    case "watch": {
      const secs = flags.timeout === undefined ? 300 : Number(flags.timeout);
      if (!(secs >= 0)) throw new Usage("--timeout must be a number");
      await ensureRelay().catch((e) => console.error(`sim-note: ${(e as Error).message}`));
      const end = Date.now() + secs * 1000;
      for (;;) {
        const p = listNotes({ status: "pending", bundleId: flags.bundle as string | undefined });
        if (p.length) return console.log(JSON.stringify(p, null, 2));
        if (Date.now() >= end) {
          console.log("[]");
          process.exit(2);
        }
        await Bun.sleep(500);
      }
    }
    case "import": {
      if (!pos[0]) throw new Usage("missing file");
      const data = JSON.parse(readFileSync(pos[0], "utf8"));
      const notes: Note[] = Array.isArray(data) ? data : [data];
      for (const n of notes) upsertNote(n);
      return console.log(`imported ${notes.length}`);
    }
    case "apps": {
      const apps = readApps();
      if (pos[0] === "list") return console.log(apps.join("\n") || "no apps");
      if ((pos[0] !== "add" && pos[0] !== "remove") || !pos[1]) throw new Usage("apps add <bundleId> | remove <bundleId> | list");
      writeApps(pos[0] === "add" ? [...new Set([...apps, pos[1]])] : apps.filter((a) => a !== pos[1]));
      return console.log(`${pos[0] === "add" ? "added" : "removed"} ${pos[1]}`);
    }
    case "relay":
      return runRelay();
    case "open": {
      const port = await ensureRelay();
      Bun.spawnSync(["/usr/bin/open", `http://127.0.0.1:${port}/`]);
      return;
    }
    case "targets": {
      const all = (await discover()).map(({ token, ...t }) => t);
      if (json) console.log(JSON.stringify(all, null, 2));
      else console.log(all.map((t) => `${t.id}  ${t.kind}  ${t.name}`).join("\n") || "no targets");
      return;
    }
    case "toggle": {
      if (pos[0] && pos[0] !== "on" && pos[0] !== "off") throw new Usage("toggle takes on or off");
      const all = await discover();
      const t = flags.target ? all.find((x) => x.id === flags.target) : all.length === 1 ? all[0] : undefined;
      if (!t) {
        if (flags.target) throw new Error(`no target ${flags.target}`);
        if (!all.length) throw new Error("no app with sim-note is running");
        throw new Error(`more than one target, pass --target <id>:\n${all.map((x) => x.id).join("\n")}`);
      }
      const on = pos[0] ? pos[0] === "on" : !(await (await appFetch(t, "/info")).json()).mode;
      const r = await appFetch(t, "/mode", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ on }) });
      if (!r.ok) throw new Error(`app answered ${r.status}`);
      return console.log(`comment mode ${on ? "on" : "off"} on ${t.name}`);
    }
    case "wire": {
      if (!pos[0]) throw new Usage("missing project");
      const wire = join(import.meta.dir, "..", "bin", "wire.rb");
      const p = Bun.spawnSync(["ruby", wire, pos[0], ...(typeof flags.target === "string" ? [flags.target] : [])], { stderr: "inherit" });
      const out = p.stdout.toString();
      const id = out.match(/^bundle-id: (.*)$/m)?.[1].trim();
      process.stdout.write(out.replace(/^bundle-id: .*\n?/m, ""));
      if (p.exitCode !== 0) process.exit(1);
      if (!id) return console.log("could not read a bundle id: run sim-note apps add <bundle id> yourself");
      if (id.includes("$(")) return console.log(`bundle id ${id} uses a build setting: run sim-note apps add <bundle id> yourself`);
      writeApps([...new Set([...readApps(), id])]);
      return console.log(`added ${id}`);
    }
    case "doctor": {
      if (flags.release === true) throw new Usage("--release needs a path");
      const lines = await doctor(pos[0], flags.release as string | undefined);
      console.log(lines.join("\n"));
      if (lines.some((l) => l.startsWith("FAIL"))) process.exit(1);
      return;
    }
    default:
      throw new Usage(verb ? `unknown verb: ${verb}` : "no verb");
  }
}

try {
  await run(process.argv.slice(2));
} catch (e) {
  const msg = (e as Error).message;
  if (e instanceof Usage) {
    console.error(msg);
    console.error(HELP);
    process.exit(64);
  }
  console.error(`sim-note: ${msg}`);
  process.exit(1);
}
