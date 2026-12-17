// A fake paperboatd and session runtime (paperboat/docs/control.md, runtime.md), for sessions.test.ts and the
// browser tests that run a cell; and a zip writer, for a station package (.pst).
import net from "node:net";
import zlib from "node:zlib";

const frame = (m: object) => {
  const b = Buffer.from(JSON.stringify(m));
  const h = Buffer.alloc(4);
  h.writeUInt32LE(b.length);
  return Buffer.concat([h, b]);
};
const isChdir = (code: string) => code.includes("PAPERBOAT_PROJECT");

/** A session runtime. `fail` fails, `write` fails as a write into a read-only folder does, `hang` never answers, `die` ends the process, `slow` answers after 300 ms,
 *  `figure` is a JulixPlot figure (whose SVG it prints when asked), anything else prints itself. `evals` gets every cell's code as it arrives,
 *  `dirs` the folder of each change of folder. */
export function fakeRuntime(sock: string, evals: string[], dirs: string[] = []) {
  return net
    .createServer((c) => {
      c.write(
        frame({
          type: "hello",
          protocol: "paperboat-runtime/0",
          mode: "session",
          runtime: { name: "python", version: "3.12.16" },
          ops: ["eval"],
        }),
      );
      let buf = Buffer.alloc(0);
      c.on("data", (d) => {
        buf = Buffer.concat([buf, d]);
        while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
          const m = JSON.parse(buf.subarray(4, 4 + buf.readUInt32LE(0)).toString());
          buf = buf.subarray(4 + buf.readUInt32LE(0));
          const code = String(m.args?.code ?? "");
          if (m.op === "eval" && !isChdir(code)) evals.push(code);
          if (m.op === "eval" && isChdir(code))
            dirs.push(JSON.parse(/"PAPERBOAT_PROJECT"\], ("(?:[^"\\]|\\.)*")\)/.exec(code)![1]));
          if (code.startsWith("write"))
            c.write(
              frame({
                id: m.id,
                ok: false,
                error: { type: "OSError", message: "[Errno 30] Read-only file system: 'figure.svg'" },
              }),
            );
          else if (code === "fail")
            c.write(frame({ id: m.id, ok: false, error: { type: "ValueError", message: "no" } }));
          else if (code === "hang") {
            /* busy */
          } else if (code === "die") c.destroy();
          else if (code === "figure")
            c.write(
              frame({
                id: m.id,
                ok: true,
                result: {
                  data: { "text/plain": "Figure(600×450)", "application/vnd.paperboat.figure+json": '{"scene":{}}' },
                },
              }),
            );
          else if (code.includes('MIME"image/svg+xml"')) {
            c.write(frame({ type: "stream", id: m.id, name: "stdout", text: "<svg/>" }));
            c.write(frame({ id: m.id, ok: true, result: { data: null } }));
          } else if (code === "slow")
            setTimeout(() => c.write(frame({ id: m.id, ok: true, result: { data: null } })), 300);
          else {
            c.write(frame({ type: "stream", id: m.id, name: "stdout", text: `${code}\n` }));
            c.write(frame({ id: m.id, ok: true, result: { data: null } }));
          }
        }
      });
    })
    .listen(sock);
}

/** paperboatd (its leases keep `readonly_paths` unless `keeps` is false): session leases on the fake runtime; exec leases end on the first `ps` with `execLog` as their
 *  log (the nth exec lease the nth of a list, its last for the rest); `volumes` answers `volumes`. Every request lands in `calls`. */
export function fakeDaemon(
  sock: string,
  ipc: string,
  o: {
    calls: { op: string; args: any }[];
    volumes?: object[];
    execLog?: string | string[];
    execError?: string;
    keeps?: boolean;
  },
) {
  const leases = new Map<string, any>();
  let n = 0,
    execs = 0;
  return net
    .createServer((c) => {
      let buf = "";
      c.setEncoding("utf8");
      c.on("data", (d: string) => {
        buf += d;
        for (let i: number; (i = buf.indexOf("\n")) >= 0; ) {
          const m = JSON.parse(buf.slice(0, i));
          buf = buf.slice(i + 1);
          o.calls.push({ op: m.op, args: m.args });
          let result: unknown = {};
          if (m.op === "acquire") {
            const id = `l-${++n}`,
              runtime = m.args.runtime === "julia" ? "julia@1.11.9" : "python@3.12";
            const logs = [o.execLog ?? "  Installed Example ─ v0.5.5\nMALACHITE-DONE\n"].flat(),
              log = m.args.mode === "exec" ? logs[Math.min(execs++, logs.length - 1)] : "Segmentation fault\n";
            leases.set(id, {
              id,
              runtime,
              mode: m.args.mode,
              owner: m.args.owner,
              backend: "podman",
              state: "running",
              ipc,
              project: m.args.project,
              log,
              readonly_paths: o.keeps === false ? [] : (m.args.readonly_paths ?? []),
            });
            result = leases.get(id);
          } else if (m.op === "ps") {
            result = [...leases.values()];
            for (const l of leases.values())
              if (l.mode === "exec")
                Object.assign(l, o.execError ? { state: "failed", error: o.execError } : { state: "exited" });
          } else if (m.op === "logs") result = { text: leases.get(m.args.lease)?.log ?? "" };
          else if (m.op === "runtimes.list")
            result = {
              runtimes: [
                { name: "julia", version: "1.11.9", modes: ["session", "exec"] },
                { name: "python", version: "3.12", modes: ["session"] },
              ],
            };
          else if (m.op === "volumes") result = o.volumes ?? [];
          else if (m.op === "release") leases.delete(m.args.lease);
          c.write(JSON.stringify({ id: m.id, ok: true, result }) + "\n");
        }
      });
    })
    .listen(sock);
}

/** A zip of `files` (deflated, as package_station.py writes a .pst), for the station tests. */
export function zip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [],
    dir: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text),
      data = zlib.deflateRawSync(raw),
      n = Buffer.from(name),
      crc = zlib.crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(at, 42);
    parts.push(local, n, data);
    dir.push(central, n);
    at += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(dir),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(dir.length / 2, 8);
  end.writeUInt16LE(dir.length / 2, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, cd, end]);
}
