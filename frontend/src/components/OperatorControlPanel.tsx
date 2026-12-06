import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Send,
  Shield,
  Anchor,
  AlertOctagon,
  RefreshCw,
  CheckCircle2,
  XCircle,
  Clock,
  Play,
  Square,
  Upload,
  ChevronDown,
  Activity,
} from 'lucide-react';
import {
  sendCommand,
  fetchCommandHistory,
  fetchSimulatorStatus,
  startSimulator,
  stopSimulator,
  startMissionRehearsal,
  uploadRemoteRehearsalRoute,
  startRemoteRehearsal,
} from '../services/apiService';
import { useTelemetryStore } from '../stores/useTelemetryStore';
import { useAlertStore } from '../stores/useAlertStore';
import { useConnectionStore } from '../stores/useConnectionStore';
import { useDataHealthStore } from '../stores/useDataHealthStore';
import { useMissionStore } from '../stores/useMissionStore';
import type { CommandLogItem, CommandOutcomeLabel } from '../types/telemetry';
import { evaluateCommandContext, resolveCommandOutcomeLabel } from '../utils/commandControl';
import { getVehicleSourceLabel } from '../utils/connectionHeader';

export const OperatorControlPanel: React.FC = () => {
  const { telemetry } = useTelemetryStore();
  const { addAlert } = useAlertStore();
  const {
    vehicleSource,
    sourceSwitchStatus,
    dataSource,
    vehicleStatus,
    connectionStage,
    identityMismatch,
    mismatchReason,
    expectedSystemId,
    expectedComponentId,
  } = useConnectionStore();
  const { health } = useDataHealthStore();
  const { waypoints, uploadStatus, setUploadStatus } = useMissionStore();

  const [history, setHistory] = useState<CommandLogItem[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [simulatorActive, setSimulatorActive] = useState(false);
  const [simFeedback, setSimFeedback] = useState<string | null>(null);

  const historyToggleRef = useRef<HTMLButtonElement | null>(null);
  const historyPanelRef = useRef<HTMLDivElement | null>(null);
  const cancelConfirmBtnRef = useRef<HTMLButtonElement | null>(null);

  // Safety Confirmation Modal state
  const [confirmDialog, setConfirmDialog] = useState<{
    isOpen: boolean;
    command: string;
    title: string;
    description: string;
    isDangerous: boolean;
    requiresSharedAbortNotice?: boolean;
  }>({
    isOpen: false,
    command: '',
    title: '',
    description: '',
    isDangerous: false,
  });

  const loadHistory = useCallback(async () => {
    try {
      setLoadingHistory(true);
      const data = await fetchCommandHistory();
      setHistory(Array.isArray(data) ? data : []);
    } catch (e) {
      console.error(e);
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  const loadSimStatus = useCallback(async () => {
    try {
      const s = await fetchSimulatorStatus();
      setSimulatorActive(Boolean(s?.is_active));
    } catch {
      // keep existing
    }
  }, []);

  useEffect(() => {
    void loadHistory();
    void loadSimStatus();
    const interval = window.setInterval(() => {
      void loadHistory();
      void loadSimStatus();
    }, 2500);
    return () => window.clearInterval(interval);
  }, [loadHistory, loadSimStatus]);

  // Isolate visible command history immediately on vehicle source switches
  useEffect(() => {
    setHistory([]);
    setSimFeedback(null);
    void loadHistory();
    void loadSimStatus();
  }, [vehicleSource, telemetry.session_epoch, loadHistory, loadSimStatus]);

  // Modal focus management (focus safe Cancel button so accidental Enter/Space cannot fire a command)
  useEffect(() => {
    if (confirmDialog.isOpen) {
      window.requestAnimationFrame(() => cancelConfirmBtnRef.current?.focus());
    }
  }, [confirmDialog.isOpen]);

  // Escape closes confirmation modal cleanly and closes expanded history returning focus to trigger
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (confirmDialog.isOpen) {
        e.stopPropagation();
        setConfirmDialog((prev) => ({ ...prev, isOpen: false }));
      } else if (historyExpanded && historyPanelRef.current?.contains(document.activeElement)) {
        e.stopPropagation();
        setHistoryExpanded(false);
        historyToggleRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [confirmDialog.isOpen, historyExpanded]);

  const ctx = evaluateCommandContext({
    vehicleSource,
    dataSource,
    vehicleStatus,
    connectionStage,
    sourceSwitchPending: sourceSwitchStatus === 'PENDING',
    identityMismatch,
    mismatchReason,
    telemetry,
    health,
    waypoints,
    uploadStatus,
    simulatorActive,
  });

  const openConfirmation = (command: string) => {
    if (command === 'ARM') {
      setConfirmDialog({
        isOpen: true,
        command: 'ARM',
        title: 'CONFIRM VEHICLE ARM COMMAND',
        description:
          'Dispatches MAV_CMD_COMPONENT_ARM_DISARM (param1=1). Actual motor arming depends on link delivery and autopilot pre-arm checks.',
        isDangerous: true,
      });
    } else if (command === 'DISARM') {
      setConfirmDialog({
        isOpen: true,
        command: 'DISARM',
        title: 'CONFIRM VEHICLE DISARM COMMAND',
        description:
          'Dispatches MAV_CMD_COMPONENT_ARM_DISARM (param1=0). Autopilot firmware determines whether disarm is accepted.',
        isDangerous: true,
      });
    } else if (command === 'RTH') {
      setConfirmDialog({
        isOpen: true,
        command: 'RTH',
        title: 'DISPATCH RETURN TO LAUNCH (RTL)',
        description:
          'Dispatches MAV_CMD_NAV_RETURN_TO_LAUNCH (CMD 20). Actual trajectory and RTL altitude depend on autopilot firmware configuration.',
        isDangerous: false,
      });
    } else if (command === 'ABORT') {
      setConfirmDialog({
        isOpen: true,
        command: 'ABORT',
        title: 'DISPATCH ABORT (CURRENTLY MAPS TO MAV_CMD_NAV_LAND)',
        description:
          'RED FLAG: ABORT currently sends MAV_CMD_NAV_LAND (CMD 21) — shared with LAND — pending firmware-team contract. This does NOT guarantee an independent mission abort or motor cutoff; verify COMMAND_ACK and follow-up telemetry.',
        isDangerous: true,
        requiresSharedAbortNotice: true,
      });
    } else if (command === 'LAND') {
      setConfirmDialog({
        isOpen: true,
        command: 'LAND',
        title: 'DISPATCH LAND COMMAND (MAV_CMD_NAV_LAND)',
        description:
          'Dispatches MAV_CMD_NAV_LAND (CMD 21) to descend and land at the current position. Note: ABORT currently shares this same CMD 21 mapping pending firmware-team contract.',
        isDangerous: true,
        requiresSharedAbortNotice: true,
      });
    } else if (command === 'MISSION_START') {
      setConfirmDialog({
        isOpen: true,
        command: 'MISSION_START',
        title: 'CONFIRM AUTONOMOUS MISSION START',
        description:
          'Dispatches MAV_CMD_MISSION_START (CMD 300) to execute the accepted onboard waypoint plan. Routine manual flight actions will be locked while AUTO mission executes.',
        isDangerous: true,
      });
    } else if (command === 'CRUISE') {
      setConfirmDialog({
        isOpen: true,
        command: 'CRUISE',
        title: 'DISPATCH SPEED CHANGE (15 m/s)',
        description: 'Dispatches MAV_CMD_DO_CHANGE_SPEED (param1=15.0). Actual speed change depends on autopilot mode and firmware.',
        isDangerous: false,
      });
    } else if (command === 'LOITER') {
      setConfirmDialog({
        isOpen: true,
        command: 'LOITER',
        title: 'DISPATCH LOITER COMMAND',
        description:
          'Dispatches MAV_CMD_NAV_LOITER_UNLIM (CMD 17). Actual position/altitude hold depends on autopilot firmware and GNSS availability.',
        isDangerous: false,
      });
    } else if (command === 'DESCEND') {
      setConfirmDialog({
        isOpen: true,
        command: 'DESCEND',
        title: 'DISPATCH ALTITUDE CHANGE COMMAND',
        description: 'Dispatches MAV_CMD_NAV_CONTINUE_AND_CHANGE_ALT (param1=10.0). Actual descent behaviour depends on autopilot firmware.',
        isDangerous: false,
      });
    } else if (command === 'TAKEOFF') {
      setConfirmDialog({
        isOpen: true,
        command: 'TAKEOFF',
        title: 'DISPATCH TAKEOFF COMMAND',
        description: 'Dispatches MAV_CMD_NAV_TAKEOFF (param1=15.0). Actual takeoff depends on arm state, pre-arm checks, and autopilot firmware.',
        isDangerous: true,
      });
    }
  };

  const handleExecuteCommand = async () => {
    const cmd = confirmDialog.command;
    setConfirmDialog((prev) => ({ ...prev, isOpen: false }));
    try {
      setSubmitting(true);
      const res = await sendCommand(cmd);
      const outcome = resolveCommandOutcomeLabel(res);
      addAlert({
        type: res.shared_mapping_warning || outcome === 'Send failed' ? 'WARNING' : 'INFO',
        title: `COMMAND ${cmd}: ${outcome.toUpperCase()}`,
        message: res.shared_mapping_warning
          ? `${outcome} (CMD ${res.command_id}). ${res.shared_mapping_warning}`
          : `MAVLink CMD ${res.command_id} status: ${outcome}.`,
      });
      await loadHistory();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to dispatch command';
      addAlert({
        type: 'WARNING',
        title: `COMMAND ${cmd} BLOCKED`,
        message,
      });
    } finally {
      setSubmitting(false);
    }
  };

  // Simulation Rehearsal Handlers (through documented simulator endpoints only)
  const handleToggleLocalStream = async () => {
    try {
      setSubmitting(true);
      setSimFeedback(null);
      if (simulatorActive) {
        await stopSimulator();
        setSimulatorActive(false);
        setSimFeedback('Local Simulator telemetry stream stopped.');
      } else {
        await startSimulator(10.0);
        setSimulatorActive(true);
        setSimFeedback('Local Simulator telemetry stream active (10 Hz).');
      }
      await loadSimStatus();
    } catch (err: unknown) {
      setSimFeedback(err instanceof Error ? err.message : 'Local Simulator control failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStartLocalRehearsal = async () => {
    try {
      setSubmitting(true);
      setSimFeedback(null);
      const res = await startMissionRehearsal(waypoints, 0, 0);
      setSimFeedback(
        `Local Rehearsal started (furthest WP ${res.furthest_checkpoint_from_home_m}m). Observing simulated flight...`
      );
      await loadHistory();
      await loadSimStatus();
    } catch (err: unknown) {
      setSimFeedback(err instanceof Error ? err.message : 'Local rehearsal failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePrepareRemoteRoute = async () => {
    try {
      setSubmitting(true);
      setSimFeedback(null);
      const res = await uploadRemoteRehearsalRoute(waypoints, 0, 0);
      setUploadStatus('ACKNOWLEDGED', res.message || 'Remote Simulator accepted rehearsal route.');
      setSimFeedback(`Remote route accepted (${res.waypoint_count} WPs to ${res.target}). Ready for explicit Start.`);
    } catch (err: unknown) {
      setSimFeedback(err instanceof Error ? err.message : 'Remote route upload failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStartRemoteRehearsal = async () => {
    try {
      setSubmitting(true);
      setSimFeedback(null);
      const res = await startRemoteRehearsal(0, 0);
      setSimFeedback(`Remote Rehearsal started (Preflight PASS, max ${res.furthest_checkpoint_from_home_m}m).`);
      await loadHistory();
    } catch (err: unknown) {
      setSimFeedback(err instanceof Error ? err.message : 'Remote rehearsal start rejected.');
    } finally {
      setSubmitting(false);
    }
  };

  const getOutcomeBadge = (cmd: Partial<CommandLogItem>) => {
    const label: CommandOutcomeLabel = resolveCommandOutcomeLabel(cmd);
    switch (label) {
      case 'Effect observed':
        return (
          <span className="flex items-center gap-1 text-[9px] font-bold text-emerald-300 bg-emerald-500/20 border border-emerald-500/40 px-1.5 py-0.5 rounded shrink-0">
            <Activity className="w-2.5 h-2.5" /> Effect observed
          </span>
        );
      case 'Accepted':
        return (
          <span className="flex items-center gap-1 text-[9px] font-bold text-cyan-300 bg-cyan-500/15 border border-cyan-500/40 px-1.5 py-0.5 rounded shrink-0">
            <CheckCircle2 className="w-2.5 h-2.5" /> Accepted
          </span>
        );
      case 'Rejected':
        return (
          <span className="flex items-center gap-1 text-[9px] font-bold text-rose-300 bg-rose-500/15 border border-rose-500/40 px-1.5 py-0.5 rounded shrink-0">
            <XCircle className="w-2.5 h-2.5" /> Rejected
          </span>
        );
      case 'No reply':
        return (
          <span className="flex items-center gap-1 text-[9px] font-bold text-amber-300 bg-amber-500/15 border border-amber-500/40 px-1.5 py-0.5 rounded shrink-0">
            <Clock className="w-2.5 h-2.5" /> No reply
          </span>
        );
      case 'Send failed':
        return (
          <span className="flex items-center gap-1 text-[9px] font-bold text-red-300 bg-red-500/20 border border-red-500/40 px-1.5 py-0.5 rounded shrink-0">
            <XCircle className="w-2.5 h-2.5" /> Send failed
          </span>
        );
      case 'Sent':
      default:
        return (
          <span className="flex items-center gap-1 text-[9px] font-bold text-sky-300 bg-sky-500/15 border border-sky-500/40 px-1.5 py-0.5 rounded shrink-0">
            <Clock className="w-2.5 h-2.5" /> Sent
          </span>
        );
    }
  };

  const latestCmd = history[0] || null;
  const g = ctx.gates;

  return (
    <div
      data-testid="operator-control-panel"
      className="bg-slate-900 border border-slate-800 rounded-lg p-3 flex flex-col justify-between space-y-2.5"
    >
      {/* Header + Active Source & Flight Phase Context */}
      <div className="space-y-1.5 border-b border-slate-800 pb-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <Send className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200 truncate">
              Operator Controls
            </h3>
          </div>
          <button
            type="button"
            onClick={() => void loadHistory()}
            disabled={loadingHistory}
            className="text-[11px] text-slate-300 hover:text-cyan-300 font-mono flex items-center gap-1 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 rounded px-1 cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${loadingHistory ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>

        {/* Context Row: Selected Source + Active Flight Phase */}
        <div
          data-testid="operator-context-bar"
          className="flex flex-wrap items-center justify-between gap-1.5 text-[10px] font-mono bg-slate-950/75 px-2 py-1 rounded border border-slate-800"
        >
          <span className="text-cyan-300 font-bold truncate" title="Active vehicle source profile / confirmed link">
            {ctx.activeSourceLabel}
          </span>
          <span
            className={`font-bold px-1.5 py-0.5 rounded border ${
              ctx.isAutonomousMission
                ? 'bg-cyan-500/15 text-cyan-200 border-cyan-500/40'
                : ctx.activeFlightPhase.includes('Unknown') || ctx.activeFlightPhase.includes('Lost')
                ? 'bg-slate-800 text-slate-300 border-slate-700'
                : 'bg-slate-900 text-emerald-300 border-slate-700'
            }`}
          >
            Phase: {ctx.activeFlightPhase}
          </span>
        </div>
      </div>

      {/* Primary Safety & Flight Controls (1 row / compact stack) */}
      <div className="space-y-1.5">
        <div className="grid grid-cols-3 gap-1.5 font-mono">
          {/* ARM / DISARM */}
          {ctx.isArmed ? (
            <button
              type="button"
              onClick={() => openConfirmation('DISARM')}
              disabled={submitting || !g.DISARM.enabled}
              title={g.DISARM.reason || 'Dispatch MAVLink DISARM command'}
              className="py-2 px-1.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed text-slate-100 border border-slate-600 font-bold text-[11px] leading-tight flex items-center justify-center gap-1 text-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
            >
              <Shield className="w-3.5 h-3.5 text-slate-300 shrink-0" />
              <span>DISARM</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => openConfirmation('ARM')}
              disabled={submitting || !g.ARM.enabled}
              title={g.ARM.reason || 'Dispatch MAVLink ARM command'}
              className="py-2 px-1.5 rounded bg-red-600/90 hover:bg-red-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold text-[11px] leading-tight flex items-center justify-center gap-1 text-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
            >
              <Shield className="w-3.5 h-3.5 text-white shrink-0" />
              <span>ARM</span>
            </button>
          )}

          {/* Safety: RTH / RTL (always reachable except Replay / Mismatch) */}
          <button
            type="button"
            onClick={() => openConfirmation('RTH')}
            disabled={submitting || ctx.isRtl || !g.RTH.enabled}
            title={
              ctx.isRtl
                ? 'Aircraft already reports RTL mode'
                : g.RTH.reason || 'Dispatch Return to Launch (MAV_CMD_NAV_RETURN_TO_LAUNCH)'
            }
            className={`py-2 px-1.5 rounded font-bold text-[11px] leading-tight flex items-center justify-center gap-1 text-center transition border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
              ctx.isRtl
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                : 'bg-cyan-600/85 hover:bg-cyan-500 text-white border-cyan-500/50'
            }`}
          >
            <Anchor className="w-3.5 h-3.5 shrink-0" />
            <span>{ctx.isRtl ? 'RTH ACTIVE' : 'RTH / RTL'}</span>
          </button>

          {/* Safety: ABORT (explicitly notes shared NAV_LAND mapping) */}
          <button
            type="button"
            onClick={() => openConfirmation('ABORT')}
            disabled={submitting || !g.ABORT.enabled}
            title={g.ABORT.reason || 'Shared MAV_CMD_NAV_LAND mapping with LAND pending firmware contract'}
            className="py-2 px-1.5 rounded bg-red-950/85 hover:bg-red-900 disabled:opacity-40 disabled:cursor-not-allowed text-red-100 border border-red-500/60 font-bold text-[11px] leading-tight flex items-center justify-center gap-1 text-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
          >
            <AlertOctagon className="w-3.5 h-3.5 text-red-400 shrink-0" />
            <span>ABORT (NAV_LAND)</span>
          </button>
        </div>

        {/* Shared ABORT/LAND mapping notice */}
        <div className="px-2 py-1 rounded bg-amber-950/30 border border-amber-500/30 font-mono text-[10px] text-amber-200/90 leading-snug">
          Note: <strong className="text-amber-300">ABORT</strong> &amp; <strong className="text-amber-300">LAND</strong> currently share <code className="text-amber-100">MAV_CMD_NAV_LAND</code> (CMD 21); independent abort semantics pending firmware contract.
        </div>
      </div>

      {/* Context-Specific Workflow Section */}
      {vehicleSource === 'LOCAL_SIMULATOR' && (
        <div
          data-testid="local-sim-rehearsal-controls"
          className="p-2 rounded bg-indigo-950/25 border border-indigo-500/30 space-y-1.5 font-mono text-[11px]"
        >
          <div className="flex items-center justify-between text-[10px] text-indigo-300 font-bold uppercase">
            <span>Simulation Rehearsal (Local)</span>
            <span className="text-slate-400">{waypoints.length} WPs</span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              disabled={submitting || !g.LOCAL_STREAM_TOGGLE.enabled}
              title={g.LOCAL_STREAM_TOGGLE.reason || 'Prepare/toggle local simulator UDP telemetry stream'}
              onClick={() => void handleToggleLocalStream()}
              className={`py-1.5 px-2 rounded border font-bold text-[10px] flex items-center justify-center gap-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
                simulatorActive
                  ? 'bg-rose-950/60 hover:bg-rose-900/70 text-rose-200 border-rose-500/40'
                  : 'bg-slate-800 hover:bg-slate-700 text-slate-100 border-slate-600'
              }`}
            >
              {simulatorActive ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3 text-emerald-400" />}
              <span>{simulatorActive ? 'Stop Stream' : '1. Prepare Stream'}</span>
            </button>
            <button
              type="button"
              disabled={submitting || !g.LOCAL_REHEARSAL_START.enabled}
              title={g.LOCAL_REHEARSAL_START.reason || 'Upload map checkpoints & start local simulator rehearsal'}
              onClick={() => void handleStartLocalRehearsal()}
              className="py-1.5 px-2 rounded bg-indigo-600/80 hover:bg-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed text-white border border-indigo-400/50 font-bold text-[10px] flex items-center justify-center gap-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
            >
              <Play className="w-3 h-3" />
              <span>2. Start Rehearsal</span>
            </button>
          </div>
          {(!g.LOCAL_REHEARSAL_START.enabled || simFeedback) && (
            <div className="text-[10px] text-slate-300 leading-snug">
              {simFeedback || g.LOCAL_REHEARSAL_START.reason}
            </div>
          )}
        </div>
      )}

      {vehicleSource === 'REMOTE_SIMULATOR' && (
        <div
          data-testid="remote-sim-rehearsal-controls"
          className="p-2 rounded bg-violet-950/25 border border-violet-500/30 space-y-1.5 font-mono text-[11px]"
        >
          <div className="flex items-center justify-between text-[10px] text-violet-300 font-bold uppercase">
            <span>Remote Simulator Rehearsal</span>
            <span className="text-slate-400">{waypoints.length} WPs</span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              disabled={submitting || !g.REMOTE_REHEARSAL_PREPARE.enabled}
              title={g.REMOTE_REHEARSAL_PREPARE.reason || 'Send planned waypoints to Remote Simulator without starting flight'}
              onClick={() => void handlePrepareRemoteRoute()}
              className="py-1.5 px-2 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed text-violet-200 border border-violet-500/40 font-bold text-[10px] flex items-center justify-center gap-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
            >
              <Upload className="w-3 h-3" />
              <span>1. Send Route</span>
            </button>
            <button
              type="button"
              disabled={submitting || !g.REMOTE_REHEARSAL_START.enabled}
              title={g.REMOTE_REHEARSAL_START.reason || 'Run 30s preflight and start Remote Simulator rehearsal'}
              onClick={() => void handleStartRemoteRehearsal()}
              className="py-1.5 px-2 rounded bg-violet-600/80 hover:bg-violet-500 disabled:opacity-40 disabled:cursor-not-allowed text-white border border-violet-400/50 font-bold text-[10px] flex items-center justify-center gap-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
            >
              <Play className="w-3 h-3" />
              <span>2. Start Rehearsal</span>
            </button>
          </div>
          {(!g.REMOTE_REHEARSAL_START.enabled || simFeedback) && (
            <div className="text-[10px] text-slate-300 leading-snug">
              {simFeedback ||
                (!g.REMOTE_REHEARSAL_PREPARE.enabled
                  ? g.REMOTE_REHEARSAL_PREPARE.reason
                  : g.REMOTE_REHEARSAL_START.reason)}
            </div>
          )}
        </div>
      )}

      {vehicleSource === 'REAL_ARIES' && (
        <div
          data-testid="real-aries-mission-controls"
          className="p-2 rounded bg-emerald-950/20 border border-emerald-500/30 space-y-1.5 font-mono text-[11px]"
        >
          <div className="flex items-center justify-between text-[10px] text-emerald-300 font-bold uppercase">
            <span>Real ARIES Autonomous Workflow</span>
            <span className="text-slate-400">
              {uploadStatus === 'ACKNOWLEDGED' || uploadStatus === 'UPLOAD_SUCCESSFUL'
                ? 'ACCEPTED'
                : 'UNCONFIRMED'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => openConfirmation('MISSION_START')}
            disabled={submitting || !g.MISSION_START.enabled}
            title={g.MISSION_START.reason || 'Start accepted autonomous waypoint mission on ARIES'}
            className="w-full py-1.5 px-2 rounded bg-emerald-600/85 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed text-white border border-emerald-500/50 font-bold text-[11px] flex items-center justify-center gap-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            <span>START AUTONOMOUS MISSION</span>
          </button>
          {!g.MISSION_START.enabled && (
            <div className="text-[10px] text-slate-300 leading-snug">{g.MISSION_START.reason}</div>
          )}
        </div>
      )}

      {/* Routine Manual Flight Controls (Disabled & explained during autonomous mission / waiting / disconnected) */}
      <div className="space-y-1">
        <div className="grid grid-cols-4 gap-1.5 font-mono text-[10px]">
          <button
            type="button"
            onClick={() => openConfirmation('TAKEOFF')}
            disabled={submitting || !g.TAKEOFF.enabled}
            title={g.TAKEOFF.reason || 'Autonomous Takeoff (15m)'}
            className="py-1.5 px-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed text-cyan-300 border border-cyan-500/30 font-bold flex items-center justify-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
          >
            TAKEOFF
          </button>
          <button
            type="button"
            onClick={() => openConfirmation('CRUISE')}
            disabled={submitting || !g.CRUISE.enabled}
            title={g.CRUISE.reason || 'Switch to Cruise Profile (15 m/s)'}
            className="py-1.5 px-1 rounded bg-cyan-950/70 hover:bg-cyan-900 disabled:opacity-40 disabled:cursor-not-allowed text-cyan-200 border border-cyan-500/40 font-bold flex items-center justify-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
          >
            CRUISE
          </button>
          <button
            type="button"
            onClick={() => openConfirmation('LOITER')}
            disabled={submitting || !g.LOITER.enabled}
            title={g.LOITER.reason || 'Hold current position and altitude'}
            className="py-1.5 px-1 rounded bg-amber-950/70 hover:bg-amber-900 disabled:opacity-40 disabled:cursor-not-allowed text-amber-200 border border-amber-500/40 font-bold flex items-center justify-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
          >
            LOITER
          </button>
          <button
            type="button"
            onClick={() => openConfirmation('DESCEND')}
            disabled={submitting || !g.DESCEND.enabled}
            title={g.DESCEND.reason || 'Controlled 10m descent step'}
            className="py-1.5 px-1 rounded bg-rose-950/70 hover:bg-rose-900 disabled:opacity-40 disabled:cursor-not-allowed text-rose-200 border border-rose-500/40 font-bold flex items-center justify-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
          >
            DESCEND
          </button>
        </div>

        {/* Explicit plain reason whenever actions are gated */}
        {ctx.primaryDisabledSummary && (
          <div
            data-testid="operator-disabled-reason"
            className="text-[10px] font-mono text-amber-300/90 bg-slate-950/70 border border-slate-800 rounded px-2 py-1 leading-snug"
          >
            {ctx.primaryDisabledSummary}
          </div>
        )}
      </div>

      {/* Latest Command Result (Always Visible Below Controls) */}
      <div
        data-testid="latest-command-result"
        className="px-2.5 py-1.5 rounded bg-slate-950/90 border border-slate-800 font-mono text-[11px] space-y-1"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <span className="text-[9px] text-slate-400 uppercase block">Last Command Result</span>
            {latestCmd ? (
              <span className="text-slate-100 font-bold truncate block">
                {latestCmd.command_name}{' '}
                <span className="text-[10px] font-normal text-slate-400">
                  • {new Date(latestCmd.timestamp).toLocaleTimeString()}
                </span>
              </span>
            ) : (
              <span className="text-slate-400">No commands in current session</span>
            )}
          </div>
          {latestCmd && getOutcomeBadge(latestCmd)}
        </div>
        {latestCmd?.effect_summary ? (
          <div className="text-[10px] text-emerald-300/90">{latestCmd.effect_summary}</div>
        ) : latestCmd?.details ? (
          <div className="text-[10px] text-slate-400 truncate">{latestCmd.details}</div>
        ) : null}
      </div>

      {/* Full Command History Behind Disclosure */}
      <div ref={historyPanelRef} className="font-mono">
        <button
          ref={historyToggleRef}
          type="button"
          aria-expanded={historyExpanded}
          aria-controls="operator-command-history-list"
          onClick={() => setHistoryExpanded((prev) => !prev)}
          className="w-full px-2 py-1 rounded bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-300 text-[10px] font-bold uppercase tracking-wider flex items-center justify-between transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
        >
          <span>Command History ({history.length})</span>
          <ChevronDown
            className={`w-3.5 h-3.5 text-cyan-400 transition-transform ${historyExpanded ? 'rotate-180' : ''}`}
          />
        </button>

        {historyExpanded && (
          <div
            id="operator-command-history-list"
            data-testid="operator-command-history-drawer"
            className="mt-1.5 bg-slate-950/90 rounded border border-slate-800 max-h-36 overflow-y-auto divide-y divide-slate-800/60 text-xs"
          >
            {history.length === 0 ? (
              <div className="p-2.5 text-center text-[11px] text-slate-500">
                No commands dispatched in this {getVehicleSourceLabel(vehicleSource)} session.
              </div>
            ) : (
              history.slice(0, 15).map((cmd) => (
                <div key={cmd.id} className="p-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-bold text-slate-200 text-[11px] block truncate">
                      {cmd.command_name} <span className="text-slate-500 font-normal">#{cmd.command_id}</span>
                    </span>
                    <span className="text-[9px] text-slate-400 block truncate">
                      {new Date(cmd.timestamp).toLocaleTimeString()}
                      {cmd.effect_summary ? ` • ${cmd.effect_summary}` : cmd.details ? ` • ${cmd.details}` : ''}
                    </span>
                  </div>
                  {getOutcomeBadge(cmd)}
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Confirmation Modal (Displays Selected Source & Target Vehicle; Cancel focused by default) */}
      {confirmDialog.isOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={confirmDialog.title}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="bg-slate-900 border border-slate-700 rounded-lg max-w-md w-full p-4 font-mono shadow-2xl space-y-3">
            <div className="flex items-center gap-2 text-amber-400 border-b border-slate-800 pb-2">
              <AlertOctagon className="w-5 h-5 text-red-400 shrink-0" />
              <h4 className="font-bold text-sm text-slate-100">{confirmDialog.title}</h4>
            </div>

            <div className="p-2 rounded bg-slate-950 border border-slate-800 text-[11px] space-y-1 text-slate-300">
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">Selected Source:</span>
                <strong className="text-cyan-300">{getVehicleSourceLabel(vehicleSource)}</strong>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-400">Target Vehicle:</span>
                <strong className="text-slate-100">
                  {telemetry.drone_id || 'VEGAPilot-01'} (Sys {expectedSystemId} / Comp {expectedComponentId})
                </strong>
              </div>
            </div>

            <p className="text-xs text-slate-300 leading-relaxed">{confirmDialog.description}</p>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                ref={cancelConfirmBtnRef}
                type="button"
                onClick={() => setConfirmDialog((prev) => ({ ...prev, isOpen: false }))}
                className="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleExecuteCommand()}
                disabled={submitting}
                className={`px-4 py-1.5 rounded text-white text-xs font-bold flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer ${
                  confirmDialog.isDangerous
                    ? 'bg-red-600 hover:bg-red-500'
                    : 'bg-cyan-600 hover:bg-cyan-500'
                }`}
              >
                Confirm &amp; Dispatch MAVLink
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
