// Writing a response: JSON, a refusal's body, and a file's bytes (its content type by extension, the byte range
// asked for).
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { say } from "../shared/messages.ts";

/** A refusal's body: the catalogue's words and its id. */
export const refusal = (s: { id: string; title: string }) => ({ error: s.title, id: s.id });

/** A replaced or expired window's stream can end before its close event runs.
 * A write then reports an asynchronous error on the response. */
export function broadcast(streams: Set<http.ServerResponse>, data: string) {
  for (const res of streams) {
    if (res.writableEnded || res.destroyed || res.socket?.destroyed) streams.delete(res);
    else res.write(data);
  }
}

export function send(res: http.ServerResponse, status: number, body: unknown) {
  // nobody is there to read it: the window went away before the answer (an upload cut off, a closed tab)
  if (res.destroyed || res.writableEnded || res.socket?.destroyed) return;
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

export const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".json": "application/json",
  ".pdf": "application/pdf",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".ogv": "video/ogg",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".flac": "audio/flac",
};

/** A file, whole or (a video seeking) the byte range asked for. One that is gone (moved, deleted, mid-checkout) is
 *  a 404, never a crash. */
export function stream(res: http.ServerResponse, abs: string, headers: http.OutgoingHttpHeaders, range?: string) {
  let size: number;
  try {
    const st = fs.statSync(abs);
    if (!st.isFile()) throw new Error("not a file");
    size = st.size;
  } catch {
    return send(res, 404, refusal(say("malachite.msg.file-not-found", { path: path.basename(abs) })));
  }
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  let start = 0,
    end = size - 1,
    status = 200;
  if (m && (m[1] || m[2])) {
    if (m[1] === "") {
      start = Math.max(0, size - Number(m[2]));
    } else {
      start = Number(m[1]);
      if (m[2]) end = Math.min(Number(m[2]), size - 1);
    }
    if (start > end || start >= size) {
      res.writeHead(416, { "content-range": `bytes */${size}` });
      return res.end();
    }
    status = 206;
  }
  const s = fs.createReadStream(abs, size ? { start, end } : {});
  s.once("open", () => {
    res.writeHead(status, {
      ...headers,
      "accept-ranges": "bytes",
      "content-length": size ? end - start + 1 : 0,
      ...(status === 206 ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
    });
    s.pipe(res);
  });
  s.once("error", () => {
    if (!res.headersSent) send(res, 404, refusal(say("malachite.msg.file-not-found", { path: path.basename(abs) })));
    else res.destroy();
  });
}
