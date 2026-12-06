import { fetchNetworkConfig, resetConnectionSession, updateNetworkConfig } from '../services/apiService';
import { wsClient } from '../services/websocketService';
import { useConnectionStore } from '../stores/useConnectionStore';
import { useDataHealthStore } from '../stores/useDataHealthStore';
import { getQuickConnectionAction, getVehicleSourceLabel, type QuickConnectionDecision } from './connectionHeader';

/** Returns the shared quick connection decision computed from the central connection and data-health stores. */
export function useSharedQuickConnectionDecision(): QuickConnectionDecision {
  const { isWsConnected, vehicleStatus, connectionStage, identityMismatch, mismatchReason } =
    useConnectionStore();
  const { health } = useDataHealthStore();

  return getQuickConnectionAction({
    isWsConnected,
    vehicleStatus,
    connectionStage,
    identityMismatch,
    mismatchReason,
    receivedPackets: health.received_packets,
  });
}

/**
 * Single shared quick connection handler used by both the header Quick Connection Popover
 * and the VEGAPilot-01 map popover shortcut. Passively binds/re-syncs the listener without
 * ever starting the simulator or an autonomous flight.
 */
export async function executeQuickConnectionAction(options?: {
  onNavigateSettings?: () => void;
  closePopoverIfUnpinned?: boolean;
}): Promise<void> {
  const conn = useConnectionStore.getState();
  const health = useDataHealthStore.getState().health;

  if (conn.quickConnBusy) return;

  const decision = getQuickConnectionAction({
    isWsConnected: conn.isWsConnected,
    vehicleStatus: conn.vehicleStatus,
    connectionStage: conn.connectionStage,
    identityMismatch: conn.identityMismatch,
    mismatchReason: conn.mismatchReason,
    receivedPackets: health.received_packets,
  });

  if (decision.kind === 'OPEN_SETTINGS') {
    if (options?.closePopoverIfUnpinned && !conn.isQuickConnPinned) {
      conn.setQuickConnOpen(false);
    }
    if (options?.onNavigateSettings) {
      options.onNavigateSettings();
    } else {
      window.location.hash = 'network';
    }
    return;
  }

  conn.setQuickConnBusy(true);
  conn.setQuickConnFeedback(null);

  try {
    if (!conn.isWsConnected) {
      wsClient.connect(false);
      conn.setQuickConnFeedback('Reconnecting browser WebSocket to GCS backend...');
    } else if (decision.kind === 'CONNECT') {
      const cfg = await fetchNetworkConfig();
      conn.setNetworkConfigSnapshot(cfg);
      await updateNetworkConfig({
        vehicle_source: conn.vehicleSource,
        gcs_bind_host: cfg.gcs_bind_host,
        telemetry_port: cfg.telemetry_port,
        drone_ip: cfg.drone_ip,
        drone_port: cfg.drone_port ?? cfg.telemetry_port,
      });
      conn.setQuickConnFeedback(
        `Listening on ${cfg.gcs_bind_host}:${cfg.telemetry_port} for ${getVehicleSourceLabel(conn.vehicleSource)} (${cfg.drone_ip}:${cfg.drone_port ?? cfg.telemetry_port}).`
      );
    } else {
      await resetConnectionSession();
      const cfg = await fetchNetworkConfig();
      conn.setNetworkConfigSnapshot(cfg);
      conn.setQuickConnFeedback(
        `Passive link reset on ${cfg.gcs_bind_host}:${cfg.telemetry_port}; waiting for MAVLink heartbeat.`
      );
    }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : null;
    conn.setQuickConnFeedback(message || 'Connection check failed; open Network Settings to verify endpoints.');
  } finally {
    conn.setQuickConnBusy(false);
  }
}
