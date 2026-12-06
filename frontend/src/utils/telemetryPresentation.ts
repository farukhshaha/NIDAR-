import type { DataHealth, NormalizedTelemetry, TelemetrySource, VehicleLinkStatus } from '../types/telemetry.ts';

export type TelemetryFreshnessState = 'WAITING' | 'LIVE' | 'DEGRADED' | 'STALE' | 'DISCONNECTED' | 'REPLAY';

/**
 * Classifies UI telemetry freshness strictly from vehicle link status, source mode,
 * and received packet count so stale or empty streams never render as live.
 */
export function deriveTelemetryFreshness(params: {
  vehicleStatus: VehicleLinkStatus;
  dataSource: TelemetrySource;
  receivedPackets: number;
  gpsStale?: boolean;
}): TelemetryFreshnessState {
  const { vehicleStatus, dataSource, receivedPackets, gpsStale = false } = params;

  if (dataSource === 'REPLAY') return 'REPLAY';
  if (receivedPackets === 0 && vehicleStatus === 'DISCONNECTED') return 'WAITING';
  if (vehicleStatus === 'DISCONNECTED') return 'DISCONNECTED';
  if (vehicleStatus === 'STALE' || gpsStale) return 'STALE';
  if (vehicleStatus === 'DEGRADED') return 'DEGRADED';
  return 'LIVE';
}

/**
 * Formats an observed numeric telemetry value so a real measured 0 renders as "0"
 * (with optional decimal precision and unit) while missing/null/NaN values render as "Unknown".
 */
export function formatObservedNumber(
  value: number | null | undefined,
  decimals = 1,
  unit = '',
  missingLabel = 'Unknown'
): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return missingLabel;
  }
  const formatted = value.toFixed(decimals);
  return unit ? `${formatted}${unit}` : formatted;
}

/**
 * Formats integer satellite counts cleanly: measured 0 renders "0" (not missing),
 * whereas null/undefined or unconfirmed packet streams render "Unknown".
 */
export function formatSatelliteCount(
  satellites: number | null | undefined,
  hasPackets: boolean
): string {
  if (!hasPackets || satellites === null || satellites === undefined || Number.isNaN(satellites)) {
    return 'Unknown';
  }
  return String(satellites);
}

/**
 * Summarizes telemetry freshness, age, and safety display rules across components.
 */
export function summarizeTelemetryPresentation(params: {
  telemetry: NormalizedTelemetry;
  vehicleStatus: VehicleLinkStatus;
  dataSource: TelemetrySource;
  health: DataHealth;
}) {
  const { telemetry, vehicleStatus, dataSource, health } = params;
  const hasPackets = dataSource === 'REPLAY' || health.received_packets > 0;
  const freshness = deriveTelemetryFreshness({
    vehicleStatus,
    dataSource,
    receivedPackets: health.received_packets,
    gpsStale: telemetry.gps.is_stale,
  });

  const isLive = freshness === 'LIVE';
  const isStaleOrLost = freshness === 'STALE' || freshness === 'DISCONNECTED' || freshness === 'DEGRADED';

  return {
    freshness,
    hasPackets,
    isLive,
    isStaleOrLost,
    satellitesText: formatSatelliteCount(telemetry.gps.satellites, hasPackets),
    hdopText: formatObservedNumber(telemetry.gps.hdop, 1),
    vdopText: formatObservedNumber(telemetry.gps.vdop, 1),
    headingText: formatObservedNumber(
      telemetry.navigation?.heading_deg ?? telemetry.gps.heading_deg ?? telemetry.attitude.yaw_deg,
      0,
      '°'
    ),
    altitudeText: formatObservedNumber(telemetry.position.altitude_m, 1, ' m'),
  };
}
