import type {
  CommandLogItem,
  CommandOutcomeLabel,
  ConnectionStage,
  DataHealth,
  NormalizedTelemetry,
  TelemetrySource,
  VehicleLinkStatus,
  VehicleSource,
  Waypoint,
} from '../types/telemetry.ts';

export interface CommandGate {
  enabled: boolean;
  reason: string | null;
}

export interface CockpitCommandContextInput {
  vehicleSource: VehicleSource;
  dataSource: TelemetrySource;
  vehicleStatus: VehicleLinkStatus;
  connectionStage: ConnectionStage;
  sourceSwitchPending?: boolean;
  identityMismatch: boolean;
  mismatchReason?: string | null;
  telemetry: NormalizedTelemetry;
  health: DataHealth;
  waypoints: Waypoint[];
  uploadStatus: 'NOT_UPLOADED' | 'UPLOADING' | 'UPLOAD_SUCCESSFUL' | 'UPLOAD_FAILED' | 'ACKNOWLEDGED';
  simulatorActive?: boolean;
}

export interface CockpitCommandContext {
  activeSourceLabel: string;
  activeFlightPhase: string;
  isAutonomousMission: boolean;
  isReplay: boolean;
  hasHeartbeat: boolean;
  isArmed: boolean;
  isRtl: boolean;
  gates: Record<
    | 'ARM'
    | 'DISARM'
    | 'RTH'
    | 'ABORT'
    | 'LAND'
    | 'MISSION_START'
    | 'TAKEOFF'
    | 'CRUISE'
    | 'LOITER'
    | 'DESCEND'
    | 'LOCAL_STREAM_TOGGLE'
    | 'LOCAL_REHEARSAL_START'
    | 'REMOTE_REHEARSAL_PREPARE'
    | 'REMOTE_REHEARSAL_START',
    CommandGate
  >;
  primaryDisabledSummary: string | null;
}

/**
 * Computes transparent UI + server-aligned enablement and plain reasons for all operator
 * controls across Local Simulator, Remote Simulator, and Real ARIES Hardware workflows.
 */
export function evaluateCommandContext(input: CockpitCommandContextInput): CockpitCommandContext {
  const {
    vehicleSource,
    dataSource,
    vehicleStatus,
    sourceSwitchPending = false,
    identityMismatch,
    mismatchReason,
    telemetry,
    health,
    waypoints,
    uploadStatus,
    simulatorActive = false,
  } = input;

  const isReplay = dataSource === 'REPLAY';
  const hasHeartbeat = !isReplay && telemetry.last_heartbeat_at !== null && telemetry.last_heartbeat_at !== undefined;
  const isDisconnected = !isReplay && vehicleStatus === 'DISCONNECTED';
  const isStale = !isReplay && (vehicleStatus === 'STALE' || vehicleStatus === 'DEGRADED');
  const isArmed = telemetry.flight.armed === true;
  const isRtl = telemetry.flight.mode === 'RTL';
  const isAutonomousMission =
    !isReplay &&
    !isDisconnected &&
    (telemetry.flight.mode === 'AUTO' || Boolean(telemetry.mission_progress?.is_active));

  const activeSourceLabel =
    vehicleSource === 'REAL_ARIES'
      ? dataSource === 'HARDWARE'
        ? 'Real ARIES (Confirmed)'
        : 'Real ARIES Profile'
      : vehicleSource === 'REMOTE_SIMULATOR'
      ? dataSource === 'REMOTE_SIMULATOR'
        ? 'Remote Simulator (Confirmed)'
        : 'Remote Simulator Profile'
      : dataSource === 'SIMULATOR'
      ? 'Local Simulator (Confirmed)'
      : 'Local Simulator Profile';

  let activeFlightPhase = 'Unknown (Waiting)';
  if (isReplay) {
    activeFlightPhase = 'Historical Replay';
  } else if (isDisconnected) {
    activeFlightPhase = hasHeartbeat ? 'Link Lost (Last Known)' : 'Unknown (Waiting)';
  } else if (!hasHeartbeat && health.received_packets === 0) {
    activeFlightPhase = 'Unknown (Waiting)';
  } else if (isAutonomousMission) {
    activeFlightPhase = 'AUTO (Autonomous Mission)';
  } else {
    const modeStr = telemetry.flight.mode || 'UNKNOWN';
    const armStr = telemetry.flight.armed === true ? 'ARMED' : telemetry.flight.armed === false ? 'DISARMED' : 'UNKNOWN';
    activeFlightPhase = `${modeStr} · ${armStr}`;
  }

  const globalLockReason: string | null = isReplay
    ? 'Unavailable during historical telemetry replay.'
    : sourceSwitchPending
    ? 'Switching vehicle source profile.'
    : identityMismatch
    ? mismatchReason || 'Vehicle identity mismatch — check Network Settings.'
    : null;

  const safetyGate = (): CommandGate => {
    if (globalLockReason) return { enabled: false, reason: globalLockReason };
    return { enabled: true, reason: null };
  };

  const manualFlightGate = (): CommandGate => {
    if (globalLockReason) return { enabled: false, reason: globalLockReason };
    if (isAutonomousMission) return { enabled: false, reason: 'Unavailable during autonomous mission.' };
    if (!hasHeartbeat) return { enabled: false, reason: 'Waiting for vehicle heartbeat.' };
    if (isDisconnected) return { enabled: false, reason: 'Vehicle link is disconnected.' };
    return { enabled: true, reason: null };
  };

  const isPlanAccepted = uploadStatus === 'ACKNOWLEDGED' || uploadStatus === 'UPLOAD_SUCCESSFUL';

  const missionStartGate = (): CommandGate => {
    const base = manualFlightGate();
    if (!base.enabled) return base;
    if (!isPlanAccepted) return { enabled: false, reason: 'Plan awaiting aircraft acceptance.' };
    return { enabled: true, reason: null };
  };

  const takeoffGate = (): CommandGate => {
    const base = manualFlightGate();
    if (!base.enabled) return base;
    if (!isArmed) return { enabled: false, reason: 'Vehicle must be armed before takeoff.' };
    return { enabled: true, reason: null };
  };

  const localStreamGate = (): CommandGate => {
    if (globalLockReason) return { enabled: false, reason: globalLockReason };
    if (vehicleSource !== 'LOCAL_SIMULATOR') return { enabled: false, reason: 'Switch to Local Simulator.' };
    return { enabled: true, reason: null };
  };

  const localRehearsalGate = (): CommandGate => {
    if (globalLockReason) return { enabled: false, reason: globalLockReason };
    if (vehicleSource !== 'LOCAL_SIMULATOR') return { enabled: false, reason: 'Switch to Local Simulator.' };
    if (isAutonomousMission) return { enabled: false, reason: 'Unavailable during autonomous mission.' };
    if (simulatorActive) return { enabled: false, reason: 'Stop active simulator stream before running route rehearsal.' };
    if (waypoints.length === 0) return { enabled: false, reason: 'Add map checkpoints to prepare local rehearsal.' };
    return { enabled: true, reason: null };
  };

  const remotePrepareGate = (): CommandGate => {
    if (globalLockReason) return { enabled: false, reason: globalLockReason };
    if (vehicleSource !== 'REMOTE_SIMULATOR') return { enabled: false, reason: 'Switch to Remote Simulator.' };
    if (isAutonomousMission) return { enabled: false, reason: 'Unavailable during autonomous mission.' };
    if (!hasHeartbeat || dataSource !== 'REMOTE_SIMULATOR') {
      return { enabled: false, reason: 'Waiting for Remote Simulator heartbeat.' };
    }
    if (isDisconnected || isStale) {
      return { enabled: false, reason: 'Remote Simulator link must be LIVE to send route.' };
    }
    if (waypoints.length === 0) return { enabled: false, reason: 'Add map checkpoints to prepare remote rehearsal.' };
    return { enabled: true, reason: null };
  };

  const remoteStartGate = (): CommandGate => {
    const prep = remotePrepareGate();
    if (!prep.enabled) return prep;
    if (!isPlanAccepted) return { enabled: false, reason: 'Plan awaiting remote simulator acceptance.' };
    if (isArmed) return { enabled: false, reason: 'Remote Simulator must be disarmed on ground before start.' };
    return { enabled: true, reason: null };
  };

  const primaryDisabledSummary =
    globalLockReason ||
    (isAutonomousMission
      ? 'Autonomous mission active: routine manual flight actions locked; safety actions remain active.'
      : !hasHeartbeat
      ? 'Waiting for vehicle heartbeat before routine flight controls unlock.'
      : isDisconnected
      ? 'Vehicle link disconnected; safety commands remain reachable.'
      : vehicleSource === 'REAL_ARIES' && !isPlanAccepted
      ? 'Plan awaiting aircraft acceptance before autonomous mission start.'
      : null);

  return {
    activeSourceLabel,
    activeFlightPhase,
    isAutonomousMission,
    isReplay,
    hasHeartbeat,
    isArmed,
    isRtl,
    gates: {
      ARM: manualFlightGate(),
      DISARM: manualFlightGate(),
      RTH: safetyGate(),
      ABORT: safetyGate(),
      LAND: safetyGate(),
      MISSION_START: missionStartGate(),
      TAKEOFF: takeoffGate(),
      CRUISE: manualFlightGate(),
      LOITER: manualFlightGate(),
      DESCEND: manualFlightGate(),
      LOCAL_STREAM_TOGGLE: localStreamGate(),
      LOCAL_REHEARSAL_START: localRehearsalGate(),
      REMOTE_REHEARSAL_PREPARE: remotePrepareGate(),
      REMOTE_REHEARSAL_START: remoteStartGate(),
    },
    primaryDisabledSummary,
  };
}

/**
 * Maps backend command status, transport dispatch, COMMAND_ACK, and follow-up telemetry effect
 * into Stage 4's explicit honest outcome labels.
 */
export function resolveCommandOutcomeLabel(cmd: Partial<CommandLogItem>): CommandOutcomeLabel {
  if (cmd.outcome_label) {
    const known: CommandOutcomeLabel[] = [
      'Sent',
      'Accepted',
      'Rejected',
      'No reply',
      'Send failed',
      'Effect observed',
    ];
    if (known.includes(cmd.outcome_label as CommandOutcomeLabel)) {
      return cmd.outcome_label as CommandOutcomeLabel;
    }
  }
  if (cmd.transport_sent === false || (cmd.details && cmd.details.includes('Transport did not send'))) {
    return 'Send failed';
  }
  if (cmd.status === 'TIMEOUT') {
    return 'No reply';
  }
  if (cmd.status === 'FAILED') {
    return 'Rejected';
  }
  if (cmd.status === 'ACKNOWLEDGED') {
    return cmd.effect_observed ? 'Effect observed' : 'Accepted';
  }
  return 'Sent';
}
