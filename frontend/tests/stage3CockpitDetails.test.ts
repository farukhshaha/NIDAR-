import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { DataHealth, NormalizedTelemetry } from '../src/types/telemetry.ts';
import {
  deriveTelemetryFreshness,
  formatObservedNumber,
  formatSatelliteCount,
  summarizeTelemetryPresentation,
} from '../src/utils/telemetryPresentation.ts';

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

test('Stage 3 freshness state machine handles waiting, live, stale, disconnected, replay, real zero, and null', () => {
  // 1. Waiting for first telemetry
  assert.equal(
    deriveTelemetryFreshness({ vehicleStatus: 'DISCONNECTED', dataSource: 'UNKNOWN', receivedPackets: 0 }),
    'WAITING'
  );

  // 2. Disconnected after prior telemetry -> DISCONNECTED (not live)
  assert.equal(
    deriveTelemetryFreshness({ vehicleStatus: 'DISCONNECTED', dataSource: 'HARDWARE', receivedPackets: 42 }),
    'DISCONNECTED'
  );

  // 3. Stale telemetry never appears LIVE
  const staleSummary = summarizeTelemetryPresentation({
    telemetry: makeTelemetry({
      position: { latitude: 19.87, longitude: 75.34, altitude_m: 0, relative_altitude_m: 0 },
      gps: { ...makeTelemetry().gps, satellites: 0, hdop: null, vdop: null, is_stale: true },
    }),
    vehicleStatus: 'STALE',
    dataSource: 'SIMULATOR',
    health: makeHealth({ status: 'STALE', received_packets: 12, last_packet_age_ms: 4500 }),
  });
  assert.equal(staleSummary.freshness, 'STALE');
  assert.equal(staleSummary.isLive, false);
  assert.equal(staleSummary.isStaleOrLost, true);
  // Real measured zeros render as zero, while missing HDOP/VDOP/heading render Unknown
  assert.equal(staleSummary.altitudeText, '0.0 m');
  assert.equal(staleSummary.satellitesText, '0');
  assert.equal(staleSummary.hdopText, 'Unknown');
  assert.equal(staleSummary.vdopText, 'Unknown');
  assert.equal(staleSummary.headingText, 'Unknown');

  // 4. Live simulator/hardware with real measured zeros vs missing values
  assert.equal(formatObservedNumber(0, 1, ' m'), '0.0 m');
  assert.equal(formatObservedNumber(0, 0, '°'), '0°');
  assert.equal(formatObservedNumber(null, 1, ' m'), 'Unknown');
  assert.equal(formatSatelliteCount(0, true), '0');
  assert.equal(formatSatelliteCount(null, true), 'Unknown');

  // 5. Replay mode
  assert.equal(
    deriveTelemetryFreshness({ vehicleStatus: 'DISCONNECTED', dataSource: 'REPLAY', receivedPackets: 0 }),
    'REPLAY'
  );
});

test('Header Navbar and VEGAPilot-01 map card share one connection store state and action handler', () => {
  const navbar = readSrc('components/Navbar.tsx');
  const mapCard = readSrc('components/DroneInfoHudCard.tsx');
  const connStore = readSrc('stores/useConnectionStore.ts');

  // Shared connection action & state in store
  assert.match(connStore, /isQuickConnOpen/);
  assert.match(connStore, /quickConnBusy/);
  assert.match(connStore, /quickConnFeedback/);

  // Both entry points invoke executeQuickConnectionAction & useSharedQuickConnectionDecision
  assert.match(navbar, /executeQuickConnectionAction/);
  assert.match(navbar, /useSharedQuickConnectionDecision/);
  assert.match(mapCard, /executeQuickConnectionAction/);
  assert.match(mapCard, /useSharedQuickConnectionDecision/);

  // Header no longer owns a duplicate local resetConnectionSession handler
  assert.doesNotMatch(navbar, /resetConnectionSession/);
});

test('Placeholder fakes removed from GNSS, HUD, Horizon, Map, and Mission panels', () => {
  const gpsPanel = readSrc('components/GcsGpsStatusPanel.tsx');
  const hudCard = readSrc('components/DroneInfoHudCard.tsx');
  const horizon = readSrc('components/ArtificialHorizon.tsx');
  const bottomPanels = readSrc('components/TacticalBottomPanels.tsx');

  // Removed hardcoded 0.8/1.1 HDOP/VDOP, fake 14 sats, fake 'LIVE' fallback, fake 'WP01' fallback
  assert.doesNotMatch(gpsPanel, /gps\.hdop\s*\?\?\s*0\.8/);
  assert.doesNotMatch(gpsPanel, /gps\.vdop\s*\?\?\s*1\.1/);
  assert.doesNotMatch(gpsPanel, /hasFix\s*\?\s*14\s*:\s*0/);
  assert.doesNotMatch(gpsPanel, /toLocaleTimeString\(\)\s*:\s*'LIVE'/);
  assert.doesNotMatch(hudCard, /gps\.gps_fix\s*\?\s*14\s*:\s*0/);
  assert.doesNotMatch(bottomPanels, /:\s*'WP01'/);

  // Missing attitude renders Unknown instead of 0.0°
  assert.match(horizon, /hasRoll \? `\$\{rollDeg\.toFixed\(1\)\}°` : 'Unknown'/);
  assert.match(horizon, /hasYaw \? `\$\{yawDeg\.toFixed\(0\)\}°` : 'Unknown'/);
});

test('Stage 3 companion panels, events drawer, non-blocking toasts, and keyboard accessibility are wired cleanly', () => {
  const dash = readSrc('pages/DashboardPage.tsx');
  const telemPanel = readSrc('components/TelemetryHealthPanel.tsx');
  const opPanel = readSrc('components/OperatorControlPanel.tsx');
  const toast = readSrc('components/GapRecoveryToast.tsx');

  // Two companion detail panels + events drawer + shortcuts
  assert.match(telemPanel, /data-testid="telemetry-details-panel"/);
  assert.match(telemPanel, /aria-expanded=\{detailsExpanded\}/);
  assert.match(dash, /data-testid="mission-readiness-panel"/);
  assert.match(dash, /data-testid="mission-readiness-details"/);
  assert.match(dash, /data-testid="cockpit-events-drawer"/);
  assert.match(dash, /data-testid="cockpit-shortcuts-bar"/);

  // Safe visible shortcuts & distinct Technical vs Organiser Clearance
  assert.match(dash, /Open Connection Setup/);
  assert.match(dash, /Recenter Map/);
  assert.match(dash, /Fit Mission/);
  assert.match(dash, /Open Diagnostics/);
  assert.match(dash, /View Events/);
  assert.match(dash, /organiserClearanceLabel/);

  // Latest command result next to Operator Controls & Escape-only keydown (no flight command hotkeys)
  assert.match(opPanel, /data-testid="latest-command-result"/);
  assert.match(opPanel, /if \(e\.key !== 'Escape'\) return;/);

  // Routine INFO/RECOVERY suppressed from floating blocking corner toasts
  assert.match(toast, /alert\.type === 'INFO' \|\| alert\.type === 'RECOVERY'/);
  assert.match(toast, /TOAST_AUTO_DISMISS_MS/);
});
