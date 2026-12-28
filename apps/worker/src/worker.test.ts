import { describe, expect, it } from "vitest";
import { base64ToBytes, bytesToBase64, calculateEloDelta, randomCode, sha256Hex } from "./util";

describe("worker utilities", () => {
  it("calculates symmetric K=32 Elo deltas", () => {
    const [aWin, bLose] = calculateEloDelta(1200, 1200, 1, 32);
    expect(aWin).toBe(16);
    expect(bLose).toBe(-16);

    const [aDraw, bDraw] = calculateEloDelta(1200, 1200, 0.5, 32);
    expect(aDraw).toBe(0);
    expect(bDraw).toBe(0);

    const [underdogWin, favLose] = calculateEloDelta(1000, 1400, 1, 32);
    expect(underdogWin).toBeGreaterThan(25);
    expect(underdogWin + favLose).toBe(0);
  });

  it("round-trips base64 byte arrays", () => {
    const src = new Uint8Array([0, 1, 42, 127, 128, 255]);
    const b64 = bytesToBase64(src);
    const dst = base64ToBytes(b64);
    expect(Array.from(dst)).toEqual(Array.from(src));
  });

  it("hashes consistently with SHA-256", async () => {
    const h1 = await sha256Hex("sea-of-mists");
    const h2 = await sha256Hex("sea-of-mists");
    expect(h1).toBe(h2);
    expect(h1.length).toBe(64);
  });

  it("generates unambiguous uppercase invite/share codes", () => {
    const code = randomCode(8);
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
  });
});
