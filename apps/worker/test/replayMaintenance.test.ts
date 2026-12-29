import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  D1_DATABASE_ID,
  REPLAY_BUCKET_NAME,
  clearAllHistoricalReplays,
  encodeR2ObjectKey,
} from "../src/replayMaintenance";

describe("post-maintenance historical replay cleanup", () => {
  it("matches wrangler.toml R2/D1 targets and runs clear-replays during worker deploy", () => {
    const toml = readFileSync(resolve(__dirname, "../wrangler.toml"), "utf8");
    const pkg = JSON.parse(readFileSync(resolve(__dirname, "../package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };

    expect(toml).toContain(`bucket_name = "${REPLAY_BUCKET_NAME}"`);
    expect(toml).toContain(`database_id = "${D1_DATABASE_ID}"`);
    expect(pkg.scripts["replays:clear"]).toContain("clear-replays.mjs");
    expect(pkg.scripts.deploy).toContain("clear-replays.mjs");
  });

  it("preserves path slashes while encoding special characters in R2 object keys", () => {
    expect(encodeR2ObjectKey("replays/m_123.json.gz")).toBe("replays/m_123.json.gz");
    expect(encodeR2ObjectKey("replays/my match#1.json.gz")).toBe("replays/my%20match%231.json.gz");
  });

  it("clears paginated R2 replay objects and D1 replay_blobs/matches tables", async () => {
    const deletedKeys: string[] = [];
    const executedSql: string[] = [];
    let listCalls = 0;

    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      if (target === "https://api.cloudflare.com/client/v4/accounts") {
        return new Response(JSON.stringify({ success: true, result: [{ id: "acct_1" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (
        target.startsWith(
          `https://api.cloudflare.com/client/v4/accounts/acct_1/r2/buckets/${REPLAY_BUCKET_NAME}/objects?`,
        ) &&
        init?.method === "GET"
      ) {
        listCalls += 1;
        if (listCalls === 1) {
          return new Response(
            JSON.stringify({
              success: true,
              result: [{ key: "replays/m_1.json.gz" }, { key: "replays/m_2.json.gz" }],
              result_info: { is_truncated: true, cursor: "cur_2" },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (listCalls === 2) {
          expect(target).toContain("cursor=cur_2");
          return new Response(
            JSON.stringify({
              success: true,
              result: [{ key: "replays/m_3.json.gz" }],
              result_info: { is_truncated: false },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ success: true, result: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      const objPrefix = `https://api.cloudflare.com/client/v4/accounts/acct_1/r2/buckets/${REPLAY_BUCKET_NAME}/objects/`;
      if (target.startsWith(objPrefix) && init?.method === "DELETE") {
        deletedKeys.push(target.slice(objPrefix.length));
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (
        target ===
          `https://api.cloudflare.com/client/v4/accounts/acct_1/d1/database/${D1_DATABASE_ID}/query` &&
        init?.method === "POST"
      ) {
        const body = JSON.parse(String(init.body)) as { sql: string };
        executedSql.push(body.sql);
        if (body.sql.startsWith("DELETE FROM replay_blobs")) {
          return new Response(
            JSON.stringify({ success: true, result: [{ success: true, meta: { changes: 2 } }] }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (body.sql.startsWith("DELETE FROM matches")) {
          return new Response(
            JSON.stringify({ success: true, result: [{ success: true, meta: { changes: 3 } }] }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            success: true,
            result: [{ success: true, results: [{ count: 0 }] }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${target}`);
    });

    const summary = await clearAllHistoricalReplays({
      apiToken: "cf_test_token",
      fetchFn: fetchMock as typeof fetch,
    });

    expect(deletedKeys).toEqual([
      "replays/m_1.json.gz",
      "replays/m_2.json.gz",
      "replays/m_3.json.gz",
    ]);
    expect(executedSql).toEqual([
      "DELETE FROM replay_blobs;",
      "DELETE FROM matches;",
      "SELECT COUNT(*) AS count FROM replay_blobs;",
      "SELECT COUNT(*) AS count FROM matches;",
    ]);
    expect(summary).toEqual({
      accountId: "acct_1",
      bucketName: REPLAY_BUCKET_NAME,
      databaseId: D1_DATABASE_ID,
      r2Deleted: 3,
      replayBlobsDeleted: 2,
      matchesDeleted: 3,
      remainingR2Objects: 0,
      remainingReplayBlobs: 0,
      remainingMatches: 0,
    });
  });
});
