import { create } from 'zustand';
import type {
  BrowserWsStatus,
  ConnectionStage,
  NetworkConfig,
  TelemetrySource,
  VehicleLinkStatus,
  VehicleSource,
} from '../types/telemetry';

export type SourceSwitchStatus = 'IDLE' | 'PENDING' | 'SUCCESS' | 'ERROR';

interface ConnectionStateStore {
  wsStatus: BrowserWsStatus;
  isWsConnected: boolean;
  vehicleStatus: VehicleLinkStatus;
  connectionStage: ConnectionStage;
  vehicleSource: VehicleSource;
  requestedSource: VehicleSource | null;
  sourceSwitchStatus: SourceSwitchStatus;
  sourceSwitchMessage: string | null;
  dataSource: TelemetrySource;
  expectedSystemId: number;
  expectedComponentId: number;
  observedSystemId: number | null;
  observedComponentId: number | null;
  observedEndpoint: string | null;
  identityMismatch: boolean;
  mismatchReason: string | null;
  mockGnssActive: boolean;
  operationMode: string;
  reconnectAttempt: number;
  lastMessageTime: number | null;
  isQuickConnOpen: boolean;
  isQuickConnPinned: boolean;
  quickConnBusy: boolean;
  quickConnFeedback: string | null;
  networkConfigSnapshot: NetworkConfig | null;
  setWsStatus: (status: BrowserWsStatus) => void;
  setWsConnected: (connected: boolean) => void;
  setVehicleStatus: (status: VehicleLinkStatus) => void;
  setConnectionStage: (stage: ConnectionStage) => void;
  setVehicleSource: (source: VehicleSource) => void;
  setSourceSwitchPending: (requested: VehicleSource, message?: string) => void;
  setSourceSwitchSuccess: (confirmed: VehicleSource, operationMode: string, message?: string) => void;
  setSourceSwitchError: (message: string) => void;
  clearSourceSwitchStatus: () => void;
  setDataSource: (source: TelemetrySource) => void;
  setIdentityInfo: (info: {
    expectedSystemId?: number;
    expectedComponentId?: number;
    observedSystemId?: number | null;
    observedComponentId?: number | null;
    observedEndpoint?: string | null;
    identityMismatch?: boolean;
    mismatchReason?: string | null;
  }) => void;
  setMockGnssActive: (active: boolean) => void;
  setOperationMode: (mode: string) => void;
  setQuickConnOpen: (open: boolean) => void;
  setQuickConnPinned: (pinned: boolean) => void;
  setQuickConnBusy: (busy: boolean) => void;
  setQuickConnFeedback: (feedback: string | null) => void;
  setNetworkConfigSnapshot: (cfg: NetworkConfig | null) => void;
  incrementReconnect: () => void;
  resetReconnect: () => void;
  recordMessageReceived: () => void;
}

export const useConnectionStore = create<ConnectionStateStore>((set) => ({
  wsStatus: 'DISCONNECTED',
  isWsConnected: false,
  vehicleStatus: 'DISCONNECTED',
  connectionStage: 'OFFLINE',
  vehicleSource: 'LOCAL_SIMULATOR',
  requestedSource: null,
  sourceSwitchStatus: 'IDLE',
  sourceSwitchMessage: null,
  dataSource: 'UNKNOWN',
  expectedSystemId: 1,
  expectedComponentId: 1,
  observedSystemId: null,
  observedComponentId: null,
  observedEndpoint: null,
  identityMismatch: false,
  mismatchReason: null,
  mockGnssActive: false,
  operationMode: 'UNKNOWN',
  reconnectAttempt: 0,
  lastMessageTime: null,
  isQuickConnOpen: false,
  isQuickConnPinned: false,
  quickConnBusy: false,
  quickConnFeedback: null,
  networkConfigSnapshot: null,
  setWsStatus: (wsStatus) => set({ wsStatus }),
  setWsConnected: (connected) => set({ isWsConnected: connected }),
  setVehicleStatus: (vehicleStatus) => set({ vehicleStatus }),
  setConnectionStage: (connectionStage) => set({ connectionStage }),
  setVehicleSource: (vehicleSource) => set({ vehicleSource }),
  setSourceSwitchPending: (requestedSource, message) =>
    set({
      requestedSource,
      sourceSwitchStatus: 'PENDING',
      sourceSwitchMessage: message || `Switching backend profile to ${requestedSource}...`,
    }),
  setSourceSwitchSuccess: (vehicleSource, operationMode, message) =>
    set({
      vehicleSource,
      operationMode,
      requestedSource: null,
      sourceSwitchStatus: 'SUCCESS',
      sourceSwitchMessage: message || null,
    }),
  setSourceSwitchError: (message) =>
    set({
      sourceSwitchStatus: 'ERROR',
      sourceSwitchMessage: message,
    }),
  clearSourceSwitchStatus: () =>
    set({ requestedSource: null, sourceSwitchStatus: 'IDLE', sourceSwitchMessage: null }),
  setDataSource: (dataSource) => set({ dataSource }),
  setIdentityInfo: (info) => set((state) => ({ ...state, ...info })),
  setMockGnssActive: (mockGnssActive) => set({ mockGnssActive }),
  setOperationMode: (operationMode) => set({ operationMode }),
  setQuickConnOpen: (isQuickConnOpen) => set({ isQuickConnOpen }),
  setQuickConnPinned: (isQuickConnPinned) => set({ isQuickConnPinned }),
  setQuickConnBusy: (quickConnBusy) => set({ quickConnBusy }),
  setQuickConnFeedback: (quickConnFeedback) => set({ quickConnFeedback }),
  setNetworkConfigSnapshot: (networkConfigSnapshot) => set({ networkConfigSnapshot }),
  incrementReconnect: () => set((state) => ({ reconnectAttempt: state.reconnectAttempt + 1 })),
  resetReconnect: () => set({ reconnectAttempt: 0 }),
  recordMessageReceived: () => set({ lastMessageTime: Date.now() }),
}));
