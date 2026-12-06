import { useTelemetryStore } from '../stores/useTelemetryStore';
import { useConnectionStore } from '../stores/useConnectionStore';
import { useDataHealthStore } from '../stores/useDataHealthStore';
import { useAlertStore } from '../stores/useAlertStore';
import { useMissionStore } from '../stores/useMissionStore';
import { resolveEffectiveLatency } from '../utils/latency';
import { fetchHealth } from './apiService';
import type { ConnectionStatus, TelemetrySource, VehicleLinkStatus } from '../types/telemetry';

function mapHealthToVehicleStatus(status?: ConnectionStatus): VehicleLinkStatus {
  switch (status) {
    case 'LIVE':
    case 'CONNECTED':
      return 'LIVE';
    case 'DEGRADED':
      return 'DEGRADED';
    case 'STALE':
      return 'STALE';
    default:
      return 'DISCONNECTED';
  }
}

function normalizeTelemetrySource(source?: string | null): TelemetrySource {
  if (
    source === 'HARDWARE' ||
    source === 'SIMULATOR' ||
    source === 'REMOTE_SIMULATOR' ||
    source === 'REPLAY' ||
    source === 'MOCK_GNSS' ||
    source === 'UNKNOWN'
  ) {
    return source;
  }
  return 'UNKNOWN';
}

class TelemetryWebSocketClient {
  private socket: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private pingInterval: number | null = null;
  private retryDelayMs = 1500;
  private readonly initialRetryDelayMs = 1500;
  private readonly maxRetryDelayMs = 15000;
  private isIntentionallyClosed = false;
  private consecutiveFailures = 0;

  public connect(isAutoRetry = false): void {
    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
      if (!isAutoRetry) {
        useConnectionStore
          .getState()
          .setWsStatus(this.socket.readyState === WebSocket.OPEN ? 'CONNECTED' : 'CONNECTING');
        useConnectionStore
          .getState()
          .setWsConnected(this.socket.readyState === WebSocket.OPEN);
      }
      return;
    }

    this.isIntentionallyClosed = false;

    if (!isAutoRetry) {
      // Explicit manual connect: reset backoff and failure count
      this.retryDelayMs = this.initialRetryDelayMs;
      this.consecutiveFailures = 0;
      useConnectionStore.getState().resetReconnect();
      useConnectionStore.getState().setWsStatus('CONNECTING');
    } else {
      // Scheduled background retry updates browser WS status only (never vehicle or simulator state)
      if (this.consecutiveFailures > 2) {
        useConnectionStore.getState().setWsStatus('RECONNECTING');
      } else {
        useConnectionStore.getState().setWsStatus('CONNECTING');
      }
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    // Use window.location.host so Vite proxy /ws routes cleanly to backend
    const wsUrl = `${protocol}//${window.location.host}/ws/telemetry`;

    try {
      this.socket = new WebSocket(wsUrl);

      this.socket.onopen = () => {
        useConnectionStore.getState().setWsConnected(true);
        useConnectionStore.getState().setWsStatus('CONNECTED');
        useConnectionStore.getState().resetReconnect();
        this.retryDelayMs = this.initialRetryDelayMs;
        this.consecutiveFailures = 0;

        fetchHealth()
          .then((h) => {
            const conn = useConnectionStore.getState();
            if (h?.operation_mode) conn.setOperationMode(h.operation_mode);
            if (h?.vehicle_source) conn.setVehicleSource(h.vehicle_source);
            if (h?.connection_stage) conn.setConnectionStage(h.connection_stage);
            if (h?.data_source) conn.setDataSource(normalizeTelemetrySource(h.data_source));
            if (h?.mock_gnss_active !== undefined) conn.setMockGnssActive(Boolean(h.mock_gnss_active));
            if (h?.mission_upload_state === 'UPLOADED') {
              useMissionStore.getState().setUploadStatus('ACKNOWLEDGED', 'Vehicle accepted uploaded mission.');
            } else if (h?.mission_upload_state === 'IDLE') {
              useMissionStore.getState().setUploadStatus('NOT_UPLOADED', '');
            }
            conn.setIdentityInfo({
              expectedSystemId: h?.expected_system_id ?? 1,
              expectedComponentId: h?.expected_component_id ?? 1,
              observedSystemId: h?.observed_system_id ?? null,
              observedComponentId: h?.observed_component_id ?? null,
              observedEndpoint: h?.observed_endpoint ?? null,
              identityMismatch: Boolean(h?.identity_mismatch),
              mismatchReason: h?.mismatch_reason ?? null,
            });
          })
          .catch(() => {});

        useAlertStore.getState().addAlert({
          type: 'INFO',
          title: 'BROWSER WS CONNECTED',
          message: 'Browser WebSocket link to GCS backend established (vehicle telemetry tracked separately).',
        });

        // Start ping keepalive every 15 seconds
        if (this.pingInterval) clearInterval(this.pingInterval);
        this.pingInterval = window.setInterval(() => {
          if (this.socket && this.socket.readyState === WebSocket.OPEN) {
            this.socket.send('ping');
          }
        }, 15000);
      };

      this.socket.onmessage = (event: MessageEvent) => {
        if (event.data === 'pong') return;

        try {
          const msg = JSON.parse(event.data);
          useConnectionStore.getState().recordMessageReceived();

          if (msg.type === 'INITIAL_STATE' || msg.type === 'TELEMETRY_UPDATE') {
            if (msg.telemetry) {
              if (msg.telemetry.data_health) {
                const srcTs = msg.telemetry.source_timestamp;
                const recvAt = msg.telemetry.received_at;
                const jitter = msg.telemetry.data_health.jitter_ms;
                msg.telemetry.data_health.transport_latency_ms = resolveEffectiveLatency(
                  msg.telemetry.data_health.transport_latency_ms,
                  srcTs,
                  recvAt,
                  jitter
                );
                msg.telemetry.data_health.latency_ms = resolveEffectiveLatency(
                  msg.telemetry.data_health.latency_ms,
                  srcTs,
                  recvAt,
                  jitter
                );
                useDataHealthStore.getState().setHealth(msg.telemetry.data_health);
                useConnectionStore
                  .getState()
                  .setVehicleStatus(mapHealthToVehicleStatus(msg.telemetry.data_health.status));
              }
              const conn = useConnectionStore.getState();
              conn.setDataSource(normalizeTelemetrySource(msg.telemetry.data_source));
              if (msg.telemetry.vehicle_source) conn.setVehicleSource(msg.telemetry.vehicle_source);
              if (msg.telemetry.connection_stage) conn.setConnectionStage(msg.telemetry.connection_stage);
              conn.setIdentityInfo({
                expectedSystemId: msg.telemetry.expected_system_id ?? 1,
                expectedComponentId: msg.telemetry.expected_component_id ?? 1,
                observedSystemId: msg.telemetry.observed_system_id ?? null,
                observedComponentId: msg.telemetry.observed_component_id ?? null,
                observedEndpoint: msg.telemetry.observed_endpoint ?? null,
                identityMismatch: Boolean(msg.telemetry.identity_mismatch),
                mismatchReason: msg.telemetry.mismatch_reason ?? null,
              });
              conn.setMockGnssActive(Boolean(msg.telemetry.mock_gnss_active));
              useTelemetryStore.getState().setTelemetry(msg.telemetry);
              // Record flight trail breadcrumb point from verified GPS
              const lat = msg.telemetry.gps?.latitude ?? msg.telemetry.position?.latitude;
              const lon = msg.telemetry.gps?.longitude ?? msg.telemetry.position?.longitude;
              const isValidGps = msg.telemetry.gps?.valid !== false;
              if (lat !== null && lat !== undefined && lon !== null && lon !== undefined && isValidGps) {
                useMissionStore.getState().addBreadcrumb({ lat, lon });
              }
              if (msg.telemetry.home && msg.telemetry.home.is_set && msg.telemetry.home.latitude !== null && msg.telemetry.home.longitude !== null) {
                useMissionStore.getState().setHomePosition({
                  lat: msg.telemetry.home.latitude,
                  lon: msg.telemetry.home.longitude,
                  alt_m: msg.telemetry.home.altitude_m || 0,
                });
              }
              if (msg.telemetry.mission_progress) {
                useMissionStore.getState().setMissionProgress(msg.telemetry.mission_progress);
                if (msg.telemetry.mission_progress.current_seq !== null && msg.telemetry.mission_progress.current_seq !== undefined) {
                  useMissionStore.getState().setCurrentWaypointIndex(msg.telemetry.mission_progress.current_seq);
                }
              }
            }
            if (msg.mission_id) {
              useMissionStore.getState().setActiveMissionId(msg.mission_id);
            }
          } else if (msg.type === 'MISSION_UPLOAD_STATUS') {
            const statusMap: Record<string, 'NOT_UPLOADED' | 'UPLOADING' | 'UPLOAD_SUCCESSFUL' | 'UPLOAD_FAILED' | 'ACKNOWLEDGED'> = {
              'NOT_UPLOADED': 'NOT_UPLOADED',
              'UPLOAD_STARTED': 'UPLOADING',
              'UPLOADING': 'UPLOADING',
              'IN_PROGRESS': 'UPLOADING',
              'COMPLETED': 'UPLOAD_SUCCESSFUL',
              'UPLOAD_FAILED': 'UPLOAD_FAILED',
              'FAILED': 'UPLOAD_FAILED',
              'ACKNOWLEDGED': 'ACKNOWLEDGED',
            };
            const mappedStatus = statusMap[msg.status] || 'UPLOADING';
            const detailText = msg.message || msg.detail || '';
            useMissionStore.getState().setUploadStatus(mappedStatus, detailText);
            useAlertStore.getState().addAlert({
              type: msg.status === 'FAILED' || msg.status === 'UPLOAD_FAILED' ? 'WARNING' : 'INFO',
              title: `MISSION UPLOAD ${msg.status}`,
              message: detailText || `Upload state: ${msg.status}`,
            });
          } else if (msg.type === 'SESSION_RESET') {
            const conn = useConnectionStore.getState();
            useTelemetryStore.getState().resetTelemetry();
            if (msg.telemetry) {
              useTelemetryStore.getState().setTelemetry(msg.telemetry);
              if (msg.telemetry.data_health) {
                useDataHealthStore.getState().setHealth(msg.telemetry.data_health);
              }
              if (msg.telemetry.vehicle_source) conn.setVehicleSource(msg.telemetry.vehicle_source);
              if (msg.telemetry.connection_stage) conn.setConnectionStage(msg.telemetry.connection_stage);
              conn.setIdentityInfo({
                expectedSystemId: msg.telemetry.expected_system_id ?? 1,
                expectedComponentId: msg.telemetry.expected_component_id ?? 1,
                observedSystemId: null,
                observedComponentId: null,
                observedEndpoint: null,
                identityMismatch: false,
                mismatchReason: null,
              });
            }
            conn.setVehicleStatus('DISCONNECTED');
            conn.setDataSource('UNKNOWN');
            useMissionStore.getState().clearFlightTrail();
            useMissionStore.getState().setUploadStatus('NOT_UPLOADED', msg.reason || '');
            useMissionStore.getState().setMissionProgress(null);
            useMissionStore.getState().setCurrentWaypointIndex(0);
          } else if (msg.type === 'HOME_POSITION') {
            if (msg.latitude !== undefined && msg.longitude !== undefined) {
              useMissionStore.getState().setHomePosition({
                lat: msg.latitude,
                lon: msg.longitude,
                alt_m: msg.altitude_m || 0,
              });
            }
          } else if (msg.type === 'MISSION_CURRENT') {
            if (msg.seq !== undefined && msg.seq !== null) {
              useMissionStore.getState().setCurrentWaypointIndex(msg.seq);
            }
          } else if (msg.type === 'MISSION_ITEM_REACHED') {
            if (msg.seq !== undefined && msg.seq !== null) {
              useAlertStore.getState().addAlert({
                type: 'INFO',
                title: `WAYPOINT WP${msg.seq} REACHED`,
                message: `Drone reached target mission waypoint #${msg.seq}.`,
              });
            }
          } else if (msg.type === 'MISSION_RESET') {
            if (msg.mission_id) {
              useMissionStore.getState().resetMissionRuntimeState(msg.mission_id);
              useTelemetryStore.getState().resetTelemetry();
              useAlertStore.getState().addAlert({
                type: 'INFO',
                title: 'NEW MISSION INITIALIZED',
                message: `Clean mission session: ${msg.mission_id}. Layers and flight path reset.`,
              });
            }
          } else if (msg.type === 'HEALTH_UPDATE') {
            const conn = useConnectionStore.getState();
            if (msg.data_health) {
              useDataHealthStore.getState().setHealth(msg.data_health);
              conn.setVehicleStatus(mapHealthToVehicleStatus(msg.data_health.status));
            }
            if (msg.data_source !== undefined) {
              conn.setDataSource(normalizeTelemetrySource(msg.data_source));
            }
            if (msg.vehicle_source) conn.setVehicleSource(msg.vehicle_source);
            if (msg.connection_stage) conn.setConnectionStage(msg.connection_stage);
            if (msg.expected_system_id !== undefined || msg.identity_mismatch !== undefined) {
              conn.setIdentityInfo({
                expectedSystemId: msg.expected_system_id ?? conn.expectedSystemId,
                expectedComponentId: msg.expected_component_id ?? conn.expectedComponentId,
                observedSystemId: msg.observed_system_id ?? null,
                observedComponentId: msg.observed_component_id ?? null,
                observedEndpoint: msg.observed_endpoint ?? null,
                identityMismatch: Boolean(msg.identity_mismatch),
                mismatchReason: msg.mismatch_reason ?? null,
              });
            }
            if (msg.mock_gnss_active !== undefined) {
              conn.setMockGnssActive(Boolean(msg.mock_gnss_active));
            }
          } else if (msg.type === 'REPLAY_STATUS') {
            if (msg.replay?.is_replaying) {
              useConnectionStore.getState().setDataSource('REPLAY');
            } else if (useConnectionStore.getState().dataSource === 'REPLAY') {
              useConnectionStore.getState().setDataSource('UNKNOWN');
            }
          } else if (msg.type === 'GAP_EVENT') {
            const status = msg.status;
            const seq = msg.sequence;
            if (status === 'RECOVERED') {
              useAlertStore.getState().addAlert({
                type: 'RECOVERY',
                title: `PACKET #${seq} RECOVERED`,
                message: `Sequence #${seq} recovered and validated into local database.`,
              });
            } else if (status === 'RECOVERING' || status === 'MISSING') {
              useAlertStore.getState().addAlert({
                type: 'GAP',
                title: `PACKET GAP DETECTED: #${seq}`,
                message: `Expected packet sequence #${seq} missing. Requesting retransmission.`,
              });
            } else if (status === 'UNRECOVERED') {
              useAlertStore.getState().addAlert({
                type: 'WARNING',
                title: `PACKET #${seq} UNRECOVERED`,
                message: `Recovery timeout exceeded for sequence #${seq}. Marked unrecoverable.`,
              });
            }
          } else if (msg.type === 'RECOVERY_ALERT') {
            useAlertStore.getState().addAlert({
              type: 'GAP',
              title: 'RECOVERY IN PROGRESS',
              message: `Requested retransmission for packets: ${msg.missing_sequences?.join(', ')}`,
            });
          } else if (msg.type === 'COMMAND_STATUS') {
            const label = msg.outcome_label || msg.status;
            useAlertStore.getState().addAlert({
              type: label === 'Rejected' || label === 'Send failed' || msg.status === 'FAILED' ? 'WARNING' : 'INFO',
              title: `COMMAND: ${msg.command_name || 'CMD'} (${label})`,
              message: msg.effect_summary || `Status: ${label} (CMD ID: ${msg.command_id || '--'})`,
            });
          } else if (msg.type === 'SYSTEM_EVENT') {
            if (msg.event_type === 'BATTERY_LOW' || msg.event_type === 'BATTERY_CRITICAL') {
              useAlertStore.getState().addAlert({
                type: 'WARNING',
                title: msg.event_type === 'BATTERY_CRITICAL' ? 'GCS: BATTERY CRITICAL' : 'GCS: BATTERY LOW',
                message: `Observed battery threshold (${msg.payload?.percentage}%). Check aircraft mode for reported flight action.`,
              });
            } else if (msg.event_type === 'COMMUNICATION_LOST') {
              useAlertStore.getState().addAlert({
                type: 'WARNING',
                title: 'VEHICLE LINK LOST',
                message: 'No vehicle telemetry packets received within disconnect timeout. Current aircraft action: Unknown.',
              });
            } else if (msg.event_type === 'VEHICLE_STATUSTEXT' && msg.payload?.text) {
              const sev = msg.payload?.severity;
              useAlertStore.getState().addAlert({
                type: sev !== undefined && sev <= 4 ? 'WARNING' : 'INFO',
                title: 'VEHICLE STATUS',
                message: msg.payload.text,
              });
            }
          } else if (msg.type === 'WAYPOINTS_UPDATED') {
            if (msg.waypoints) {
              useMissionStore.getState().setWaypoints(msg.waypoints);
            }
            if (msg.geofence) {
              useMissionStore.getState().setGeofence(msg.geofence);
            }
            if (msg.no_fly_zones) {
              useMissionStore.getState().setNoFlyZones(msg.no_fly_zones);
            }
          }
        } catch (e) {
          console.error('Failed to parse WebSocket packet:', e);
        }
      };

      this.socket.onerror = (error) => {
        console.warn('WebSocket error encountered:', error);
      };

      this.socket.onclose = () => {
        useConnectionStore.getState().setWsConnected(false);
        if (this.pingInterval) clearInterval(this.pingInterval);
        this.socket = null;

        if (!this.isIntentionallyClosed) {
          this.consecutiveFailures += 1;
          useConnectionStore.getState().incrementReconnect();
          useConnectionStore.getState().setWsStatus('DISCONNECTED');
          this.scheduleReconnect();
        }
      };
    } catch (err) {
      console.warn('WebSocket initial connection failed:', err);
      this.consecutiveFailures += 1;
      useConnectionStore.getState().setWsStatus('DISCONNECTED');
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);

    // Exponential backoff with jitter (1.5s -> 3s -> 6s -> 12s -> 15s max)
    const jitter = Math.floor(Math.random() * 400);
    const calculatedDelay = Math.min(
      Math.round(this.retryDelayMs * 1.8 + jitter),
      this.maxRetryDelayMs
    );
    this.retryDelayMs = calculatedDelay;

    this.reconnectTimer = window.setTimeout(() => {
      if (!this.isIntentionallyClosed) {
        this.connect(true);
      }
    }, calculatedDelay);
  }

  public disconnect(): void {
    this.isIntentionallyClosed = true;
    this.consecutiveFailures = 0;
    this.retryDelayMs = this.initialRetryDelayMs;
    useConnectionStore.getState().setWsStatus('DISCONNECTING');

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }

    if (this.socket) {
      try {
        this.socket.close(1000, 'User requested disconnect');
      } catch (e) {
        console.warn('Error during socket close:', e);
      }
      this.socket = null;
    }

    useConnectionStore.getState().setWsConnected(false);
    useConnectionStore.getState().setWsStatus('DISCONNECTED');
    useConnectionStore.getState().setVehicleStatus('DISCONNECTED');
    useConnectionStore.getState().setDataSource('UNKNOWN');

    // Cleanly reset packet age & transport latency metrics upon manual WS disconnect
    useDataHealthStore.getState().updateHealth({
      status: 'DISCONNECTED',
      transport_latency_ms: null,
      latency_ms: null,
      last_packet_age_ms: null,
    });

    useAlertStore.getState().addAlert({
      type: 'INFO',
      title: 'BROWSER WS DISCONNECTED',
      message: 'Browser WebSocket stream stopped by operator (does not stop simulator or vehicle).',
    });
  }

  public async toggle(): Promise<void> {
    const wsStatus = useConnectionStore.getState().wsStatus;
    const isWsActive =
      wsStatus === 'CONNECTED' ||
      wsStatus === 'CONNECTING' ||
      wsStatus === 'RECONNECTING';

    if (isWsActive) {
      this.disconnect();
    } else {
      this.connect(false);
    }
  }
}

export const wsClient = new TelemetryWebSocketClient();
