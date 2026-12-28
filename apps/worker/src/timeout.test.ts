import { describe, expect, it } from "vitest";
import {
  EMPTY_WAITING_ROOM_GRACE_MS,
  QUEUE_TIMEOUT_MS,
  WAITING_JOIN_MIN_REMAINING_MS,
  WAITING_ROOM_TIMEOUT_MS,
  computeWaitingDeadlineExtension,
  isExpired,
  isTicketExpired,
} from "./timeouts";

describe("queue and waiting room timeouts", () => {
  it("expires queue tickets at QUEUE_TIMEOUT_MS boundary", () => {
    const start = 1_000_000;
    expect(isTicketExpired(start, start + QUEUE_TIMEOUT_MS - 1)).toBe(false);
    expect(isTicketExpired(start, start + QUEUE_TIMEOUT_MS)).toBe(true);
    expect(isTicketExpired(start, start + QUEUE_TIMEOUT_MS + 5_000)).toBe(true);
  });

  it("checks nullable deadlines safely", () => {
    expect(isExpired(null, 500)).toBe(false);
    expect(isExpired(undefined, 500)).toBe(false);
    expect(isExpired(501, 500)).toBe(false);
    expect(isExpired(500, 500)).toBe(true);
  });

  it("extends short waiting deadlines when second player joins", () => {
    const now = 100_000;
    // Short remaining time (30s) is extended to 2 minutes
    expect(computeWaitingDeadlineExtension(now + 30_000, now)).toBe(
      now + WAITING_JOIN_MIN_REMAINING_MS,
    );
    // Long remaining time (4m) is preserved
    expect(computeWaitingDeadlineExtension(now + 240_000, now)).toBe(now + 240_000);
    // Null deadline falls back to min remaining window
    expect(computeWaitingDeadlineExtension(null, now)).toBe(now + WAITING_JOIN_MIN_REMAINING_MS);
    expect(WAITING_ROOM_TIMEOUT_MS).toBeGreaterThan(WAITING_JOIN_MIN_REMAINING_MS);
    expect(EMPTY_WAITING_ROOM_GRACE_MS).toBe(60_000);
  });
});
