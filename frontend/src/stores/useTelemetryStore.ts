import { create } from 'zustand';
import type { NormalizedTelemetry } from '../types/telemetry';

const initialTelemetry: NormalizedTelemetry = {
  drone_id: 'VEGAPilot-01',
  data_source: 'UNKNOWN',
  vehicle_source: 'LOCAL_SIMULATOR',
  link_interface: 'UDP',
  connection_stage: 'OFFLINE',
  expected_system_id: 1,
  expected_component_id: 1,
  observed_system_id: null,
  observed_component_id: null,
  observed_endpoint: null,
  identity_mismatch: false,
  mismatch_reason: null,
  last_status_text: null,
  last_status_severity: null,
  session_epoch: 0,
  mock_gnss_active: false,
  last_heartbeat_at: null,
  source_sequence: null,
  received_sequence: 0,
  source_timestamp: null,
  received_at: 0,
  processed_at: 0,
  raw_message_type: 'NONE',
  position: {
    latitude: null,
    longitude: null,
    altitude_m: null,
    relative_altitude_m: null,
  },
  attitude: {
    roll_deg: null,
    pitch_deg: null,
    yaw_deg: null,
  },
  velocity: {
    ground_speed_mps: null,
    vertical_speed_mps: null,
  },
  battery: {
    percentage: null,
    voltage_v: null,
    current_a: null,
  },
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
  navigation: {
    heading_deg: null,
    ground_speed_mps: null,
    distance_to_home_m: null,
    bearing_to_home_deg: null,
  },
  home: {
    latitude: null,
    longitude: null,
    altitude_m: null,
    is_set: false,
    timestamp: null,
  },
  mission_progress: {
    current_seq: null,
    total_seq: null,
    reached_seq: null,
    is_active: false,
    progress_pct: 0,
  },
  flight: {
    armed: null,
    mode: null,
  },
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
};

interface TelemetryStateStore {
  telemetry: NormalizedTelemetry;
  setTelemetry: (data: NormalizedTelemetry) => void;
  updateFromTick: (data: Partial<NormalizedTelemetry>) => void;
  resetTelemetry: () => void;
}

export const useTelemetryStore = create<TelemetryStateStore>((set) => ({
  telemetry: initialTelemetry,
  setTelemetry: (data) => set({ telemetry: data }),
  resetTelemetry: () => set({ telemetry: initialTelemetry }),
  updateFromTick: (patch) =>
    set((state) => ({
      telemetry: {
        ...state.telemetry,
        ...patch,
        position: { ...state.telemetry.position, ...(patch.position || {}) },
        attitude: { ...state.telemetry.attitude, ...(patch.attitude || {}) },
        velocity: { ...state.telemetry.velocity, ...(patch.velocity || {}) },
        battery: { ...state.telemetry.battery, ...(patch.battery || {}) },
        gps: { ...state.telemetry.gps, ...(patch.gps || {}) },
        navigation: { ...state.telemetry.navigation, ...(patch.navigation || {}) },
        home: { ...state.telemetry.home, ...(patch.home || {}) },
        mission_progress: { ...state.telemetry.mission_progress, ...(patch.mission_progress || {}) },
        flight: { ...state.telemetry.flight, ...(patch.flight || {}) },
        data_health: { ...state.telemetry.data_health, ...(patch.data_health || {}) },
      },
    })),
}));
