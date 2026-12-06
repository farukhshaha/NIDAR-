import React, { useEffect, useRef, useState } from 'react';
import { Activity, AlertOctagon, CheckCircle2, ChevronDown, ExternalLink } from 'lucide-react';
import { useDataHealthStore } from '../stores/useDataHealthStore';
import { useConnectionStore } from '../stores/useConnectionStore';
import { resolveEffectiveLatency, formatLatencyMs } from '../utils/latency';

interface TelemetryHealthPanelProps {
  onNavigateTab?: (tab: string) => void;
}

export const TelemetryHealthPanel: React.FC<TelemetryHealthPanelProps> = ({ onNavigateTab }) => {
  const { health } = useDataHealthStore();
  const { vehicleStatus, dataSource } = useConnectionStore();
  const [detailsExpanded, setDetailsExpanded] = useState(false);

  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const isReplay = dataSource === 'REPLAY';
  const hasPackets = isReplay || health.received_packets > 0;
  const isWaiting = !isReplay && !hasPackets && vehicleStatus === 'DISCONNECTED';
  const isDisconnected = !isReplay && vehicleStatus === 'DISCONNECTED';
  const isStale = !isReplay && hasPackets && (vehicleStatus === 'STALE' || vehicleStatus === 'DEGRADED' || isDisconnected);

  useEffect(() => {
    if (!detailsExpanded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && panelRef.current?.contains(document.activeElement)) {
        e.stopPropagation();
        setDetailsExpanded(false);
        toggleRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [detailsExpanded]);

  const formatAge = (ageMs: number | null) => {
    if (!hasPackets || ageMs === null || ageMs === undefined) return 'Unknown';
    const clamped = Math.max(0, ageMs);
    if (clamped < 1000) return `${Math.round(clamped)} ms`;
    return `${(clamped / 1000).toFixed(1)} s`;
  };

  const getLinkHealthBadge = () => {
    if (isReplay) {
      return { label: 'REPLAY', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/40' };
    }
    if (isWaiting) {
      return { label: 'WAITING', cls: 'bg-slate-800 text-slate-300 border-slate-700' };
    }
    if (isDisconnected) {
      return { label: 'DISCONNECTED', cls: 'bg-rose-500/20 text-rose-300 border-rose-500/40' };
    }
    if (vehicleStatus === 'STALE') {
      return { label: 'STALE', cls: 'bg-amber-500/20 text-amber-300 border-amber-500/40' };
    }
    if (vehicleStatus === 'DEGRADED') {
      return { label: 'DEGRADED', cls: 'bg-amber-500/20 text-amber-300 border-amber-500/40' };
    }
    return { label: 'LIVE', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' };
  };

  const linkBadge = getLinkHealthBadge();
  const isMetricsUnavailable = !isReplay && vehicleStatus === 'DISCONNECTED';
  const effectiveAvgLatency = hasPackets
    ? resolveEffectiveLatency(health.latency_ms, null, null, health.jitter_ms)
    : null;
  const effectiveTransportLatency = hasPackets
    ? resolveEffectiveLatency(health.transport_latency_ms, null, null, health.jitter_ms)
    : null;

  const navigate = (tab: string) => {
    if (onNavigateTab) {
      onNavigateTab(tab);
    } else {
      window.location.hash = tab;
    }
  };

  return (
    <div
      ref={panelRef}
      data-testid="telemetry-health-panel"
      className="bg-slate-900 border border-slate-800 rounded-lg p-3 space-y-2.5"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-slate-800 pb-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Activity className="w-4 h-4 text-emerald-400 shrink-0" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200 truncate">
            Telemetry Integrity &amp; Verification
          </h3>
        </div>
        <span className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded border shrink-0 ${linkBadge.cls}`}>
          {linkBadge.label}
        </span>
      </div>

      {/* Compact Summary (Always Visible): Link Health / Packet Age / Packet Loss & Gaps */}
      <div className="grid grid-cols-2 gap-2 font-mono text-xs">
        <div className="bg-slate-950/70 p-2 rounded border border-slate-800/80">
          <span className="text-[10px] text-slate-400 block uppercase truncate">Packet Age</span>
          <span
            className={`text-sm font-bold ${
              !hasPackets
                ? 'text-slate-400'
                : vehicleStatus === 'LIVE'
                ? 'text-emerald-400'
                : 'text-amber-300'
            }`}
          >
            {formatAge(health.last_packet_age_ms)}
          </span>
          {isStale && <span className="text-[9px] text-amber-400 block">STALE</span>}
        </div>

        <div className="bg-slate-950/70 p-2 rounded border border-slate-800/80">
          <span className="text-[10px] text-slate-400 block uppercase truncate">Packet Loss / Gaps</span>
          {hasPackets ? (
            <>
              <span
                className={`text-sm font-bold ${
                  health.packet_loss_percent > 1.0 ? 'text-red-400' : 'text-emerald-400'
                }`}
              >
                {health.packet_loss_percent.toFixed(2)}%
              </span>
              <span className="text-[10px] text-slate-400 block">
                {health.missing_packets.toLocaleString()} {health.missing_packets === 1 ? 'gap' : 'gaps'}
              </span>
            </>
          ) : (
            <span className="text-sm font-bold text-slate-400">Unknown</span>
          )}
        </div>

        <div className="col-span-2 bg-slate-950/60 px-2.5 py-1.5 rounded border border-slate-800/70 flex items-center justify-between text-[11px]">
          <span className="text-slate-400 uppercase text-[10px]">Transport Latency</span>
          <span className="text-slate-200 font-bold">
            {formatLatencyMs(effectiveTransportLatency, {
              isDisconnected: isMetricsUnavailable || !hasPackets,
              showUnit: true,
            })}
          </span>
        </div>
      </div>

      {/* Disclosure Trigger + Quick Navigation Shortcuts */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-800/70 font-mono">
        <button
          ref={toggleRef}
          type="button"
          aria-expanded={detailsExpanded}
          aria-controls="telemetry-details-drawer"
          onClick={() => setDetailsExpanded((prev) => !prev)}
          className="px-2 py-1 rounded bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-bold flex items-center gap-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
        >
          <span>Telemetry Details</span>
          <ChevronDown
            className={`w-3.5 h-3.5 text-cyan-400 transition-transform ${detailsExpanded ? 'rotate-180' : ''}`}
          />
        </button>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => navigate('diagnostics')}
            className="px-2 py-1 rounded bg-slate-950 hover:bg-slate-800 border border-slate-800 text-cyan-300 hover:text-cyan-200 text-[10px] font-semibold flex items-center gap-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
          >
            <span>Diagnostics</span>
            <ExternalLink className="w-2.5 h-2.5" />
          </button>
          <button
            type="button"
            onClick={() => navigate('telemetry')}
            className="px-2 py-1 rounded bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white text-[10px] font-semibold flex items-center gap-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
          >
            <span>Logs</span>
            <ExternalLink className="w-2.5 h-2.5" />
          </button>
        </div>
      </div>

      {/* Companion Detail Panel 1: Expanded Telemetry Integrity Counters */}
      {detailsExpanded && (
        <div
          id="telemetry-details-drawer"
          data-testid="telemetry-details-panel"
          className="pt-2 border-t border-slate-800 space-y-2 font-mono text-xs"
        >
          <div className="grid grid-cols-2 gap-2">
            <div className="bg-slate-950/70 p-2 rounded border border-slate-800/80">
              <span className="text-[10px] text-slate-400 block uppercase truncate">Received</span>
              <span className="text-sm font-bold text-slate-100">
                {health.received_packets.toLocaleString()}
              </span>
            </div>

            <div className="bg-slate-950/70 p-2 rounded border border-slate-800/80">
              <span className="text-[10px] text-slate-400 flex items-center gap-1 uppercase truncate">
                <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" /> Recovered
              </span>
              <span className="text-sm font-bold text-emerald-400">
                {health.recovered_packets.toLocaleString()}
              </span>
            </div>

            <div className="bg-slate-950/70 p-2 rounded border border-slate-800/80">
              <span className="text-[10px] text-slate-400 flex items-center gap-1 uppercase truncate">
                <AlertOctagon className="w-3 h-3 text-red-400 shrink-0" /> Unrecovered
              </span>
              <span className={`text-sm font-bold ${health.unrecovered_packets > 0 ? 'text-red-400' : 'text-slate-100'}`}>
                {health.unrecovered_packets.toLocaleString()}
              </span>
            </div>

            <div className="bg-slate-950/70 p-2 rounded border border-slate-800/80">
              <span className="text-[10px] text-slate-400 block uppercase truncate">Duplicates</span>
              <span className="text-sm font-semibold text-slate-300">
                {health.duplicate_packets.toLocaleString()}
              </span>
            </div>

            <div className="bg-slate-950/70 p-2 rounded border border-slate-800/80">
              <span className="text-[10px] text-slate-400 block uppercase truncate">Out of Order</span>
              <span className="text-sm font-semibold text-slate-300">
                {health.out_of_order_packets.toLocaleString()}
              </span>
            </div>

            <div className="bg-slate-950/70 p-2 rounded border border-slate-800/80">
              <span className="text-[10px] text-slate-400 block uppercase truncate">Corrupt / Invalid</span>
              <span className={`text-sm font-semibold ${health.invalid_packets > 0 ? 'text-red-400' : 'text-slate-300'}`}>
                {health.invalid_packets.toLocaleString()}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 pt-1.5 border-t border-slate-800/60 text-[10px] text-slate-400">
            <div>
              <span className="block text-slate-500 uppercase">Avg Latency</span>
              <span className="text-slate-200 font-bold">
                {formatLatencyMs(effectiveAvgLatency, {
                  isDisconnected: isMetricsUnavailable || !hasPackets,
                  showUnit: true,
                })}
              </span>
            </div>
            <div>
              <span className="block text-slate-500 uppercase">Jitter</span>
              <span className="text-slate-200 font-bold">
                {!isMetricsUnavailable && hasPackets && health.jitter_ms !== null && !Number.isNaN(health.jitter_ms)
                  ? `${health.jitter_ms.toFixed(1)} ms`
                  : '--'}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
