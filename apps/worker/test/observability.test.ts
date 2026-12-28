import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  OBSERVABILITY_SCRIPT_SETTINGS,
  WORKER_SCRIPT_NAME,
  syncWorkerObservability,
} from "../src/observabilityConfig";

describe("worker observability configuration", () => {
  it("configures source maps, logs, traces, issues, and query redaction in wrangler.toml", () => {
    const toml = readFileSync(resolve(__dirname, "../wrangler.toml"), "utf8");

    expect(toml).toMatch(/^upload_source_maps\s*=\s*true$/m);
    expect(toml).toMatch(/^\[observability\]\s*\n(?:[^\[]*\n)*?enabled\s*=\s*true/m);
    expect(toml).toMatch(/^\[observability\]\s*\n(?:[^\[]*\n)*?redact_query_string\s*=\s*true/m);
    expect(toml).toMatch(/^\[observability\.logs\]\s*\n(?:[^\[]*\n)*?enabled\s*=\s*true/m);
    expect(toml).toMatch(/^\[observability\.traces\]\s*\n(?:[^\[]*\n)*?enabled\s*=\s*true/m);
    expect(toml).toMatch(/^\[observability\.issues\]\s*\n(?:[^\[]*\n)*?enabled\s*=\s*true/m);
  });

  it("syncs and verifies observability settings through the Cloudflare Workers REST API", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      if (target === "https://api.cloudflare.com/client/v4/accounts") {
        return new Response(JSON.stringify({ success: true, result: [{ id: "acct_123" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (
        target ===
        `https://api.cloudflare.com/client/v4/accounts/acct_123/workers/scripts/${WORKER_SCRIPT_NAME}/script-settings`
      ) {
        if (init?.method === "PATCH") {
          expect(JSON.parse(String(init.body))).toEqual(OBSERVABILITY_SCRIPT_SETTINGS);
          return new Response(
            JSON.stringify({
              success: true,
              result: OBSERVABILITY_SCRIPT_SETTINGS,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            success: true,
            result: OBSERVABILITY_SCRIPT_SETTINGS,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected URL: ${target}`);
    });

    const result = await syncWorkerObservability({
      apiToken: "cf_test_token",
      fetchFn: fetchMock as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result).toEqual(OBSERVABILITY_SCRIPT_SETTINGS.observability);
  });
});
