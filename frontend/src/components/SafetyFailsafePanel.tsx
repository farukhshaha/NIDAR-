import React from 'react';
import { ShieldAlert, AlertTriangle, BatteryWarning, Radio, Compass, Anchor, AlertOctagon } from 'lucide-react';
import { useTelemetryStore } from '../stores/useTelemetryStore';
import { useConnectionStore } from '../stores/useConnectionStore';
import { useDataHealthStore } from '../stores/useDataHealthStore';
import { evaluateSafetyMonitor } from '../utils/flightEvaluation';

export const SafetyFailsafePanel: React.FC = () => {
  const { telemetry } = useTelemetryStore();
  const { vehicleStatus, dataSource } = useConnectionStore();
  const { health } = useDataHealthStore();

  const batPct = telemetry.battery.percentage;
  const mode = telemetry.flight.mode;
  const fix = telemetry.gps.fix_type;

  const {
    safetyLevel,
    gcsObservation,
    aircraftReportedAction,
    systemState,
    isCommLoss,
    isCommDegraded,
    hasTelemetry,
    dataAgeSec,
    isLowBatCrit,
    isLowBatWarn,
    isGnssLoss,
    isRtlActive,
    isLandActive,
  } = evaluateSafetyMonitor({ telemetry, vehicleStatus, dataSource, health });

  const getLevelStyle = () => {
    switch (safetyLevel) {
      case 'CRITICAL OBS':
        return 'bg-red-950/40 border-red-500 text-red-300 shadow-[0_0_15px_rgba(239,68,68,0.3)] animate-pulse';
      case 'LINK LOST':
        return 'bg-amber-950/40 border-amber-500 text-amber-300 shadow-[0_0_12px_rgba(245,158,11,0.2)]';
      case 'WARNING':
        return 'bg-amber-950/20 border-amber-500/50 text-amber-200';
      default:
        return 'bg-slate-950/60 border-slate-800 text-slate-300';
    }
  };

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-lg p-3.5 flex flex-col justify-between">
      {/* Header */}
      <div className="flex items-center justify-between pb-2 mb-2.5 border-b border-slate-800">
        <div className="flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-cyan-400" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
            Safety & Failsafe Monitor
          </h3>
        </div>
        <span
          className={`text-[10px] font-mono font-extrabold px-2 py-0.5 rounded border ${
            safetyLevel === 'CRITICAL OBS'
              ? 'bg-red-500/20 text-red-400 border-red-500/40 animate-pulse'
              : safetyLevel === 'LINK LOST'
              ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
              : safetyLevel === 'WARNING'
              ? 'bg-amber-500/10 text-amber-400 border-amber-500/30'
              : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
          }`}
        >
          {safetyLevel}
        </span>
      </div>

      {/* Separated GCS Observation vs Aircraft-Reported Action */}
      <div className={`p-2.5 rounded border font-mono text-xs mb-3 ${getLevelStyle()}`}>
        <div className="flex items-center gap-2 mb-1">
          {safetyLevel === 'CRITICAL OBS' ? (
            <AlertOctagon className="w-4 h-4 text-red-400 shrink-0" />
          ) : safetyLevel === 'LINK LOST' || safetyLevel === 'WARNING' ? (
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
          ) : (
            <ShieldAlert className="w-4 h-4 text-emerald-400 shrink-0" />
          )}
          <span className="font-bold text-[11px] uppercase tracking-wider">{gcsObservation}</span>
        </div>
        <div className="text-[10px] space-y-0.5 text-slate-300">
          <div>Aircraft Action: <strong className="text-white">{aircraftReportedAction}</strong></div>
          <div>Vehicle State: <strong className="text-cyan-300">{systemState}</strong></div>
          {isCommLoss && hasTelemetry && (
            <div>Last Update Age: <strong className="text-amber-300">{dataAgeSec} s [STALE]</strong></div>
          )}
        </div>
      </div>

      {/* Grid of Key Monitored Conditions */}
      <div className="grid grid-cols-2 gap-2 font-mono text-[10px]">
        {/* Link Status */}
        <div className="p-1.5 rounded bg-slate-950/60 border border-slate-800 flex items-center justify-between">
          <span className="text-slate-400 flex items-center gap-1">
            <Radio className="w-3 h-3 text-cyan-400" /> Vehicle Link
          </span>
          <span className={`font-bold ${isCommLoss ? 'text-red-400' : isCommDegraded ? 'text-amber-400' : 'text-emerald-400'}`}>
            {isCommLoss ? (hasTelemetry ? `LOST (${dataAgeSec}s)` : 'NO LINK') : vehicleStatus}
          </span>
        </div>

        {/* Battery Threshold */}
        <div className="p-1.5 rounded bg-slate-950/60 border border-slate-800 flex items-center justify-between">
          <span className="text-slate-400 flex items-center gap-1">
            <BatteryWarning className="w-3 h-3 text-amber-400" /> Battery Alert
          </span>
          <span className={`font-bold ${
            batPct === null
              ? 'text-slate-400'
              : isLowBatCrit
              ? 'text-red-400'
              : isLowBatWarn
              ? 'text-amber-400'
              : 'text-emerald-400'
          }`}>
            {batPct === null
              ? 'UNKNOWN'
              : `${isLowBatCrit ? 'CRITICAL' : isLowBatWarn ? 'LOW' : 'NORMAL'}${isCommLoss ? ' (STALE)' : ''}`}
          </span>
        </div>

        {/* GNSS Fix */}
        <div className="p-1.5 rounded bg-slate-950/60 border border-slate-800 flex items-center justify-between">
          <span className="text-slate-400 flex items-center gap-1">
            <Compass className="w-3 h-3 text-emerald-400" /> GNSS Fix
          </span>
          <span className={`font-bold ${
            isCommLoss || fix === null
              ? 'text-slate-400'
              : isGnssLoss || fix < 2
              ? 'text-red-400'
              : fix === 2
              ? 'text-amber-400'
              : 'text-emerald-400'
          }`}>
            {isCommLoss
              ? fix !== null
                ? 'STALE'
                : 'UNKNOWN'
              : fix === null
              ? 'UNKNOWN'
              : fix >= 3
              ? '3D FIX'
              : fix === 2
              ? '2D FIX'
              : 'NO FIX'}
          </span>
        </div>

        {/* Aircraft Mode */}
        <div className="p-1.5 rounded bg-slate-950/60 border border-slate-800 flex items-center justify-between">
          <span className="text-slate-400 flex items-center gap-1">
            <Anchor className="w-3 h-3 text-cyan-400" /> Aircraft Mode
          </span>
          <span className={`font-bold ${isCommLoss || !mode || mode.toUpperCase() === 'UNKNOWN' ? 'text-slate-400' : isRtlActive || isLandActive ? 'text-amber-300' : 'text-cyan-300'}`}>
            {isCommLoss ? 'UNKNOWN' : mode ?? 'UNKNOWN'}
          </span>
        </div>

        {/* MAVLink Autopilot Failsafe / System Status */}
        <div className="col-span-2 p-1.5 rounded bg-slate-950/60 border border-slate-800 flex items-center justify-between">
          <span className="text-slate-400">Autopilot Failsafe / SysStatus</span>
          <span className={`font-bold ${isCommLoss ? 'text-slate-400' : telemetry.flight.failsafe_active ? 'text-red-400' : 'text-slate-300'}`}>
            {isCommLoss
              ? 'UNKNOWN'
              : telemetry.flight.failsafe_active
              ? `TRIGGERED (${telemetry.flight.failsafe_reason || telemetry.flight.system_status || 'CRITICAL'})`
              : telemetry.flight.system_status && telemetry.flight.system_status !== 'UNKNOWN'
              ? `${telemetry.flight.system_status} (No failsafe flag reported)`
              : 'UNKNOWN'}
          </span>
        </div>
      </div>
    </div>
  );
};
