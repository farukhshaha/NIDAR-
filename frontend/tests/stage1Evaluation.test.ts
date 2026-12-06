import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { evaluatePreFlightChecks, evaluateSafetyMonitor } from '../src/utils/flightEvaluation.ts';
import {
  formatLastContactText,
  getQuickConnectionAction,
  getVehicleSourceLabel,
  NAV_ITEMS,
} from '../src/utils/connectionHeader.ts';
import type { DataHealth, NormalizedTelemetry } from '../src/types/telemetry.ts';

function makeBaseTelemetry(): NormalizedTelemetry {
  return {
    drone_id: 'VEGAPilot-01',
    data_source: 'UNKNOWN',
    mock_gnss_active: false,
    last_heartbeat_at: null,
    source_sequence: null,
    received_sequence: 0,
    source_timestamp: null,
    received_at: 0,
    processed_at: 0,
    raw_message_type: 'NONE',
    position: { latitude: null, longitude: null, altitude_m: null, relative_altitude_m: null },
    attitude: { roll_deg: null, pitch_deg: null, yaw_deg: null },
    velocity: { ground_speed_mps: null, vertical_speed_mps: null },
    battery: { percentage: null, voltage_v: null, current_a: null },
    gps: {
      latitude: null,
      longitude: null,
      altitude_m: null,
      relative_altitude_m: null,
      heading_deg: null,
      gps_fix: false,
      fix_status: 'NO_FIX',
      fix_type: null,
      satellites: null,
      hdop: null,
      vdop: null,
      timestamp: null,
      valid: false,
      last_update_ms: null,
      is_stale: false,
    },
    navigation: { heading_deg: null, ground_speed_mps: null, distance_to_home_m: null, bearing_to_home_deg: null },
    home: { latitude: null, longitude: null, altitude_m: null, is_set: false, timestamp: null },
    mission_progress: { current_seq: null, total_seq: null, reached_seq: null, is_active: false, progress_pct: 0 },
    flight: { armed: null, mode: null },
    data_health: makeHealth(),
  };
}

function makeHealth(overrides: Partial<DataHealth> = {}): DataHealth {
  return {
    status: 'DISCONNECTED',
    latency_ms: null,
    transport_latency_ms: null,
    processing_latency_ms: null,
    packet_loss_percent: 0,
    received_packets: 0,
    missing_packets: 0,
    recovered_packets: 0,
    unrecovered_packets: 0,
    duplicate_packets: 0,
    out_of_order_packets: 0,
    invalid_packets: 0,
    jitter_ms: null,
    last_packet_age_ms: null,
    ...overrides,
  };
}

test('websocketService does not implicitly start or stop the simulator', () => {
  const wsSource = fs.readFileSync(
    path.resolve(import.meta.dirname, '../src/services/websocketService.ts'),
    'utf8'
  );
  assert.equal(wsSource.includes('startSimulator'), false);
  assert.equal(wsSource.includes('stopSimulator'), false);
});

test('browser online with no aircraft heartbeat shows UNKNOWN for autopilot and vehicle link', () => {
  const health = makeHealth({ status: 'DISCONNECTED', received_packets: 0 });
  const res = evaluatePreFlightChecks({
    telemetry: makeBaseTelemetry(),
    vehicleStatus: 'DISCONNECTED',
    isWsConnected: true,
    dataSource: 'UNKNOWN',
    mockGnssActive: false,
    health,
    waypoints: [],
    activeMissionId: 'MIS-1',
    uploadStatus: 'NOT_UPLOADED',
  });

  const autopilot = res.checks.find((c) => c.id === 'autopilot');
  const comm = res.checks.find((c) => c.id === 'comm');
  assert.equal(autopilot?.status, 'UNKNOWN');
  assert.equal(comm?.status, 'UNKNOWN');
  assert.match(res.organiserClearanceLabel, /ORGANISER CLEARANCE: UNKNOWN/i);
  assert.equal(res.isTechReady, false);
});

test('plausible roll/pitch, altitude, and laptop waypoints do not claim calibration or aircraft acceptance', () => {
  const telemetry = makeBaseTelemetry();
  telemetry.last_heartbeat_at = Date.now();
  telemetry.flight = { armed: false, mode: 'STABILIZE' };
  telemetry.attitude = { roll_deg: 1.2, pitch_deg: -0.5, yaw_deg: 90 };
  telemetry.position = { latitude: 19.87, longitude: 75.34, altitude_m: 120.5, relative_altitude_m: 0 };
  telemetry.gps = { ...telemetry.gps, fix_type: 3, satellites: 12, gps_fix: true, valid: true };
  telemetry.battery = { percentage: 90, voltage_v: 16.4, current_a: 1.2 };

  const health = makeHealth({ status: 'LIVE', received_packets: 50, transport_latency_ms: 15, last_packet_age_ms: 50 });

  const res = evaluatePreFlightChecks({
    telemetry,
    vehicleStatus: 'LIVE',
    isWsConnected: true,
    dataSource: 'HARDWARE',
    mockGnssActive: false,
    health,
    waypoints: [{ id: 1, lat: 19.87, lon: 75.34, alt_m: 25 }],
    activeMissionId: 'MIS-1',
    uploadStatus: 'NOT_UPLOADED',
  });

  const imu = res.checks.find((c) => c.id === 'imu');
  const baro = res.checks.find((c) => c.id === 'baro');
  const mission = res.checks.find((c) => c.id === 'mission');

  assert.equal(imu?.status, 'UNKNOWN');
  assert.match(imu?.message ?? '', /unverified/i);
  assert.equal(baro?.status, 'UNKNOWN');
  assert.match(baro?.message ?? '', /not verified/i);
  assert.equal(mission?.status, 'UNKNOWN');
  assert.match(mission?.message ?? '', /laptop only/i);
  assert.equal(res.isTechReady, false);

  // When MISSION_ACK is received, mission check passes
  const acked = evaluatePreFlightChecks({
    telemetry,
    vehicleStatus: 'LIVE',
    isWsConnected: true,
    dataSource: 'HARDWARE',
    mockGnssActive: false,
    health,
    waypoints: [{ id: 1, lat: 19.87, lon: 75.34, alt_m: 25 }],
    activeMissionId: 'MIS-1',
    uploadStatus: 'ACKNOWLEDGED',
  });
  assert.equal(acked.checks.find((c) => c.id === 'mission')?.status, 'PASS');
});

test('low battery without aircraft LAND mode reports GCS threshold alert, not aircraft landing', () => {
  const telemetry = makeBaseTelemetry();
  telemetry.battery = { percentage: 10, voltage_v: 13.8, current_a: 15 };
  telemetry.flight = { armed: true, mode: 'AUTO' };
  const health = makeHealth({ status: 'LIVE', received_packets: 100, last_packet_age_ms: 100 });

  const safety = evaluateSafetyMonitor({
    telemetry,
    vehicleStatus: 'LIVE',
    dataSource: 'SIMULATOR',
    health,
  });

  assert.equal(safety.safetyLevel, 'CRITICAL OBS');
  assert.match(safety.gcsObservation, /Battery critical/i);
  assert.equal(safety.aircraftReportedAction, 'Aircraft reports mode: AUTO');
  assert.doesNotMatch(safety.aircraftReportedAction, /landing/i);
});

test('link loss shows last update age, sets aircraft action Unknown, and preserves stale battery', () => {
  const telemetry = makeBaseTelemetry();
  telemetry.battery = { percentage: 12, voltage_v: 14.0, current_a: 12 };
  telemetry.flight = { armed: true, mode: 'AUTO' };
  const health = makeHealth({ status: 'DISCONNECTED', received_packets: 100, last_packet_age_ms: 8200 });

  const safety = evaluateSafetyMonitor({
    telemetry,
    vehicleStatus: 'DISCONNECTED',
    dataSource: 'HARDWARE',
    health,
  });

  assert.equal(safety.safetyLevel, 'LINK LOST');
  assert.equal(safety.dataAgeSec, '8.2');
  assert.equal(safety.aircraftReportedAction, 'Unknown (vehicle link lost)');
  assert.match(safety.gcsObservation, /8\.2s ago/i);
  assert.match(safety.gcsObservation, /STALE/i);
});

test('REMOTE_SIMULATOR is never treated as confirmed HARDWARE and websocketService handles SESSION_RESET', () => {
  const telemetry = makeBaseTelemetry();
  telemetry.last_heartbeat_at = Date.now();
  telemetry.data_source = 'REMOTE_SIMULATOR';
  telemetry.flight = { armed: false, mode: 'STABILIZE' };
  telemetry.gps = { ...telemetry.gps, fix_type: 3, satellites: 12, gps_fix: true, valid: true };
  telemetry.battery = { percentage: 90, voltage_v: 16.4, current_a: 0.5 };
  const health = makeHealth({ status: 'LIVE', received_packets: 25, transport_latency_ms: 20, last_packet_age_ms: 40 });

  const preflight = evaluatePreFlightChecks({
    telemetry,
    vehicleStatus: 'LIVE',
    isWsConnected: true,
    dataSource: 'REMOTE_SIMULATOR',
    mockGnssActive: false,
    health,
    waypoints: [{ id: 1, lat: 19.87, lon: 75.34, alt_m: 15 }],
    activeMissionId: 'MIS-REMOTE',
    uploadStatus: 'ACKNOWLEDGED',
  });
  const safety = preflight.checks.find((c) => c.id === 'safety');
  assert.equal(safety?.status, 'WARNING');
  assert.match(safety?.message ?? '', /REMOTE_SIMULATOR/i);
  assert.equal(preflight.isTechReady, false);

  const wsSource = fs.readFileSync(
    path.resolve(import.meta.dirname, '../src/services/websocketService.ts'),
    'utf8'
  );
  assert.equal(wsSource.includes("'REMOTE_SIMULATOR'"), true);
  assert.equal(wsSource.includes("msg.type === 'SESSION_RESET'"), true);
  assert.equal(wsSource.includes("'UPLOAD_FAILED': 'UPLOAD_FAILED'"), true);
});

test('Stage 1 header quick connection actions and Navbar accessibility/safety contracts', () => {
  // 1. Browser WS offline -> Reconnect
  assert.equal(
    getQuickConnectionAction({
      isWsConnected: false,
      vehicleStatus: 'DISCONNECTED',
      connectionStage: 'LISTENING',
      identityMismatch: false,
      receivedPackets: 0,
    }).label,
    'Reconnect'
  );

  // 2. Identity mismatch or OFFLINE transport -> Open Network Settings
  assert.equal(
    getQuickConnectionAction({
      isWsConnected: true,
      vehicleStatus: 'DISCONNECTED',
      connectionStage: 'OFFLINE',
      identityMismatch: false,
      receivedPackets: 0,
    }).label,
    'Open Network Settings'
  );
  assert.equal(
    getQuickConnectionAction({
      isWsConnected: true,
      vehicleStatus: 'DISCONNECTED',
      connectionStage: 'LISTENING',
      identityMismatch: true,
      mismatchReason: 'sysid mismatch',
      receivedPackets: 0,
    }).label,
    'Open Network Settings'
  );

  // 3. Listening passively with 0 packets -> Connect
  assert.equal(
    getQuickConnectionAction({
      isWsConnected: true,
      vehicleStatus: 'DISCONNECTED',
      connectionStage: 'LISTENING',
      identityMismatch: false,
      receivedPackets: 0,
    }).label,
    'Connect'
  );

  // 4. Stale / link lost -> Reconnect
  assert.equal(
    getQuickConnectionAction({
      isWsConnected: true,
      vehicleStatus: 'STALE',
      connectionStage: 'STALE',
      identityMismatch: false,
      receivedPackets: 12,
    }).label,
    'Reconnect'
  );

  // 5. Live -> Open Network Settings
  assert.equal(
    getQuickConnectionAction({
      isWsConnected: true,
      vehicleStatus: 'LIVE',
      connectionStage: 'RECEIVING_TELEMETRY',
      identityMismatch: false,
      receivedPackets: 40,
    }).label,
    'Open Network Settings'
  );

  assert.equal(formatLastContactText(null, null), 'No heartbeat received');
  assert.equal(getVehicleSourceLabel('REAL_ARIES'), 'Real ARIES Aircraft');
  assert.equal(NAV_ITEMS.length, 5);

  const navbarSource = fs.readFileSync(
    path.resolve(import.meta.dirname, '../src/components/Navbar.tsx'),
    'utf8'
  );
  // Source selection / quick connect in header must never start simulator or send flight commands
  assert.equal(navbarSource.includes('startSimulator'), false);
  assert.equal(navbarSource.includes('startMissionRehearsal'), false);
  assert.equal(navbarSource.includes('sendCommand'), false);
  // Header controls & accessibility requirements
  assert.equal(navbarSource.includes('onMouseEnter'), true);
  assert.equal(navbarSource.includes('onMouseLeave'), true);
  assert.equal(navbarSource.includes('aria-haspopup="menu"'), true);
  assert.equal(navbarSource.includes('aria-haspopup="dialog"'), true);
  assert.equal(navbarSource.includes('Transport Latency'), true);
  assert.equal(navbarSource.includes('Packet Age'), true);
  assert.equal(navbarSource.includes('Browser WS:'), true);
  assert.equal(navbarSource.includes('Real Aircraft'), true);
  assert.equal(navbarSource.includes('Simulation'), true);
});
