import { describe, expect, it, vi } from "vitest";
import { checkForUpdate } from "./versionCheck";

describe("versionCheck", () => {
  it("returns null when remote version matches current version", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ version: "abc123", builtAt: "2026-12-28T00:00:00Z" }),
    });
    const res = await checkForUpdate("abc123", mockFetch as unknown as typeof fetch);
    expect(res).toBeNull();
  });

  it("returns new version string when remote version differs", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ version: "def456", builtAt: "2026-12-28T01:00:00Z" }),
    });
    const res = await checkForUpdate("abc123", mockFetch as unknown as typeof fetch);
    expect(res).toBe("def456");
  });

  it("returns null cleanly on HTTP error or network rejection", async () => {
    const mock500 = vi.fn().mockResolvedValue({ ok: false, status: 500 });
    expect(await checkForUpdate("abc123", mock500 as unknown as typeof fetch)).toBeNull();

    const mockErr = vi.fn().mockRejectedValue(new Error("offline"));
    expect(await checkForUpdate("abc123", mockErr as unknown as typeof fetch)).toBeNull();
  });
});
