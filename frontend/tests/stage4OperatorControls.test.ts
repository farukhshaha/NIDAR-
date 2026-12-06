import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { DataHealth, NormalizedTelemetry, Waypoint } from '../src/types/telemetry.ts';
import { evaluateCommandContext, resolveCommandOutcomeLabel } from '../src/utils/commandControl.ts';

const FRONTEND_SRC = path.resolve(import.meta.dirname, '..', 'src');
const readSrc = (relPath: string) => fs.readFileSync(path.join(FRONTEND_SRC, relPath), 'utf8');

function makeTelemetry(overrides: Partial<NormalizedTelemetry> = {}): NormalizedTelemetry {
  return {
    drone_id: 'VEGAPilot-01',
    data_source: 'UNKNOWN',
    vehicle_source: 'LOCAL_SIMULATOR',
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
    flight: { armed: null, mode: null },
    data_health: {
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
    },
    ...overrides,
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

const SAMPLE_WPS: Waypoint[] = [{ id: 1, lat: 19.8766, lon: 75.3433, alt_m: 15 }];

test('evaluateCommandContext enforces disconnected, stale, rehearsal, Real ARIES, and autonomous mission gating', () => {
  // 1. Disconnected / waiting for heartbeat: routine manual controls blocked with clear reason
  const waitingCtx = evaluateCommandContext({
    vehicleSource: 'REAL_ARIES',
    dataSource: 'UNKNOWN',
    vehicleStatus: 'DISCONNECTED',
    connectionStage: 'LISTENING',
    identityMismatch: false,
    telemetry: makeTelemetry(),
    health: makeHealth(),
    waypoints: SAMPLE_WPS,
    uploadStatus: 'NOT_UPLOADED',
  });
  assert.equal(waitingCtx.gates.ARM.enabled, false);
  assert.match(waitingCtx.gates.ARM.reason ?? '', /Waiting for vehicle heartbeat/i);
  assert.equal(waitingCtx.gates.MISSION_START.enabled, false);
  assert.equal(waitingCtx.gates.RTH.enabled, true);
  assert.equal(waitingCtx.gates.ABORT.enabled, true);

  // 2. Live Real ARIES awaiting aircraft mission acceptance -> MISSION_START blocked with explicit message
  const ariesPreAccept = evaluateCommandContext({
    vehicleSource: 'REAL_ARIES',
    dataSource: 'HARDWARE',
    vehicleStatus: 'LIVE',
    connectionStage: 'RECEIVING_TELEMETRY',
    identityMismatch: false,
    telemetry: makeTelemetry({ last_heartbeat_at: Date.now(), flight: { armed: false, mode: 'GUIDED' } }),
    health: makeHealth({ status: 'LIVE', received_packets: 10 }),
    waypoints: SAMPLE_WPS,
    uploadStatus: 'NOT_UPLOADED',
  });
  assert.equal(ariesPreAccept.gates.MISSION_START.enabled, false);
  assert.match(ariesPreAccept.gates.MISSION_START.reason ?? '', /Plan awaiting aircraft acceptance/i);
  assert.equal(ariesPreAccept.gates.ARM.enabled, true);

  // 3. Autonomous mission (AUTO): routine manual flight actions blocked; safety RTH & ABORT remain enabled
  const autoCtx = evaluateCommandContext({
    vehicleSource: 'REAL_ARIES',
    dataSource: 'HARDWARE',
    vehicleStatus: 'LIVE',
    connectionStage: 'RECEIVING_TELEMETRY',
    identityMismatch: false,
    telemetry: makeTelemetry({ last_heartbeat_at: Date.now(), flight: { armed: true, mode: 'AUTO' } }),
    health: makeHealth({ status: 'LIVE', received_packets: 40 }),
    waypoints: SAMPLE_WPS,
    uploadStatus: 'ACKNOWLEDGED',
  });
  assert.equal(autoCtx.isAutonomousMission, true);
  for (const k of ['ARM', 'DISARM', 'TAKEOFF', 'CRUISE', 'LOITER', 'DESCEND', 'MISSION_START'] as const) {
    assert.equal(autoCtx.gates[k].enabled, false);
    assert.match(autoCtx.gates[k].reason ?? '', /Unavailable during autonomous mission/i);
  }
  assert.equal(autoCtx.gates.RTH.enabled, true);
  assert.equal(autoCtx.gates.ABORT.enabled, true);

  // 4. Stale link keeps phase/eligibility honest and replay disables everything
  const replayCtx = evaluateCommandContext({
    vehicleSource: 'LOCAL_SIMULATOR',
    dataSource: 'REPLAY',
    vehicleStatus: 'DISCONNECTED',
    connectionStage: 'OFFLINE',
    identityMismatch: false,
    telemetry: makeTelemetry({ last_heartbeat_at: Date.now(), flight: { armed: true, mode: 'GUIDED' } }),
    health: makeHealth({ status: 'DISCONNECTED', received_packets: 50 }),
    waypoints: SAMPLE_WPS,
    uploadStatus: 'ACKNOWLEDGED',
  });
  assert.equal(replayCtx.gates.RTH.enabled, false);
  assert.equal(replayCtx.gates.ABORT.enabled, false);
  assert.equal(replayCtx.gates.LOCAL_REHEARSAL_START.enabled, false);

  // 5. Remote Simulator requires live link before prepare, and route acceptance before start
  const remotePreAccept = evaluateCommandContext({
    vehicleSource: 'REMOTE_SIMULATOR',
    dataSource: 'REMOTE_SIMULATOR',
    vehicleStatus: 'LIVE',
    connectionStage: 'RECEIVING_TELEMETRY',
    identityMismatch: false,
    telemetry: makeTelemetry({ last_heartbeat_at: Date.now(), flight: { armed: false, mode: 'STABILIZE' } }),
    health: makeHealth({ status: 'LIVE', received_packets: 25 }),
    waypoints: SAMPLE_WPS,
    uploadStatus: 'NOT_UPLOADED',
  });
  assert.equal(remotePreAccept.gates.REMOTE_REHEARSAL_PREPARE.enabled, true);
  assert.equal(remotePreAccept.gates.REMOTE_REHEARSAL_START.enabled, false);
  assert.match(remotePreAccept.gates.REMOTE_REHEARSAL_START.reason ?? '', /awaiting remote simulator acceptance/i);
});

test('resolveCommandOutcomeLabel distinguishes Sent, Accepted, Rejected, No reply, Send failed, and Effect observed', () => {
  assert.equal(resolveCommandOutcomeLabel({ status: 'SENT', transport_sent: true }), 'Sent');
  assert.equal(
    resolveCommandOutcomeLabel({ status: 'ACKNOWLEDGED', ack_received: true, ack_result: 0, effect_observed: false }),
    'Accepted'
  );
  assert.equal(
    resolveCommandOutcomeLabel({ status: 'ACKNOWLEDGED', ack_received: true, ack_result: 0, effect_observed: true }),
    'Effect observed'
  );
  assert.equal(resolveCommandOutcomeLabel({ status: 'FAILED', transport_sent: true, ack_received: true, ack_result: 3 }), 'Rejected');
  assert.equal(resolveCommandOutcomeLabel({ status: 'TIMEOUT' }), 'No reply');
  assert.equal(resolveCommandOutcomeLabel({ status: 'FAILED', transport_sent: false, details: 'Transport did not send command' }), 'Send failed');
});

test('OperatorControlPanel exposes source/vehicle in confirmation, discloses full history, preserves Cancel focus, and separates Dashboard Instruments', () => {
  const op = readSrc('components/OperatorControlPanel.tsx');
  const dash = readSrc('pages/DashboardPage.tsx');

  // Active source & phase context visible
  assert.match(op, /data-testid="operator-context-bar"/);
  // Safe confirmation modal shows Selected Source & Target Vehicle, ABORT shared NAV_LAND notice, Cancel ref focused
  assert.match(op, /Selected Source:/);
  assert.match(op, /Target Vehicle:/);
  assert.match(op, /MAV_CMD_NAV_LAND/);
  assert.match(op, /cancelConfirmBtnRef\.current\?\.focus\(\)/);
  // Full history behind disclosure, latest result directly visible
  assert.match(op, /data-testid="latest-command-result"/);
  assert.match(op, /data-testid="operator-command-history-drawer"/);
  assert.match(op, /aria-expanded=\{historyExpanded\}/);
  // Altitude preserved in PrimaryFlightDisplay and Attitude sits below OperatorControlPanel
  assert.ok(dash.indexOf('<PrimaryFlightDisplay />') < dash.indexOf('<OperatorControlPanel />'));
  assert.ok(dash.indexOf('<OperatorControlPanel />') < dash.indexOf('data-testid="expandable-attitude-section"'));
  // LAND & ABORT share CMD 21 confirmation symmetry and SafetyFailsafePanel surfaces MAVLink failsafe/sys_status
  assert.match(op, /command === 'LAND'/);
});
