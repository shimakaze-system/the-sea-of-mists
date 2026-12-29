import type { ReplayArchive } from "@som/protocol";
import type { Env } from "../env";

async function gzipEncode(text: string): Promise<Uint8Array> {
  const cs = new CompressionStream("gzip");
  const writer = cs.writable.getWriter();
  await writer.write(new TextEncoder().encode(text));
  await writer.close();
  const buf = await new Response(cs.readable).arrayBuffer();
  return new Uint8Array(buf);
}

const MAX_REPLAY_DECOMPRESSED_BYTES = 10 * 1024 * 1024;

async function gzipDecode(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const ds = new DecompressionStream("gzip");
  const writer = ds.writable.getWriter();
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const writePromise = writer.write(view).then(() => writer.close());

  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_REPLAY_DECOMPRESSED_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error("replay_too_large");
      }
      chunks.push(value);
    }
  } finally {
    await writePromise.catch(() => {});
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

export async function saveReplay(
  env: Env,
  matchId: string,
  archive: ReplayArchive,
): Promise<{ storage: "r2" | "d1"; key: string }> {
  const payload = await gzipEncode(JSON.stringify(archive));
  const key = `replays/${matchId}.json.gz`;

  if (env.REPLAY_STORE === "r2" && env.REPLAY_BUCKET) {
    try {
      await env.REPLAY_BUCKET.put(key, payload, {
        httpMetadata: {
          contentType: "application/json",
          contentEncoding: "gzip",
        },
      });
      return { storage: "r2", key };
    } catch (err) {
      console.error(err);
      // Seamless fallback to D1 if R2 write fails on free-tier/misconfigured bucket.
    }
  }

  await env.DB.prepare(
    "INSERT OR REPLACE INTO replay_blobs (match_id, payload_gzip, size_bytes, created_at) VALUES (?, ?, ?, ?)",
  )
    .bind(matchId, payload, payload.byteLength, Date.now())
    .run();
  return { storage: "d1", key: matchId };
}

export async function loadReplay(
  env: Env,
  storage: string,
  key: string,
  matchId: string,
): Promise<ReplayArchive | null> {
  if (storage === "r2" && env.REPLAY_BUCKET) {
    const obj = await env.REPLAY_BUCKET.get(key);
    if (obj) {
      const buf = await obj.arrayBuffer();
      const text = await gzipDecode(buf);
      return JSON.parse(text) as ReplayArchive;
    }
  }

  const row = await env.DB.prepare(
    "SELECT payload_gzip FROM replay_blobs WHERE match_id = ?",
  )
    .bind(matchId)
    .first<{ payload_gzip: ArrayBuffer | number[] }>();
  if (!row) {
    return null;
  }
  const bytes =
    row.payload_gzip instanceof ArrayBuffer
      ? new Uint8Array(row.payload_gzip)
      : new Uint8Array(row.payload_gzip);
  const text = await gzipDecode(bytes);
  return JSON.parse(text) as ReplayArchive;
}
