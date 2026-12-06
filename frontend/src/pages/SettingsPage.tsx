import React, { useEffect, useState } from 'react';
import {
  Sliders,
  Save,
  CheckCircle2,
  AlertCircle,
  Info,
  RefreshCw,
  Wifi,
  WifiOff,
  Server,
} from 'lucide-react';
import type { NetworkConfig, VehicleSource } from '../types/telemetry';
import {
  fetchNetworkConfig,
  resetConnectionSession,
  updateNetworkConfig,
} from '../services/apiService';
import { useAlertStore } from '../stores/useAlertStore';
import { useConnectionStore } from '../stores/useConnectionStore';
import { useDataHealthStore } from '../stores/useDataHealthStore';

const DEFAULT_FALLBACK_CONFIG: NetworkConfig = {
  gcs_ip: '192.168.50.20',
  gcs_bind_host: '0.0.0.0',
  drone_ip: '192.168.50.10',
  drone_port: 14550,
  subnet_mask: '255.255.255.0',
  telemetry_port: 14550,
  telemetry_transport: 'UDP',
  websocket_host: '127.0.0.1',
  websocket_port: 8080,
  vehicle_source: 'LOCAL_SIMULATOR',
  operation_mode: 'SIMULATOR',
  drone_id: 'VEGAPilot-01',
  expected_system_id: 1,
  expected_component_id: 1,
  telemetry_rate_hz: 10.0,
  telemetry_message_mix: 'FULL',
  json_recovery_enabled: true,
  supported_interfaces: [
    {
      id: 'UDP',
      label: 'UDP Bridge / Socket',
      available: true,
      description: 'Generic UDP endpoint for direct network or external LoRa-to-UDP bridge.',
    },
  ],
  unavailable_interfaces_note:
    'Serial/COM is hidden because no documented LoRa module serial framing/port spec or pyserial adapter exists in this build.',
  stale_threshold_degraded_ms: 1000,
  stale_threshold_stale_ms: 3000,
  disconnected_timeout_ms: 10000,
  is_configured: false,
};

const VEHICLE_SOURCE_OPTIONS: Array<{
  id: VehicleSource;
  label: string;
  desc: string;
}> = [
  {
    id: 'LOCAL_SIMULATOR',
    label: 'Local Simulator',
    desc: 'Managed in-process loopback simulator for offline rehearsal',
  },
  {
    id: 'REMOTE_SIMULATOR',
    label: 'Remote Simulator',
    desc: 'Computer B simulator runner over LoRa/UDP bridge (tagged REMOTE SIMULATOR)',
  },
  {
    id: 'REAL_ARIES',
    label: 'Real ARIES Aircraft',
    desc: 'ARIES v3 hardware profile & Autonomous mission workflow (disables simulator, replay, and mock GNSS)',
  },
];

const CONNECTION_STEPS = [
  { key: 'LISTENING', label: 'Listening' },
  { key: 'WAITING_FOR_HEARTBEAT', label: 'Waiting for MAVLink heartbeat' },
  { key: 'VEHICLE_DETECTED', label: 'Vehicle detected' },
  { key: 'RECEIVING_TELEMETRY', label: 'Receiving telemetry' },
] as const;

function getStepIndex(stage: string): number {
  switch (stage) {
    case 'LISTENING':
      return 0;
    case 'WAITING_FOR_HEARTBEAT':
      return 1;
    case 'VEHICLE_DETECTED':
      return 2;
    case 'RECEIVING_TELEMETRY':
    case 'STALE':
    case 'LINK_LOST':
      return 3;
    default:
      return -1;
  }
}

export const SettingsPage: React.FC = () => {
  const [config, setConfig] = useState<NetworkConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [success, setSuccess] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isOfflineFallback, setIsOfflineFallback] = useState(false);
  const { addAlert } = useAlertStore();
  const {
    isWsConnected,
    wsStatus,
    vehicleStatus,
    connectionStage,
    vehicleSource: liveVehicleSource,
    dataSource,
    expectedSystemId,
    expectedComponentId,
    observedSystemId,
    observedComponentId,
    observedEndpoint,
    identityMismatch,
    mismatchReason,
  } = useConnectionStore();
  const { health } = useDataHealthStore();

  useEffect(() => {
    void loadConfig();
  }, [liveVehicleSource]);

  const loadConfig = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await fetchNetworkConfig();
      setConfig(data);
      setIsOfflineFallback(false);
    } catch (e: any) {
      const msg = e.message || 'Failed to load network config. Backend unreachable';
      setErrorMsg(msg);
      // Do not leave config as null if we already have one
    } finally {
      setLoading(false);
    }
  };

  const handleUseOfflineDefaults = () => {
    setConfig({ ...DEFAULT_FALLBACK_CONFIG });
    setIsOfflineFallback(true);
    setErrorMsg(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config) return;

    try {
      setSaving(true);
      setErrorMsg(null);
      setSuccess(false);

      const selectedSource: VehicleSource = config.vehicle_source || 'LOCAL_SIMULATOR';
      const derivedMode = selectedSource === 'REAL_ARIES' ? 'HARDWARE' : 'SIMULATOR';
      const connStore = useConnectionStore.getState();
      connStore.setSourceSwitchPending(selectedSource, `Applying ${selectedSource} on backend...`);

      const res = await updateNetworkConfig({
        gcs_ip: config.gcs_ip,
        gcs_bind_host: config.gcs_bind_host,
        drone_ip: config.drone_ip,
        drone_port: Number(config.drone_port ?? 14550),
        subnet_mask: config.subnet_mask,
        telemetry_port: Number(config.telemetry_port),
        telemetry_transport: config.telemetry_transport || 'UDP',
        vehicle_source: selectedSource,
        operation_mode: derivedMode,
        drone_id: config.drone_id,
        expected_system_id: Number(config.expected_system_id ?? 1),
        expected_component_id: Number(config.expected_component_id ?? 1),
        telemetry_rate_hz: Number(config.telemetry_rate_hz ?? 10),
        telemetry_message_mix: config.telemetry_message_mix || 'FULL',
        json_recovery_enabled: selectedSource === 'REAL_ARIES' ? false : Boolean(config.json_recovery_enabled ?? true),
        stale_threshold_degraded_ms: Number(config.stale_threshold_degraded_ms),
        stale_threshold_stale_ms: Number(config.stale_threshold_stale_ms),
        disconnected_timeout_ms: Number(config.disconnected_timeout_ms),
      });

      setSuccess(true);
      setIsOfflineFallback(false);
      connStore.setSourceSwitchSuccess(
        res?.config?.vehicle_source || selectedSource,
        res?.config?.operation_mode || derivedMode,
        'Profile confirmed by backend; waiting passively for MAVLink heartbeat.'
      );
      addAlert({
        type: 'INFO',
        title: 'CONNECTION PROFILE SAVED',
        message: `Source: ${selectedSource} • Bind ${config.gcs_bind_host}:${config.telemetry_port} • Target ${config.drone_ip}:${config.drone_port ?? 14550}. Waiting passively for vehicle heartbeat.`,
      });
      setTimeout(() => setSuccess(false), 3000);
    } catch (err: any) {
      const msg = err.message || 'Failed to update configuration on backend';
      useConnectionStore.getState().setSourceSwitchError(msg);
      setErrorMsg(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleResetSession = async () => {
    try {
      setResetting(true);
      await resetConnectionSession();
      addAlert({
        type: 'INFO',
        title: 'SESSION STATE CLEARED',
        message: 'Cleared cached vehicle readiness, telemetry, and mission acceptance.',
      });
      await loadConfig();
    } catch (err: any) {
      setErrorMsg(err.message || 'Failed to reset session');
    } finally {
      setResetting(false);
    }
  };

  // 1. Loading State (active fetch in progress)
  if (loading) {
    return (
      <div className="max-w-2xl mx-auto my-12 bg-slate-900 border border-slate-800 p-8 rounded-xl text-center font-mono space-y-4 shadow-xl">
        <div className="w-10 h-10 rounded-full bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center mx-auto text-cyan-400">
          <RefreshCw className="w-5 h-5 animate-spin text-cyan-400" />
        </div>
        <div>
          <h3 className="text-sm font-bold text-slate-200 uppercase tracking-wider">
            Loading Network Configuration...
          </h3>
          <p className="text-xs text-slate-400 mt-1">
            Querying GCS backend endpoint at <code className="text-cyan-400">/api/config/network</code>
          </p>
        </div>
        <div className="text-[11px] text-slate-500">
          Timeout set to 6 seconds • Reconnects automatically
        </div>
      </div>
    );
  }

  // 2. Error State when No Config could be loaded
  if (!config) {
    return (
      <div className="max-w-2xl mx-auto my-8 space-y-4 font-mono">
        <div className="bg-rose-950/40 border border-rose-500/40 rounded-xl p-6 text-center space-y-4 shadow-2xl backdrop-blur-md">
          <div className="w-12 h-12 rounded-full bg-rose-500/20 border border-rose-500/40 flex items-center justify-center mx-auto text-rose-400 shadow-[0_0_12px_rgba(244,63,94,0.3)]">
            <WifiOff className="w-6 h-6 text-rose-400" />
          </div>

          <div>
            <h3 className="text-sm font-black text-rose-200 uppercase tracking-wider">
              Failed to Load Network Configuration
            </h3>
            <p className="text-xs text-rose-300/90 mt-1.5 max-w-lg mx-auto leading-relaxed">
              {errorMsg || 'The backend GCS service on port 8080 is unreachable.'}
            </p>
          </div>

          <div className="p-3 rounded-lg bg-slate-950/80 border border-slate-800 text-[11px] text-slate-400 text-left space-y-1">
            <div className="font-bold text-slate-300 flex items-center gap-1.5">
              <Server className="w-3.5 h-3.5 text-cyan-400" /> Diagnostic Details:
            </div>
            <div>• Target URL: <code className="text-cyan-300">http://localhost:5173/api/config/network</code></div>
            <div>• Vite Proxy: <code className="text-slate-300">/api ➔ http://127.0.0.1:8080</code></div>
            <div>• Probable Cause: Backend Python FastAPI server is currently offline or starting up.</div>
          </div>

          <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-3">
            <button
              type="button"
              onClick={loadConfig}
              className="w-full sm:w-auto px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-slate-950 font-bold text-xs flex items-center justify-center gap-2 transition shadow-md cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Retry Connection
            </button>
            <button
              type="button"
              onClick={handleUseOfflineDefaults}
              className="w-full sm:w-auto px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-bold text-xs flex items-center justify-center gap-2 transition cursor-pointer"
            >
              <Wifi className="w-3.5 h-3.5 text-emerald-400" /> Use Offline Defaults
            </button>
          </div>
        </div>
      </div>
    );
  }

  // 3. Normal Configuration Form
  return (
    <div className="max-w-3xl mx-auto space-y-5 font-mono">
      {/* Top Banner */}
      <div className="bg-slate-900 border border-slate-800 p-4 rounded-xl flex items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-black text-slate-100 flex items-center gap-2 uppercase tracking-wider">
            <Sliders className="w-5 h-5 text-cyan-400" />
            Network &amp; Transport Configuration
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Configure offline private Wi-Fi network parameters, port bindings, and telemetry transport.
          </p>
        </div>
        <button
          type="button"
          onClick={loadConfig}
          disabled={loading}
          className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 text-xs flex items-center gap-1.5 transition shrink-0"
          title="Reload network status from backend"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Reload
        </button>
      </div>

      {/* Offline Fallback Warning Banner if applicable */}
      {isOfflineFallback && (
        <div className="p-3.5 rounded-xl border border-amber-500/40 bg-amber-950/30 flex items-start justify-between gap-3 text-xs text-amber-300 shadow-lg">
          <div className="flex items-start gap-2.5">
            <WifiOff className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold text-amber-200">OFFLINE FALLBACK MODE ACTIVE</div>
              <div className="text-[11px] text-amber-300/80 mt-0.5 leading-relaxed">
                Displaying standard NIDAR MVP default network parameters. Backend is unreachable on port 8080. You can inspect or modify parameters locally.
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={loadConfig}
            className="px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/50 text-amber-200 font-bold text-[10px] shrink-0 transition"
          >
            Re-test Backend
          </button>
        </div>
      )}

      {/* Hardware & Link Disclaimer Alert */}
      <div className="p-3.5 rounded-xl border border-cyan-500/30 bg-cyan-950/20 flex items-start gap-3 text-xs text-cyan-300">
        <Info className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
        <div>
          <div className="font-bold">CONNECTION SETUP (PASSIVE — NEVER AUTO-STARTS SIMULATOR OR MISSION)</div>
          <div className="text-[11px] text-cyan-200/80 mt-0.5 leading-relaxed">
            Choose the Vehicle Source and Link Interface independently. Browser WebSocket ({isWsConnected ? 'ONLINE' : wsStatus}) is tracked separately from the aircraft link.
          </div>
        </div>
      </div>

      {/* Live Connection Progress Stepper & Identity Status */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-bold text-slate-200 uppercase tracking-wider">
            Vehicle Link Progress
          </div>
          <div className="flex items-center gap-2 text-[11px]">
            <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
              Browser WS: <strong>{isWsConnected ? 'ONLINE' : wsStatus}</strong>
            </span>
            <span className="px-2 py-0.5 rounded bg-slate-800 text-cyan-300 border border-slate-700">
              Source Profile: <strong>{liveVehicleSource}</strong>
            </span>
            <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-200 border border-slate-700">
              Link: <strong>{vehicleStatus}</strong>
            </span>
          </div>
        </div>

        {/* 4-Step Progress Bar */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
          {CONNECTION_STEPS.map((step, idx) => {
            const activeIdx = getStepIndex(connectionStage);
            const isCompleted = activeIdx > idx || (idx === 3 && connectionStage === 'RECEIVING_TELEMETRY');
            const isCurrent = activeIdx === idx && !isCompleted;
            return (
              <div
                key={step.key}
                className={`p-2 rounded-lg border text-[11px] flex items-center gap-2 ${
                  isCompleted
                    ? 'bg-emerald-950/30 border-emerald-500/40 text-emerald-300'
                    : isCurrent
                    ? 'bg-cyan-950/40 border-cyan-500/50 text-cyan-200'
                    : 'bg-slate-950/60 border-slate-800 text-slate-500'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    isCompleted ? 'bg-emerald-400' : isCurrent ? 'bg-cyan-400 animate-pulse' : 'bg-slate-700'
                  }`}
                />
                <span className="font-semibold">{step.label}</span>
              </div>
            );
          })}
        </div>

        {/* Expected vs Observed Vehicle Identity & Update Age */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-2 pt-1 text-[11px]">
          <div className="p-2 rounded bg-slate-950 border border-slate-800">
            <div className="text-slate-500 text-[10px] uppercase">Active Data Tag</div>
            <div className="text-slate-100 font-bold mt-0.5">
              {dataSource === 'REMOTE_SIMULATOR' ? 'REMOTE SIMULATOR' : dataSource}
            </div>
          </div>
          <div className="p-2 rounded bg-slate-950 border border-slate-800">
            <div className="text-slate-500 text-[10px] uppercase">Expected Sys / Comp ID</div>
            <div className="text-cyan-300 font-bold mt-0.5">
              {expectedSystemId} / {expectedComponentId}
            </div>
          </div>
          <div className="p-2 rounded bg-slate-950 border border-slate-800">
            <div className="text-slate-500 text-[10px] uppercase">Observed Sys / Comp / Endpoint</div>
            <div className="text-slate-200 font-bold mt-0.5">
              {observedSystemId ?? '--'} / {observedComponentId ?? '--'} {observedEndpoint ? `@ ${observedEndpoint}` : ''}
            </div>
          </div>
          <div className="p-2 rounded bg-slate-950 border border-slate-800">
            <div className="text-slate-500 text-[10px] uppercase">Last Update Age</div>
            <div className="text-slate-200 font-bold mt-0.5">
              {health.last_packet_age_ms !== null ? `${(health.last_packet_age_ms / 1000).toFixed(2)}s (${health.last_packet_age_ms} ms)` : '--'}
            </div>
          </div>
        </div>

        {identityMismatch && mismatchReason && (
          <div className="p-2.5 rounded-lg bg-rose-950/40 border border-rose-500/40 text-rose-300 text-[11px] flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span><strong>MISMATCH DETECTED:</strong> {mismatchReason}</span>
          </div>
        )}
      </div>

      {/* Settings Form */}
      <form onSubmit={handleSave} className="bg-slate-900 border border-slate-800 rounded-xl p-5 text-xs space-y-5 shadow-xl">
        {errorMsg && (
          <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
              <span>{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={loadConfig}
              className="text-[10px] font-bold underline hover:text-white"
            >
              Retry
            </button>
          </div>
        )}

        {success && (
          <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>Connection profile saved! Listening passively for matching MAVLink heartbeat.</span>
          </div>
        )}

        {/* Independent Choice 1: Vehicle Source */}
        <div className="space-y-2">
          <label className="block text-slate-300 uppercase text-[10px] font-bold tracking-wider">
            1. Vehicle Source Profile
          </label>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            {VEHICLE_SOURCE_OPTIONS.map((opt) => {
              const selected = (config.vehicle_source || 'LOCAL_SIMULATOR') === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    setConfig({
                      ...config,
                      vehicle_source: opt.id,
                      operation_mode: opt.id === 'REAL_ARIES' ? 'HARDWARE' : 'SIMULATOR',
                      json_recovery_enabled: opt.id === 'REAL_ARIES' ? false : (config.json_recovery_enabled ?? true),
                    })
                  }
                  className={`p-3 rounded-lg border text-left transition cursor-pointer ${
                    selected
                      ? 'bg-cyan-950/40 border-cyan-500 text-slate-100 shadow-sm'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-700'
                  }`}
                >
                  <div className="font-bold text-xs">{opt.label}</div>
                  <div className="text-[10px] text-slate-400 mt-1 leading-relaxed">{opt.desc}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Independent Choice 2: Link Interface (only working interfaces shown) */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-800">
          <div>
            <label className="block text-slate-400 uppercase text-[10px] mb-1 font-bold">
              2. Link Interface (Available in Build)
            </label>
            <select
              value={config.telemetry_transport || 'UDP'}
              onChange={(e) => setConfig({ ...config, telemetry_transport: e.target.value })}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-slate-100 focus:outline-none focus:border-cyan-500"
            >
              {(config.supported_interfaces || DEFAULT_FALLBACK_CONFIG.supported_interfaces || [])
                .filter((i) => i.available)
                .map((iface) => (
                  <option key={iface.id} value={iface.id}>
                    {iface.label}
                  </option>
                ))}
            </select>
            {config.unavailable_interfaces_note && (
              <div className="text-[10px] text-amber-300/80 mt-1">
                {config.unavailable_interfaces_note}
              </div>
            )}
          </div>

          <div>
            <label className="block text-slate-400 uppercase text-[10px] mb-1 font-bold">
              Vehicle Label (Drone ID)
            </label>
            <input
              type="text"
              value={config.drone_id || 'VEGAPilot-01'}
              onChange={(e) => setConfig({ ...config, drone_id: e.target.value })}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-slate-100 focus:outline-none focus:border-cyan-500"
              required
            />
          </div>
        </div>

        {/* Separate Local Bind Endpoint vs Configured Remote Destination */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-800">
          {/* Local Bind Host */}
          <div>
            <label className="block text-slate-400 uppercase text-[10px] mb-1 font-bold">
              Local GCS Bind Host
            </label>
            <input
              type="text"
              value={config.gcs_bind_host || '0.0.0.0'}
              onChange={(e) => setConfig({ ...config, gcs_bind_host: e.target.value })}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-slate-100 focus:outline-none focus:border-cyan-500"
              required
            />
          </div>

          {/* Local Bind Port */}
          <div>
            <label className="block text-slate-400 uppercase text-[10px] mb-1 font-bold">
              Local GCS Bind Port (Receive)
            </label>
            <input
              type="number"
              value={config.telemetry_port ?? 14550}
              onChange={(e) => setConfig({ ...config, telemetry_port: Number(e.target.value) })}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-slate-100 focus:outline-none focus:border-cyan-500"
              min="1024"
              max="65535"
              required
            />
          </div>

          {/* Remote Destination IP */}
          <div>
            <label className="block text-slate-400 uppercase text-[10px] mb-1 font-bold">
              Remote Destination / Bridge IP
            </label>
            <input
              type="text"
              value={config.drone_ip || ''}
              onChange={(e) => setConfig({ ...config, drone_ip: e.target.value })}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-slate-100 focus:outline-none focus:border-cyan-500"
              required
            />
          </div>

          {/* Remote Destination Port */}
          <div>
            <label className="block text-slate-400 uppercase text-[10px] mb-1 font-bold">
              Remote Destination / Bridge Port (Send)
            </label>
            <input
              type="number"
              value={config.drone_port ?? 14550}
              onChange={(e) => setConfig({ ...config, drone_port: Number(e.target.value) })}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-slate-100 focus:outline-none focus:border-cyan-500"
              min="1024"
              max="65535"
              required
            />
          </div>

          {/* Expected MAVLink System ID */}
          <div>
            <label className="block text-slate-400 uppercase text-[10px] mb-1 font-bold">
              Expected MAVLink System ID
            </label>
            <input
              type="number"
              value={config.expected_system_id ?? 1}
              onChange={(e) => setConfig({ ...config, expected_system_id: Number(e.target.value) })}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-slate-100 focus:outline-none focus:border-cyan-500"
              min="1"
              max="255"
              required
            />
          </div>

          {/* Expected MAVLink Component ID */}
          <div>
            <label className="block text-slate-400 uppercase text-[10px] mb-1 font-bold">
              Expected MAVLink Component ID
            </label>
            <input
              type="number"
              value={config.expected_component_id ?? 1}
              onChange={(e) => setConfig({ ...config, expected_component_id: Number(e.target.value) })}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-slate-100 focus:outline-none focus:border-cyan-500"
              min="1"
              max="255"
              required
            />
          </div>

          {/* GCS Static IP & Subnet */}
          <div>
            <label className="block text-slate-400 uppercase text-[10px] mb-1 font-bold">
              GCS Adapter IP (Reference)
            </label>
            <input
              type="text"
              value={config.gcs_ip || ''}
              onChange={(e) => setConfig({ ...config, gcs_ip: e.target.value })}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-slate-100 focus:outline-none focus:border-cyan-500"
              required
            />
          </div>

          <div>
            <label className="block text-slate-400 uppercase text-[10px] mb-1 font-bold">
              Subnet Mask
            </label>
            <input
              type="text"
              value={config.subnet_mask || ''}
              onChange={(e) => setConfig({ ...config, subnet_mask: e.target.value })}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-slate-100 focus:outline-none focus:border-cyan-500"
              required
            />
          </div>
        </div>

        {/* Link Rate, Message Mix & Protocol Framing */}
        <div className="pt-3 border-t border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-bold text-slate-300 text-[11px] uppercase tracking-wider">
              Link Rate &amp; Framing (Configured Only — Not LoRa-Tested Until Measured)
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-slate-400 text-[10px] mb-1 font-bold">Target Telemetry Rate (Hz)</label>
              <input
                type="number"
                step="0.5"
                min="0.5"
                max="50"
                value={config.telemetry_rate_hz ?? 10}
                onChange={(e) => setConfig({ ...config, telemetry_rate_hz: Number(e.target.value) })}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>
            <div>
              <label className="block text-slate-400 text-[10px] mb-1 font-bold">Message Mix Profile</label>
              <select
                value={config.telemetry_message_mix || 'FULL'}
                onChange={(e) =>
                  setConfig({ ...config, telemetry_message_mix: e.target.value as 'FULL' | 'LORA_COMPACT' })
                }
                className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-slate-100 focus:outline-none focus:border-cyan-500"
              >
                <option value="FULL">FULL (All core MAVLink frames every tick)</option>
                <option value="LORA_COMPACT">LORA_COMPACT (Decimated rate/mix)</option>
              </select>
            </div>
            <div className="flex items-end">
              <label className="flex items-center gap-2 p-2 rounded-lg bg-slate-950 border border-slate-800 w-full cursor-pointer">
                <input
                  type="checkbox"
                  disabled={(config.vehicle_source || 'LOCAL_SIMULATOR') === 'REAL_ARIES'}
                  checked={
                    (config.vehicle_source || 'LOCAL_SIMULATOR') === 'REAL_ARIES'
                      ? false
                      : Boolean(config.json_recovery_enabled ?? true)
                  }
                  onChange={(e) => setConfig({ ...config, json_recovery_enabled: e.target.checked })}
                />
                <span className="text-[11px] text-slate-300">
                  JSON Recovery {(config.vehicle_source || 'LOCAL_SIMULATOR') === 'REAL_ARIES' ? '(Off in ARIES)' : ''}
                </span>
              </label>
            </div>
          </div>
        </div>

        {/* Staleness Thresholds */}
        <div className="pt-3 border-t border-slate-800 space-y-3">
          <div className="font-bold text-slate-300 text-[11px] uppercase tracking-wider">
            Staleness &amp; Disconnect Thresholds (Milliseconds)
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-slate-400 text-[10px] mb-1 font-bold">Degraded Threshold</label>
              <input
                type="number"
                value={config.stale_threshold_degraded_ms ?? 1000}
                onChange={(e) =>
                  setConfig({ ...config, stale_threshold_degraded_ms: Number(e.target.value) })
                }
                className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>
            <div>
              <label className="block text-slate-400 text-[10px] mb-1 font-bold">Stale Threshold</label>
              <input
                type="number"
                value={config.stale_threshold_stale_ms ?? 3000}
                onChange={(e) =>
                  setConfig({ ...config, stale_threshold_stale_ms: Number(e.target.value) })
                }
                className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>
            <div>
              <label className="block text-slate-400 text-[10px] mb-1 font-bold">Disconnect Timeout</label>
              <input
                type="number"
                value={config.disconnected_timeout_ms ?? 10000}
                onChange={(e) =>
                  setConfig({ ...config, disconnected_timeout_ms: Number(e.target.value) })
                }
                className="w-full bg-slate-950 border border-slate-800 rounded-lg p-2 text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>
          </div>
        </div>

        <div className="flex justify-end pt-3 gap-3">
          <button
            type="button"
            onClick={handleResetSession}
            disabled={resetting}
            className="px-4 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 border border-slate-700 font-bold flex items-center gap-1.5 transition cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${resetting ? 'animate-spin' : ''}`} />
            {resetting ? 'Clearing...' : 'Reset Session State'}
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-5 py-2.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 text-slate-950 font-bold flex items-center gap-1.5 transition shadow-lg cursor-pointer"
          >
            <Save className="w-4 h-4" /> {saving ? 'Saving...' : 'Save & Apply Connection'}
          </button>
        </div>
      </form>
    </div>
  );
};

export default SettingsPage;
