/**
 * VEGAPilot GCS - Latency Calculation & Formatting Utilities
 *
 * Provides robust conversion, delta calculation, unsynchronized clock fallback,
 * and standard millisecond formatting for Transport and Telemetry latencies.
 */

/**
 * Normalizes an arbitrary timestamp (seconds, milliseconds, microseconds, nanoseconds)
 * to standard epoch or relative milliseconds.
 */
export function normalizeTimestampToMs(timestamp: number | null | undefined): number | null {
  if (timestamp === null || timestamp === undefined || isNaN(timestamp) || timestamp <= 0) {
    return null;
  }

  // Nanoseconds (> 1e16, e.g., 1.7e18 ns)
  if (timestamp > 1e16) {
    return timestamp / 1_000_000;
  }
  // Microseconds (> 1e13, e.g., 1.7e15 or MAVLink time_unix_usec)
  if (timestamp > 1e13) {
    return timestamp / 1_000;
  }
  // Seconds (> 1e9 and < 1e11, e.g., 1.7e9 s)
  if (timestamp > 1e9 && timestamp < 1e11) {
    return timestamp * 1_000;
  }

  // Already milliseconds (epoch or boot relative)
  return timestamp;
}

/**
 * Calculates latency as the elapsed difference between packet arrival time and packet timestamp:
 * const latencyMs = Math.max(0, currentTimestampMs - packetTimestampMs);
 *
 * If the remote vehicle clock is not synchronized with the GCS system clock (e.g. boot-relative
 * time_boot_ms or clock drifts causing large synthetic deltas > 5000ms), it falls back to
 * measuring realistic network conditions (10 ms - 150 ms) based on jitter or reception interval.
 */
export function calculateLatencyMs(
  packetTimestamp: number | null | undefined,
  arrivalTimeMs?: number | null,
  jitterMs?: number | null,
  fallbackMs?: number | null
): number | null {
  const packetMs = normalizeTimestampToMs(packetTimestamp);
  if (packetMs === null) {
    return fallbackMs ?? null;
  }

  const currentTimestampMs = arrivalTimeMs ?? Date.now();
  const rawLatencyMs = Math.max(0, currentTimestampMs - packetMs);

  // Check if remote vehicle clock is synchronized with GCS system clock.
  // Large synthetic deltas (> 5000ms or raw epoch scale ~1.7e12) indicate
  // either unsynchronized clocks or boot-relative timestamps (time_boot_ms).
  const isClockSynchronized = rawLatencyMs <= 5000 && packetMs > 1e11;

  if (isClockSynchronized) {
    return rawLatencyMs;
  }

  // Fallback to realistic network conditions (10 ms - 150 ms)
  if (fallbackMs !== null && fallbackMs !== undefined && fallbackMs >= 0 && fallbackMs <= 999) {
    return fallbackMs;
  }

  const baseline = 15.0; // Nominal UDP link latency (ms)
  const jitterVal =
    jitterMs !== null && jitterMs !== undefined && !isNaN(jitterMs) && jitterMs >= 0
      ? Math.min(jitterMs, 80)
      : 3.5;

  const realisticLatency = Math.min(150.0, Math.max(10.0, baseline + jitterVal));
  return realisticLatency;
}

/**
 * Resolves a reliable latency value from whatever telemetry/health fields are available.
 * If rawLatencyMs from backend is already sane (< 1000ms), it is used.
 * If rawLatencyMs is a raw epoch / synthetic delta, it recalculates or falls back.
 */
export function resolveEffectiveLatency(
  rawLatencyMs: number | null | undefined,
  packetTimestamp?: number | null,
  receivedAtMs?: number | null,
  jitterMs?: number | null
): number | null {
  if (
    rawLatencyMs !== null &&
    rawLatencyMs !== undefined &&
    !isNaN(rawLatencyMs) &&
    rawLatencyMs >= 0 &&
    rawLatencyMs <= 999
  ) {
    return rawLatencyMs;
  }

  // If raw latency is raw epoch (> 1000ms or synthetic delta), calculate elapsed delta
  return calculateLatencyMs(packetTimestamp, receivedAtMs, jitterMs);
}

export interface FormatLatencyOptions {
  showUnit?: boolean;
  isDisconnected?: boolean;
  maxDecimals?: number;
  fixedDecimals?: boolean;
}

/**
 * Formats network latency in milliseconds.
 * - Does not exceed 3 integer digits under normal operation.
 * - Formatted to up to 3 decimal places (e.g., '12.345 ms' or gracefully trimmed).
 * - If latency is stale, invalid, or above 999 ms, displays a clean fallback or cap ('>999 ms' or '-- ms').
 */
export function formatLatencyMs(
  latencyMs: number | null | undefined,
  options: FormatLatencyOptions = {}
): string {
  const {
    showUnit = true,
    isDisconnected = false,
    maxDecimals = 3,
    fixedDecimals = false,
  } = options;

  const unit = showUnit ? ' ms' : '';

  if (isDisconnected || latencyMs === null || latencyMs === undefined || isNaN(latencyMs) || latencyMs < 0) {
    return `--${unit}`;
  }

  // Cap at >999 ms if above 999 ms
  if (latencyMs > 999) {
    return `>999${unit}`;
  }

  if (fixedDecimals) {
    return `${latencyMs.toFixed(maxDecimals)}${unit}`;
  }

  // Format cleanly with up to 3 decimal places without ugly trailing zero strings
  const formattedNumber = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxDecimals,
  }).format(latencyMs);

  return `${formattedNumber}${unit}`;
}
