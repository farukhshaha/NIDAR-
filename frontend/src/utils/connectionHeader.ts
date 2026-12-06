import type {
  ConnectionStage,
  TelemetrySource,
  VehicleLinkStatus,
  VehicleSource,
} from '../types/telemetry';

export interface NavMenuItem {
  id: 'dashboard' | 'missions' | 'telemetry' | 'diagnostics' | 'settings';
  label: string;
  hash: string;
}

export const NAV_ITEMS: NavMenuItem[] = [
  { id: 'dashboard', label: 'Flight Deck & Map', hash: 'dashboard' },
  { id: 'missions', label: 'Missions', hash: 'missions' },
  { id: 'telemetry', label: 'Telemetry Logs', hash: 'telemetry' },
  { id: 'diagnostics', label: 'Diagnostics & Simulator', hash: 'diagnostics' },
  { id: 'settings', label: 'Network Settings', hash: 'network' },
];

export function getVehicleSourceLabel(source?: VehicleSource | null): string {
  switch (source) {
    case 'REMOTE_SIMULATOR':
      return 'Remote Simulator';
    case 'REAL_ARIES':
      return 'Real ARIES Aircraft';
    case 'LOCAL_SIMULATOR':
    default:
      return 'Local Simulator';
  }
}

export function getDataSourceLabel(source?: TelemetrySource | null): string {
  switch (source) {
    case 'HARDWARE':
      return 'REAL ARIES';
    case 'REMOTE_SIMULATOR':
      return 'REMOTE SIMULATOR';
    case 'SIMULATOR':
      return 'LOCAL SIMULATOR';
    case 'REPLAY':
      return 'REPLAY';
    case 'MOCK_GNSS':
      return 'MOCK GNSS';
    default:
      return 'UNKNOWN';
  }
}

export function getConnectionStageLabel(stage?: ConnectionStage | null): string {
  switch (stage) {
    case 'LISTENING':
      return 'Listening';
    case 'WAITING_FOR_HEARTBEAT':
      return 'Waiting for MAVLink heartbeat';
    case 'VEHICLE_DETECTED':
      return 'Vehicle detected';
    case 'RECEIVING_TELEMETRY':
      return 'Receiving telemetry';
    case 'STALE':
      return 'Stale';
    case 'LINK_LOST':
      return 'Link lost';
    case 'OFFLINE':
    default:
      return 'Offline';
  }
}

export type QuickActionKind = 'CONNECT' | 'RECONNECT' | 'OPEN_SETTINGS';

export interface QuickConnectionDecision {
  kind: QuickActionKind;
  label: 'Connect' | 'Reconnect' | 'Open Network Settings';
  reason: string;
}

export function getQuickConnectionAction(params: {
  isWsConnected: boolean;
  vehicleStatus: VehicleLinkStatus;
  connectionStage: ConnectionStage;
  identityMismatch: boolean;
  mismatchReason?: string | null;
  receivedPackets: number;
}): QuickConnectionDecision {
  const {
    isWsConnected,
    vehicleStatus,
    connectionStage,
    identityMismatch,
    mismatchReason,
    receivedPackets,
  } = params;

  if (!isWsConnected) {
    return {
      kind: 'RECONNECT',
      label: 'Reconnect',
      reason: 'Browser WebSocket to GCS backend is offline.',
    };
  }
  if (identityMismatch || connectionStage === 'OFFLINE') {
    return {
      kind: 'OPEN_SETTINGS',
      label: 'Open Network Settings',
      reason: mismatchReason || 'Transport listener is offline; inspect endpoint and vehicle ID settings.',
    };
  }
  if (
    vehicleStatus === 'STALE' ||
    connectionStage === 'LINK_LOST' ||
    (vehicleStatus === 'DISCONNECTED' && receivedPackets > 0)
  ) {
    return {
      kind: 'RECONNECT',
      label: 'Reconnect',
      reason: 'Vehicle telemetry is stale or lost; re-sync passive listener without starting flight.',
    };
  }
  if (vehicleStatus === 'DISCONNECTED') {
    return {
      kind: 'CONNECT',
      label: 'Connect',
      reason: 'Listening passively; apply/rebind configured link endpoint and wait for MAVLink heartbeat.',
    };
  }
  return {
    kind: 'OPEN_SETTINGS',
    label: 'Open Network Settings',
    reason: 'Vehicle link active; adjust endpoints or link parameters in Network Settings.',
  };
}

export function formatLastContactText(
  lastHeartbeatAt: number | null | undefined,
  lastPacketAgeMs: number | null | undefined
): string {
  if (!lastHeartbeatAt) {
    return 'No heartbeat received';
  }
  const timeStr = new Date(lastHeartbeatAt).toLocaleTimeString();
  if (lastPacketAgeMs !== null && lastPacketAgeMs !== undefined && lastPacketAgeMs >= 0) {
    return `${timeStr} (${(lastPacketAgeMs / 1000).toFixed(1)}s ago)`;
  }
  return timeStr;
}
