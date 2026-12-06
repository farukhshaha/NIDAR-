import React from 'react';
import { CheckCircle2, AlertTriangle, XCircle, HelpCircle, ShieldCheck, ShieldAlert } from 'lucide-react';
import { useTelemetryStore } from '../stores/useTelemetryStore';
import { useConnectionStore } from '../stores/useConnectionStore';
import { useDataHealthStore } from '../stores/useDataHealthStore';
import { useMissionStore } from '../stores/useMissionStore';
import type { CheckStatus } from '../types/telemetry';
import { evaluatePreFlightChecks } from '../utils/flightEvaluation';

export const PreFlightCheckPanel: React.FC = () => {
  const { telemetry } = useTelemetryStore();
  const { vehicleStatus, isWsConnected, dataSource, mockGnssActive } = useConnectionStore();
  const { health } = useDataHealthStore();
  const { waypoints, activeMissionId, uploadStatus } = useMissionStore();

  const { checks, hasFail, isTechReady, overallState, organiserClearanceLabel } = evaluatePreFlightChecks({
    telemetry,
    vehicleStatus,
    isWsConnected,
    dataSource,
    mockGnssActive,
    health,
    waypoints,
    activeMissionId,
    uploadStatus,
  });

  const renderBadge = (st: CheckStatus) => {
    switch (st) {
      case 'PASS':
        return (
          <span className="flex items-center gap-1 text-[10px] font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 px-1.5 py-0.5 rounded">
            <CheckCircle2 className="w-3 h-3" /> PASS
          </span>
        );
      case 'WARNING':
        return (
          <span className="flex items-center gap-1 text-[10px] font-bold text-amber-400 bg-amber-500/10 border border-amber-500/30 px-1.5 py-0.5 rounded">
            <AlertTriangle className="w-3 h-3" /> WARNING
          </span>
        );
      case 'FAIL':
        return (
          <span className="flex items-center gap-1 text-[10px] font-bold text-red-400 bg-red-500/10 border border-red-500/30 px-1.5 py-0.5 rounded">
            <XCircle className="w-3 h-3" /> FAIL
          </span>
        );
      default:
        return (
          <span className="flex items-center gap-1 text-[10px] font-bold text-slate-400 bg-slate-800 border border-slate-700 px-1.5 py-0.5 rounded">
            <HelpCircle className="w-3 h-3" /> UNKNOWN
          </span>
        );
    }
  };

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-lg p-3.5">
      {/* Header with Overall Status Banner & Separate Organiser Clearance */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-slate-800 gap-2 mb-3">
        <div>
          <div className="flex items-center gap-2">
            {isTechReady ? (
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
            ) : (
              <ShieldAlert className="w-4 h-4 text-amber-400" />
            )}
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
              Pre-Flight Telemetry Checks (GCS)
            </h3>
          </div>
          <span className="text-[11px] text-slate-400">
            Measures observed telemetry only • Separate from manual Organiser / Range Clearance
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className={`flex items-center gap-2 px-3 py-1.5 rounded border font-mono text-[11px] font-extrabold tracking-wider ${
              isTechReady
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                : hasFail
                ? 'bg-red-500/20 text-red-300 border-red-500/40'
                : 'bg-amber-500/20 text-amber-300 border-amber-500/40'
            }`}
          >
            <span>{overallState}</span>
          </div>
          <div
            title="Organiser / competition range clearance is an external human sign-off and is never inferred from GCS telemetry."
            className="px-2.5 py-1.5 rounded border border-slate-700 bg-slate-950 text-slate-300 font-mono text-[10px] font-bold"
          >
            {organiserClearanceLabel}
          </div>
        </div>
      </div>

      {/* Grid of 9 Subsystem Checks */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5 font-mono text-xs">
        {checks.map((chk) => (
          <div
            key={chk.id}
            className={`p-2.5 rounded border transition-colors ${
              chk.status === 'FAIL'
                ? 'bg-red-950/20 border-red-500/30'
                : chk.status === 'WARNING'
                ? 'bg-amber-950/20 border-amber-500/30'
                : chk.status === 'PASS'
                ? 'bg-slate-950/60 border-slate-800'
                : 'bg-slate-950/40 border-slate-800/60'
            }`}
          >
            <div className="flex items-center justify-between mb-1">
              <span className="text-[11px] font-bold text-slate-200">{chk.name}</span>
              {renderBadge(chk.status)}
            </div>
            <p className="text-[10px] text-slate-400 leading-tight">{chk.message}</p>
          </div>
        ))}
      </div>
    </div>
  );
};
