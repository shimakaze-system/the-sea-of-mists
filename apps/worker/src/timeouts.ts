export const QUEUE_TIMEOUT_MS = 180_000;
export const WAITING_ROOM_TIMEOUT_MS = 900_000;
export const WAITING_JOIN_MIN_REMAINING_MS = 120_000;
export const EMPTY_WAITING_ROOM_GRACE_MS = 900_000;
export const PULSE_PLAYBACK_BUFFER_MS = 600;

export function isExpired(deadlineMs: number | null | undefined, nowMs: number): boolean {
  return typeof deadlineMs === "number" && nowMs >= deadlineMs;
}

export function isTicketExpired(
  enqueuedAtMs: number,
  nowMs: number,
  timeoutMs = QUEUE_TIMEOUT_MS,
): boolean {
  return nowMs >= enqueuedAtMs + timeoutMs;
}

export function computeWaitingDeadlineExtension(
  currentDeadlineMs: number | null | undefined,
  nowMs: number,
  minRemainingMs = WAITING_JOIN_MIN_REMAINING_MS,
): number {
  const minDeadline = nowMs + minRemainingMs;
  if (typeof currentDeadlineMs !== "number" || currentDeadlineMs < minDeadline) {
    return minDeadline;
  }
  return currentDeadlineMs;
}

export function computePhaseDeadlineWithPlayback(
  timeoutMs: number | null,
  resolvedPulses: number,
  nowMs: number,
): number | null {
  if (timeoutMs === null) return null;
  return nowMs + timeoutMs + Math.max(0, resolvedPulses) * PULSE_PLAYBACK_BUFFER_MS;
}
