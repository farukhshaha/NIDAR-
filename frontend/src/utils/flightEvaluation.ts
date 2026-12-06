import type {
  CheckStatus,
  DataHealth,
  NormalizedTelemetry,
  PreFlightCheckItem,
  TelemetrySource,
  VehicleLinkStatus,
  Waypoint,
} from '../types/telemetry.ts';
import { formatLatencyMs, resolveEffectiveLatency } from './latency.ts';

export interface PreFlightEvaluationInput {
  telemetry: NormalizedTelemetry;
  vehicleStatus: VehicleLinkStatus;
  isWsConnected: boolean;
  dataSource: TelemetrySource;
  mockGnssActive: boolean;
  health: DataHealth;
  waypoints: Waypoint[];
  activeMissionId: string;
  uploadStatus: 'NOT_UPLOADED' | 'UPLOADING' | 'UPLOAD_SUCCESSFUL' | 'UPLOAD_FAILED' | 'ACKNOWLEDGED';
}

export interface PreFlightEvaluationResult {
  checks: PreFlightCheckItem[];
  hasFail: boolean;
  hasWarning: boolean;
  hasUnknown: boolean;
  isTechReady: boolean;
  overallState: string;
  organiserClearanceLabel: string;
}

/** Evaluates GCS pre-flight telemetry checks strictly from measured evidence without inferring hardware calibration or organiser clearance. */
export function evaluatePreFlightChecks(input: PreFlightEvaluationInput): PreFlightEvaluationResult {
  const {
    telemetry,
    vehicleStatus,
    isWsConnected,
    dataSource,
    mockGnssActive,
    health,
    waypoints,
    activeMissionId,
    uploadStatus,
  } = input;

  const isReplay = dataSource === 'REPLAY';
  const isVehicleLive = !isReplay && vehicleStatus === 'LIVE';
  const isVehicleStaleOrDegraded = !isReplay && (vehicleStatus === 'STALE' || vehicleStatus === 'DEGRADED');
  const isVehicleDisconnected = !isReplay && vehicleStatus === 'DISCONNECTED';
  const hasPackets = health.received_packets > 0;
  const ageStr = health.last_packet_age_ms !== null ? `${(health.last_packet_age_ms / 1000).toFixed(1)}s` : '--';

  // 1. Autopilot Heartbeat
  let autopilotStatus: CheckStatus = 'UNKNOWN';
  let autopilotMsg = 'No aircraft HEARTBEAT received';
  if (isReplay) {
    autopilotStatus = 'UNKNOWN';
    autopilotMsg = 'Replay stream active; live aircraft heartbeat not present';
  } else if (!telemetry.last_heartbeat_at) {
    autopilotStatus = 'UNKNOWN';
    autopilotMsg = hasPackets ? 'Telemetry packets arrived without aircraft HEARTBEAT' : 'No aircraft HEARTBEAT received yet';
  } else if (isVehicleLive) {
    autopilotStatus = 'PASS';
    autopilotMsg = `Heartbeat received • Reported mode: ${telemetry.flight.mode ?? 'Unknown'}`;
  } else if (isVehicleStaleOrDegraded) {
    autopilotStatus = 'WARNING';
    autopilotMsg = `Heartbeat ${vehicleStatus.toLowerCase()} (${ageStr} old) • Last mode: ${telemetry.flight.mode ?? 'Unknown'}`;
  } else {
    autopilotStatus = 'FAIL';
    autopilotMsg = `Heartbeat lost (${ageStr} ago) • Last mode: ${telemetry.flight.mode ?? 'Unknown'}`;
  }

  // 2. Vehicle Communication Link
  let commStatus: CheckStatus = 'UNKNOWN';
  let commMsg = 'Awaiting vehicle telemetry';
  if (isReplay) {
    commStatus = 'UNKNOWN';
    commMsg = 'Replay active; live vehicle link not verified';
  } else if (!isWsConnected) {
    commStatus = 'UNKNOWN';
    commMsg = 'Browser WebSocket offline — cannot observe vehicle link';
  } else if (!hasPackets && isVehicleDisconnected) {
    commStatus = 'UNKNOWN';
    commMsg = 'Browser WS online; no vehicle telemetry packets received';
  } else if (isVehicleLive) {
    commStatus = 'PASS';
    const effectiveLatency = resolveEffectiveLatency(
      health.transport_latency_ms,
      telemetry.source_timestamp,
      telemetry.received_at,
      health.jitter_ms
    );
    commMsg = `Vehicle link live • Latency: ${formatLatencyMs(effectiveLatency, { showUnit: true })}`;
  } else if (isVehicleStaleOrDegraded) {
    commStatus = 'WARNING';
    commMsg = `Vehicle link ${vehicleStatus.toLowerCase()} • Age: ${ageStr}`;
  } else {
    commStatus = 'FAIL';
    commMsg = `Vehicle link lost • Last packet ${ageStr} ago`;
  }

  // 3. Telemetry Integrity
  let telemStatus: CheckStatus = 'UNKNOWN';
  let telemMsg = 'Awaiting telemetry packets';
  if (hasPackets) {
    if (health.packet_loss_percent <= 1.0 && health.invalid_packets === 0) {
      telemStatus = isVehicleDisconnected ? 'WARNING' : 'PASS';
      telemMsg = `0 invalid frames • Loss: ${health.packet_loss_percent.toFixed(2)}% (≤5% link rule; 1% pass threshold needs firmware confirmation)`;
    } else if (health.packet_loss_percent <= 5.0 && health.invalid_packets === 0) {
      telemStatus = 'WARNING';
      telemMsg = `Elevated loss: ${health.packet_loss_percent.toFixed(2)}% (≤5% DEGRADED threshold)`;
    } else {
      telemStatus = 'FAIL';
      telemMsg = `High packet loss (${health.packet_loss_percent.toFixed(1)}%) or ${health.invalid_packets} invalid packets`;
    }
  }

  // 4. GNSS Status
  let gnssStatus: CheckStatus = 'UNKNOWN';
  let gnssMsg = 'No GNSS fix telemetry received';
  const fix = telemetry.gps.fix_type;
  const rawSats = telemetry.gps.satellites;
  const satsKnown = rawSats !== null && rawSats !== undefined;
  if (mockGnssActive) {
    gnssStatus = 'FAIL';
    gnssMsg = 'Mock GNSS active — synthetic coordinates, not flight hardware GNSS';
  } else if (fix !== null) {
    const satsText = satsKnown ? `${rawSats} sats` : 'sats unknown';
    if (isVehicleDisconnected || telemetry.gps.is_stale) {
      gnssStatus = 'WARNING';
      gnssMsg = `Last known GNSS fix (${satsText}) is STALE`;
    } else if (fix >= 3 && satsKnown && rawSats >= 6) {
      gnssStatus = 'PASS';
      gnssMsg = `3D Fix reported • ${rawSats} sats (min 6 sats threshold needs firmware confirmation)`;
    } else if (fix === 2 || fix >= 3) {
      gnssStatus = 'WARNING';
      gnssMsg = satsKnown
        ? `2D Fix or low satellite count (${rawSats} sats; needs firmware confirmation)`
        : 'Fix reported without satellite count telemetry';
    } else {
      gnssStatus = 'FAIL';
      gnssMsg = 'Vehicle reports NO GPS FIX';
    }
  }

  // 5. Battery Power
  let batStatus: CheckStatus = 'UNKNOWN';
  let batMsg = 'No battery telemetry received';
  const batPct = telemetry.battery.percentage;
  const batVolt = telemetry.battery.voltage_v;
  if (batPct !== null && batVolt !== null) {
    if (isVehicleDisconnected) {
      batStatus = 'WARNING';
      batMsg = `Last known: ${batPct.toFixed(0)}% • ${batVolt.toFixed(1)}V [STALE]`;
    } else if (batPct >= 35 && batVolt >= 14.8) {
      batStatus = 'PASS';
      batMsg = `Reported ${batPct.toFixed(0)}% • ${batVolt.toFixed(1)}V (35%/14.8V 4S threshold needs firmware confirmation)`;
    } else if (batPct >= 25 && batVolt >= 14.0) {
      batStatus = 'WARNING';
      batMsg = `Marginal ${batPct.toFixed(0)}% • ${batVolt.toFixed(1)}V (threshold needs firmware confirmation)`;
    } else {
      batStatus = 'FAIL';
      batMsg = `Critical ${batPct.toFixed(0)}% • ${batVolt.toFixed(1)}V (≤15% crit / 25% low threshold needs firmware confirmation)`;
    }
  }

  // 6. Attitude Stream vs IMU Verification
  let imuStatus: CheckStatus = 'UNKNOWN';
  let imuMsg = 'No attitude telemetry; IMU health/calibration unverified';
  const roll = telemetry.attitude.roll_deg;
  const pitch = telemetry.attitude.pitch_deg;
  if (roll !== null && pitch !== null) {
    const maxTilt = Math.max(Math.abs(roll), Math.abs(pitch));
    if (maxTilt > 30) {
      imuStatus = 'WARNING';
      imuMsg = `Attitude stream tilt ${maxTilt.toFixed(1)}° > ±30° (tilt limit needs firmware confirmation; IMU calibration unverified)`;
    } else {
      imuStatus = 'UNKNOWN';
      imuMsg = `Attitude stream received (tilt ${maxTilt.toFixed(1)}°); IMU calibration & sensor health bitmask unverified`;
    }
  }

  // 7. Altitude Field vs Barometer Calibration
  let baroStatus: CheckStatus = 'UNKNOWN';
  let baroMsg = 'No altitude telemetry; barometer calibration unverified';
  if (telemetry.position.altitude_m !== null) {
    baroStatus = 'UNKNOWN';
    baroMsg = `Altitude telemetry received (${telemetry.position.altitude_m.toFixed(1)}m MSL); barometer calibration not verified`;
  }

  // 8. Mission Plan on Laptop vs Aircraft Acceptance
  let missionCheckStatus: CheckStatus = 'UNKNOWN';
  let missionMsg = 'No waypoints on GCS; aircraft mission state unknown';
  if (waypoints.length > 0) {
    if (uploadStatus === 'ACKNOWLEDGED') {
      missionCheckStatus = 'PASS';
      missionMsg = `${waypoints.length} waypoints uploaded & accepted by aircraft (MISSION_ACK) in ${activeMissionId}`;
    } else if (uploadStatus === 'UPLOAD_FAILED') {
      missionCheckStatus = 'FAIL';
      missionMsg = `${waypoints.length} waypoints on laptop; aircraft upload failed/rejected`;
    } else if (uploadStatus === 'UPLOADING') {
      missionCheckStatus = 'UNKNOWN';
      missionMsg = `Uploading ${waypoints.length} waypoints to aircraft; awaiting MISSION_ACK`;
    } else {
      missionCheckStatus = 'UNKNOWN';
      missionMsg = `${waypoints.length} waypoints saved on laptop only; not accepted by aircraft`;
    }
  }

  // 9. Source & Safety Thresholds
  let safetyStatus: CheckStatus = 'UNKNOWN';
  let safetyMsg = 'Awaiting vehicle telemetry';
  if (dataSource !== 'HARDWARE') {
    safetyStatus = 'WARNING';
    safetyMsg = `Source is ${dataSource} (not confirmed flight hardware)`;
  } else if (batStatus === 'FAIL') {
    safetyStatus = 'FAIL';
    safetyMsg = 'GCS critical battery threshold breached';
  } else if (commStatus === 'FAIL') {
    safetyStatus = 'FAIL';
    safetyMsg = 'Vehicle communication link lost';
  } else if (gnssStatus === 'FAIL') {
    safetyStatus = 'FAIL';
    safetyMsg = 'Vehicle reports no GNSS fix';
  } else if (commStatus === 'UNKNOWN') {
    safetyStatus = 'UNKNOWN';
    safetyMsg = 'Awaiting hardware telemetry link';
  } else {
    safetyStatus = 'PASS';
    safetyMsg = 'Hardware source active; no GCS safety threshold breaches';
  }

  const checks: PreFlightCheckItem[] = [
    { id: 'autopilot', name: 'Autopilot Heartbeat', category: 'AVIONICS', status: autopilotStatus, message: autopilotMsg },
    { id: 'comm', name: 'Vehicle Link', category: 'DATALINK', status: commStatus, message: commMsg },
    { id: 'telemetry', name: 'Telemetry Integrity', category: 'DATALINK', status: telemStatus, message: telemMsg },
    { id: 'gnss', name: 'GNSS / Satellites', category: 'NAVIGATION', status: gnssStatus, message: gnssMsg },
    { id: 'battery', name: 'Power / Battery', category: 'POWER', status: batStatus, message: batMsg },
    { id: 'imu', name: 'Attitude / IMU Evidence', category: 'SENSORS', status: imuStatus, message: imuMsg },
    { id: 'baro', name: 'Altitude / Baro Evidence', category: 'SENSORS', status: baroStatus, message: baroMsg },
    { id: 'mission', name: 'Mission Acceptance', category: 'NAVIGATION', status: missionCheckStatus, message: missionMsg },
    { id: 'safety', name: 'Source & Safety Gate', category: 'SAFETY', status: safetyStatus, message: safetyMsg },
  ];

  const hasFail = checks.some((c) => c.status === 'FAIL');
  const hasWarning = checks.some((c) => c.status === 'WARNING');
  const hasUnknown = checks.some((c) => c.status === 'UNKNOWN');

  const isTechReady = !hasFail && !hasWarning && !hasUnknown;
  const overallState = hasFail
    ? 'CHECKS FAILED'
    : isTechReady
    ? 'TECH CHECKS PASS (NO ORGANISER CLEARANCE)'
    : 'INCOMPLETE EVIDENCE / NOT READY';

  return {
    checks,
    hasFail,
    hasWarning,
    hasUnknown,
    isTechReady,
    overallState,
    organiserClearanceLabel: 'ORGANISER CLEARANCE: UNKNOWN (MANUAL GATE)',
  };
}

export interface SafetyEvaluationInput {
  telemetry: NormalizedTelemetry;
  vehicleStatus: VehicleLinkStatus;
  dataSource: TelemetrySource;
  health: DataHealth;
}

export interface SafetyEvaluationResult {
  safetyLevel: 'NORMAL' | 'WARNING' | 'LINK LOST' | 'CRITICAL OBS';
  gcsObservation: string;
  aircraftReportedAction: string;
  systemState: string;
  isCommLoss: boolean;
  isCommDegraded: boolean;
  hasTelemetry: boolean;
  dataAgeSec: string;
  isLowBatCrit: boolean;
  isLowBatWarn: boolean;
  isGnssLoss: boolean;
  isRtlActive: boolean;
  isLandActive: boolean;
}

/** Separates GCS threshold observations from aircraft-reported actions and handles link-loss uncertainty. */
export function evaluateSafetyMonitor(input: SafetyEvaluationInput): SafetyEvaluationResult {
  const { telemetry, vehicleStatus, dataSource, health } = input;

  const batPct = telemetry.battery.percentage;
  const isArmed = telemetry.flight.armed === true;
  const rawMode = telemetry.flight.mode;
  const mode = rawMode && rawMode.toUpperCase() !== 'UNKNOWN' ? rawMode : null;
  const roll = telemetry.attitude.roll_deg ?? 0;
  const pitch = telemetry.attitude.pitch_deg ?? 0;
  const maxTilt = Math.max(Math.abs(roll), Math.abs(pitch));
  const fix = telemetry.gps.fix_type;
  const sats = telemetry.gps.satellites ?? 0;

  const isReplay = dataSource === 'REPLAY';
  const hasTelemetry = health.received_packets > 0 || isReplay;
  const isCommLoss = !isReplay && vehicleStatus === 'DISCONNECTED';
  const isAutopilotFailsafe = !isCommLoss && telemetry.flight.failsafe_active === true;
  const isCommDegraded = !isReplay && (vehicleStatus === 'STALE' || vehicleStatus === 'DEGRADED' || health.packet_loss_percent > 10);
  const dataAgeSec = health.last_packet_age_ms !== null ? (health.last_packet_age_ms / 1000).toFixed(1) : '--';

  const isLowBatCrit = batPct !== null && batPct <= 15;
  const isLowBatWarn = batPct !== null && batPct > 15 && batPct <= 25;
  const isGnssLoss = !isCommLoss && isArmed && (fix === null || fix < 3 || sats < 5);
  const isUnstableTilt = !isCommLoss && isArmed && maxTilt > 45;
  const isRtlActive = !isCommLoss && mode === 'RTL';
  const isLandActive = !isCommLoss && mode === 'LAND';

  let aircraftReportedAction = 'Unknown';
  if (isCommLoss) {
    aircraftReportedAction = 'Unknown (vehicle link lost)';
  } else if (isLandActive) {
    aircraftReportedAction = 'Aircraft reports landing (LAND mode)';
  } else if (isRtlActive) {
    aircraftReportedAction = 'Aircraft reports RTL mode';
  } else if (mode) {
    aircraftReportedAction = `Aircraft reports mode: ${mode}`;
  }

  let safetyLevel: SafetyEvaluationResult['safetyLevel'] = 'NORMAL';
  let gcsObservation = 'No GCS threshold alerts';
  const systemState = isCommLoss
    ? hasTelemetry
      ? `STALE • LAST MODE: ${mode ?? 'Unknown'}`
      : 'NO VEHICLE TELEMETRY'
    : isArmed
    ? 'ARMED'
    : telemetry.flight.armed === false
    ? 'DISARMED'
    : 'UNKNOWN';

  if (isCommLoss) {
    safetyLevel = 'LINK LOST';
    gcsObservation = hasTelemetry
      ? `Vehicle link lost • Last update ${dataAgeSec}s ago${isLowBatCrit ? ' • Last known battery ≤15% [STALE]' : ''}`
      : 'Awaiting first vehicle telemetry packet';
  } else if (isAutopilotFailsafe) {
    safetyLevel = 'CRITICAL OBS';
    gcsObservation = telemetry.flight.failsafe_reason
      ? `Autopilot failsafe reported (${telemetry.flight.failsafe_reason})`
      : 'Autopilot failsafe reported in MAVLink telemetry';
  } else if (isLowBatCrit || isUnstableTilt) {
    safetyLevel = 'CRITICAL OBS';
    gcsObservation = isLowBatCrit
      ? `Battery critical (≤15%: ${batPct?.toFixed(0)}%)`
      : `GCS observed attitude tilt ${maxTilt.toFixed(0)}° (>45°)`;
  } else if (isRtlActive || isLandActive) {
    safetyLevel = 'WARNING';
    gcsObservation = isRtlActive ? 'Aircraft mode RTL observed' : 'Aircraft mode LAND observed';
  } else if (isLowBatWarn || isCommDegraded || isGnssLoss) {
    safetyLevel = 'WARNING';
    gcsObservation = isLowBatWarn
      ? `Battery low warning (≤25%: ${batPct?.toFixed(0)}%)`
      : isCommDegraded
      ? `Telemetry link ${vehicleStatus.toLowerCase()} (Age: ${dataAgeSec}s)`
      : 'Degraded GNSS fix while armed';
  }

  return {
    safetyLevel,
    gcsObservation,
    aircraftReportedAction,
    systemState,
    isCommLoss,
    isCommDegraded,
    hasTelemetry,
    dataAgeSec,
    isLowBatCrit,
    isLowBatWarn,
    isGnssLoss,
    isRtlActive,
    isLandActive,
  };
}
