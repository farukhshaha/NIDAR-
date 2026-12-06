export type TelemetrySource =
  | 'HARDWARE'
  | 'SIMULATOR'
  | 'REMOTE_SIMULATOR'
  | 'REPLAY'
  | 'MOCK_GNSS'
  | 'UNKNOWN';

export type VehicleSource = 'LOCAL_SIMULATOR' | 'REMOTE_SIMULATOR' | 'REAL_ARIES';

export type ConnectionStage =
  | 'OFFLINE'
  | 'LISTENING'
  | 'WAITING_FOR_HEARTBEAT'
  | 'VEHICLE_DETECTED'
  | 'RECEIVING_TELEMETRY'
  | 'STALE'
  | 'LINK_LOST';

export interface SupportedLinkInterface {
  id: string;
  label: string;
  available: boolean;
  description: string;
}

export type BrowserWsStatus =
  | 'CONNECTING'
  | 'CONNECTED'
  | 'RECONNECTING'
  | 'DISCONNECTING'
  | 'DISCONNECTED';

export type VehicleLinkStatus = 'LIVE' | 'DEGRADED' | 'STALE' | 'DISCONNECTED';

export type ConnectionStatus =
  | "LIVE"
  | "CONNECTED"
  | "DEGRADED"
  | "STALE"
  | "DISCONNECTED"
  | "RECONNECTING"
  | "RECONNECTED"
  | "CONNECTING"
  | "DISCONNECTING";

export interface PositionData {
  latitude: number | null;
  longitude: number | null;
  altitude_m: number | null;
  relative_altitude_m: number | null;
}

export interface AttitudeData {
  roll_deg: number | null;
  pitch_deg: number | null;
  yaw_deg: number | null;
}

export interface VelocityData {
  ground_speed_mps: number | null;
  vertical_speed_mps: number | null;
}

export interface BatteryData {
  percentage: number | null;
  voltage_v: number | null;
  current_a: number | null;
}

export interface GpsData {
  latitude: number | null;
  longitude: number | null;
  altitude_m: number | null;
  relative_altitude_m?: number | null;
  heading_deg: number | null;
  gps_fix: boolean;
  fix_status: string;
  fix_type: number | null;
  satellites: number | null;
  hdop?: number | null;
  vdop?: number | null;
  timestamp: string | null;
  valid: boolean;
  last_update_ms: number | null;
  is_stale: boolean;
}

export interface NavigationData {
  heading_deg?: number | null;
  ground_speed_mps?: number | null;
  distance_to_home_m?: number | null;
  bearing_to_home_deg?: number | null;
}

export interface HomePositionData {
  latitude?: number | null;
  longitude?: number | null;
  altitude_m?: number | null;
  is_set?: boolean;
  timestamp?: string | null;
}

export interface MissionProgressData {
  current_seq?: number | null;
  total_seq?: number | null;
  reached_seq?: number | null;
  is_active?: boolean;
  progress_pct?: number;
}

export interface FlightData {
  armed: boolean | null;
  mode: string | null;
  system_status?: string | null;
  failsafe_active?: boolean | null;
  failsafe_reason?: string | null;
}

export interface DataHealth {
  status: ConnectionStatus;
  latency_ms: number | null;
  transport_latency_ms: number | null;
  processing_latency_ms: number | null;
  packet_loss_percent: number;
  received_packets: number;
  missing_packets: number;
  recovered_packets: number;
  unrecovered_packets: number;
  duplicate_packets: number;
  out_of_order_packets: number;
  invalid_packets: number;
  jitter_ms: number | null;
  last_packet_age_ms: number | null;
}

export interface NormalizedTelemetry {
  drone_id: string;
  data_source?: TelemetrySource;
  vehicle_source?: VehicleSource;
  link_interface?: string;
  connection_stage?: ConnectionStage;
  expected_system_id?: number;
  expected_component_id?: number;
  observed_system_id?: number | null;
  observed_component_id?: number | null;
  observed_endpoint?: string | null;
  identity_mismatch?: boolean;
  mismatch_reason?: string | null;
  last_status_text?: string | null;
  last_status_severity?: number | null;
  session_epoch?: number;
  mock_gnss_active?: boolean;
  last_heartbeat_at?: number | null;
  source_sequence: number | null;
  received_sequence: number;
  source_timestamp: number | null;
  received_at: number;
  processed_at: number;
  raw_message_type: string;
  position: PositionData;
  attitude: AttitudeData;
  velocity: VelocityData;
  battery: BatteryData;
  gps: GpsData;
  navigation?: NavigationData;
  home?: HomePositionData;
  mission_progress?: MissionProgressData;
  flight: FlightData;
  data_health: DataHealth;
}

export interface ValidationCheckItem {
  name: string;
  passed: boolean;
  message: string;
}

export interface MissionValidationResult {
  mission_id: string;
  valid: boolean;
  status: string;
  waypoint_count: number;
  checks: ValidationCheckItem[];
  errors: string[];
  vehicle_connected: boolean;
  telemetry_available: boolean;
}

export interface Mission {
  id: number;
  mission_id: string;
  drone_id: string;
  name: string;
  started_at: number;
  ended_at: number | null;
  status: "ACTIVE" | "COMPLETED" | "ABORTED";
  packet_count: number;
  upload_status?: string;
  upload_acknowledged_at?: number | null;
  execution_status?: string;
  home_lat?: number | null;
  home_lon?: number | null;
  home_alt?: number | null;
}

export interface TelemetryPacketItem {
  id: number;
  source_sequence: number | null;
  receive_sequence: number;
  message_type: string;
  source_timestamp: number | null;
  received_at: number;
  processed_at: number;
  is_duplicate: boolean;
  is_out_of_order: boolean;
  is_recovered: boolean;
  is_valid: boolean;
  payload: Record<string, any>;
}

export interface GapEvent {
  id: number;
  expected_sequence: number;
  detected_at: number;
  recovered_at: number | null;
  status: "MISSING" | "RECOVERING" | "RECOVERED" | "UNRECOVERED";
}

export interface NetworkConfig {
  gcs_ip: string;
  gcs_bind_host: string;
  drone_ip: string;
  drone_port?: number;
  subnet_mask: string;
  telemetry_transport: string;
  telemetry_port: number;
  websocket_host: string;
  websocket_port: number;
  vehicle_source?: VehicleSource;
  operation_mode: string;
  drone_id: string;
  expected_system_id?: number;
  expected_component_id?: number;
  telemetry_rate_hz?: number;
  telemetry_message_mix?: 'FULL' | 'LORA_COMPACT';
  json_recovery_enabled?: boolean;
  supported_interfaces?: SupportedLinkInterface[];
  unavailable_interfaces_note?: string;
  connection_stage?: ConnectionStage;
  connection_state?: string;
  observed_system_id?: number | null;
  observed_component_id?: number | null;
  observed_endpoint?: string | null;
  identity_mismatch?: boolean;
  mismatch_reason?: string | null;
  stale_threshold_degraded_ms: number;
  stale_threshold_stale_ms: number;
  disconnected_timeout_ms: number;
  is_configured?: boolean;
  is_fallback?: boolean;
}

export interface Waypoint {
  id: number;
  lat: number;
  lon: number;
  alt_m: number;
  command?: string;
  action?: string;
}

export type CommandStatus = 'PENDING' | 'SENT' | 'ACKNOWLEDGED' | 'FAILED' | 'TIMEOUT';

export type CommandOutcomeLabel =
  | 'Sent'
  | 'Accepted'
  | 'Rejected'
  | 'No reply'
  | 'Send failed'
  | 'Effect observed';

export interface CommandLogItem {
  id: number;
  mission_id: string;
  command_name: string;
  command_id: number;
  status: CommandStatus;
  outcome_label?: CommandOutcomeLabel | string;
  transport_sent?: boolean;
  ack_received?: boolean;
  ack_result?: number | null;
  effect_observed?: boolean;
  effect_summary?: string | null;
  vehicle_source?: string;
  session_epoch?: number | null;
  target?: string | null;
  timestamp: number;
  acknowledged_at?: number | null;
  details?: string | null;
}

export interface SystemEventItem {
  id: number;
  mission_id: string;
  event_type: string;
  timestamp: number;
  payload: Record<string, any>;
  created_at: number;
}

export type ReadinessState =
  | 'READY FOR FLIGHT'
  | 'PRE-FLIGHT CHECK REQUIRED'
  | 'NOT READY'
  | 'FAILSAFE ACTIVE'
  | 'MISSION ACTIVE'
  | 'MISSION COMPLETE';

export type CheckStatus = 'PASS' | 'WARNING' | 'FAIL' | 'UNKNOWN';

export interface PreFlightCheckItem {
  id: string;
  name: string;
  category: string;
  status: CheckStatus;
  value?: string;
  message: string;
}

export interface SensorStatusItem {
  name: string;
  type: 'IMU' | 'GNSS' | 'BAROMETER';
  status: 'OK' | 'WARNING' | 'ERROR' | 'NO DATA' | 'UNKNOWN';
  details: string;
}

export interface CompetitionTemplate {
  id: string;
  name: string;
  description: string;
  waypoints: Waypoint[];
  geofence: Array<{ lat: number; lon: number }>;
  no_fly_zones: Array<Array<{ lat: number; lon: number }>>;
}

export interface ReplayStatus {
  is_replaying: boolean;
  mission_id: string | null;
  current: number;
  total: number;
  speed: number;
}
