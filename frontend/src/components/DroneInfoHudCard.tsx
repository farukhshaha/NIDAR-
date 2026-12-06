import React, { useEffect, useRef, useState } from 'react';
import {
  Satellite,
  Clock,
  ChevronDown,
  ChevronUp,
  MapPin,
  RefreshCw,
} from 'lucide-react';
import type { NormalizedTelemetry } from '../types/telemetry';
import { useConnectionStore } from '../stores/useConnectionStore';
import { useDataHealthStore } from '../stores/useDataHealthStore';
import { formatLastContactText, getDataSourceLabel } from '../utils/connectionHeader';
import { executeQuickConnectionAction, useSharedQuickConnectionDecision } from '../utils/connectionActions';

interface DroneInfoHudCardProps {
  telemetry: NormalizedTelemetry;
  className?: string;
  onNavigateSettings?: () => void;
}

function formatAgeValue(ageMs: number | null | undefined, suffix = ''): string {
  if (ageMs === null || ageMs === undefined || Number.isNaN(ageMs)) return 'Unknown';
  const clamped = Math.max(0, ageMs);
  if (clamped < 1000) return `${Math.round(clamped)}ms${suffix}`;
  return `${(clamped / 1000).toFixed(1)}s${suffix}`;
}

export const DroneInfoHudCard: React.FC<DroneInfoHudCardProps> = ({
  telemetry,
  className = '',
  onNavigateSettings,
}) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const toggleButtonRef = useRef<HTMLButtonElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const {
    vehicleStatus,
    dataSource,
    isWsConnected,
    quickConnBusy,
    quickConnFeedback,
  } = useConnectionStore();
  const { health } = useDataHealthStore();
  const quickAction = useSharedQuickConnectionDecision();

  const gps = telemetry.gps;
  const isReplay = dataSource === 'REPLAY';
  const hasPackets = health.received_packets > 0 || isReplay;
  const isDisconnected = !isReplay && vehicleStatus === 'DISCONNECTED';
  const isWaiting = !isReplay && !hasPackets && vehicleStatus === 'DISCONNECTED';
  const isStale = !isReplay && hasPackets && (vehicleStatus === 'STALE' || vehicleStatus === 'DEGRADED' || vehicleStatus === 'DISCONNECTED' || gps.is_stale);

  useEffect(() => {
    if (!isExpanded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && cardRef.current?.contains(document.activeElement)) {
        e.stopPropagation();
        setIsExpanded(false);
        toggleButtonRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isExpanded]);

  const getLinkStateBadge = () => {
    if (isReplay) {
      return {
        label: 'REPLAY',
        color: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
        dot: 'bg-sky-400',
      };
    }
    if (!isWsConnected) {
      return {
        label: 'WS OFFLINE',
        color: 'bg-slate-800 text-slate-300 border-slate-700',
        dot: 'bg-slate-500',
      };
    }
    if (isWaiting) {
      return {
        label: 'WAITING',
        color: 'bg-slate-800 text-slate-300 border-slate-700',
        dot: 'bg-slate-400',
      };
    }
    if (isDisconnected) {
      return {
        label: 'DISCONNECTED',
        color: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
        dot: 'bg-rose-500',
      };
    }
    if (vehicleStatus === 'STALE' || vehicleStatus === 'DEGRADED' || gps.is_stale) {
      return {
        label: vehicleStatus === 'DEGRADED' ? 'DEGRADED' : 'STALE',
        color: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
        dot: 'bg-amber-400',
      };
    }
    return {
      label: 'LIVE',
      color: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
      dot: 'bg-emerald-400 animate-pulse',
    };
  };

  const linkBadge = getLinkStateBadge();
  const confirmedSourceLabel = getDataSourceLabel(dataSource);

  const lastContactStr = !hasPackets
    ? 'No telemetry yet'
    : formatLastContactText(telemetry.last_heartbeat_at, health.last_packet_age_ms);

  const positionAgeMs =
    gps.last_update_ms !== null && gps.last_update_ms !== undefined
      ? Date.now() - gps.last_update_ms
      : hasPackets
      ? health.last_packet_age_ms
      : null;

  const positionAgeStr = !hasPackets
    ? 'Unknown'
    : formatAgeValue(positionAgeMs, isStale ? ' (STALE)' : '');

  const getGpsFixDisplay = () => {
    if (!hasPackets) return 'Unknown';
    const fixType = gps.fix_type;
    let base = 'Unknown';
    if (fixType === 0 || fixType === 1) base = 'NO FIX';
    else if (fixType === 2) base = '2D FIX';
    else if (fixType === 3) base = '3D FIX';
    else if (fixType === 4) base = 'DGPS';
    else if (fixType === 5) base = 'RTK FLOAT';
    else if (fixType === 6) base = 'RTK FIXED';
    else if (gps.fix_status && gps.fix_status !== 'NO_FIX') base = gps.fix_status.replace('_', ' ');
    else if (gps.gps_fix) base = '3D FIX';

    if (isStale && base !== 'Unknown') return `${base} (LAST KNOWN)`;
    return base;
  };

  const hasReportedSats = gps.satellites !== null && gps.satellites !== undefined && hasPackets;
  const satDisplay = hasReportedSats ? `${gps.satellites}` : 'Unknown';

  const lat = gps.latitude ?? telemetry.position.latitude;
  const lon = gps.longitude ?? telemetry.position.longitude;
  const hasCoords = lat !== null && lat !== undefined && lon !== null && lon !== undefined;

  return (
    <div
      ref={cardRef}
      data-testid="vegapilot-map-card"
      className={`rounded-xl bg-slate-950/90 backdrop-blur-md border border-slate-800 shadow-2xl font-mono text-xs overflow-hidden transition-all max-h-[calc(100%-24px)] flex flex-col ${className}`}
      style={{ width: isExpanded ? 276 : 'auto', maxWidth: 280 }}
    >
      {/* Compact Header Bar (Collapsed summary: vehicle name, confirmed source, link state) */}
      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 bg-slate-900/95 border-b border-slate-800/80">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className={`w-2 h-2 rounded-full shrink-0 ${linkBadge.dot}`} aria-hidden="true" />
          <span className="text-[11px] font-bold text-white tracking-wider truncate">
            {telemetry.drone_id || 'VEGAPilot-01'}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <span
            className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-slate-800 text-cyan-300 border border-slate-700"
            title="Confirmed telemetry source"
          >
            {confirmedSourceLabel}
          </span>
          <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold border ${linkBadge.color}`}>
            {linkBadge.label}
          </span>
          <button
            ref={toggleButtonRef}
            type="button"
            aria-expanded={isExpanded}
            aria-label={isExpanded ? 'Collapse VEGAPilot-01 vehicle details' : 'Expand VEGAPilot-01 vehicle details'}
            onClick={() => setIsExpanded((prev) => !prev)}
            className="p-1 rounded hover:bg-slate-800 text-slate-300 hover:text-white transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
          >
            {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Expanded Details */}
      {isExpanded && (
        <div className="p-2.5 space-y-2 text-[11px] overflow-y-auto">
          <div className="grid grid-cols-2 gap-2 pb-2 border-b border-slate-800/80">
            <div>
              <span className="text-[9px] text-slate-400 uppercase flex items-center gap-1">
                <Clock className="w-2.5 h-2.5" /> Last Contact
              </span>
              <span className={`font-bold ${isStale ? 'text-amber-300' : 'text-slate-100'}`}>
                {lastContactStr}
              </span>
            </div>
            <div>
              <span className="text-[9px] text-slate-400 uppercase block">Position Age</span>
              <span className={`font-bold ${isStale ? 'text-amber-300' : 'text-slate-100'}`}>
                {positionAgeStr}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 pb-2 border-b border-slate-800/80">
            <div>
              <span className="text-[9px] text-slate-400 uppercase flex items-center gap-1">
                <Satellite className="w-2.5 h-2.5 text-cyan-400" /> GPS Fix
              </span>
              <span
                className={`font-bold ${
                  !hasPackets
                    ? 'text-slate-400'
                    : isStale
                    ? 'text-amber-300'
                    : gps.gps_fix
                    ? 'text-emerald-400'
                    : 'text-rose-400'
                }`}
              >
                {getGpsFixDisplay()}
              </span>
            </div>

            <div>
              <span className="text-[9px] text-slate-400 uppercase block">Satellites</span>
              <span className="text-slate-100 font-bold">
                {satDisplay}
              </span>
            </div>
          </div>

          <div className="pb-2 border-b border-slate-800/80">
            <span className="text-[9px] text-slate-400 uppercase flex items-center gap-1">
              <MapPin className="w-2.5 h-2.5 text-cyan-400" /> Coordinates (WGS-84)
              {isStale && hasCoords && <span className="text-amber-400 ml-1">• LAST KNOWN</span>}
            </span>
            {hasCoords ? (
              <div className="text-[10px] text-slate-200 flex justify-between items-center mt-0.5">
                <span>LAT: <strong className="text-white">{lat.toFixed(6)}°</strong></span>
                <span>LON: <strong className="text-white">{lon.toFixed(6)}°</strong></span>
              </div>
            ) : (
              <div className="text-[10px] text-slate-400 mt-0.5">Unknown</div>
            )}
          </div>

          {/* Shared Connection Action (same store state & handler as Header) */}
          <div className="space-y-1.5">
            {quickConnFeedback && (
              <div className="text-[10px] text-cyan-300 bg-slate-900 border border-slate-800 rounded px-2 py-1 leading-snug">
                {quickConnFeedback}
              </div>
            )}
            <button
              type="button"
              disabled={quickConnBusy}
              onClick={() => void executeQuickConnectionAction({ onNavigateSettings })}
              className="w-full py-1.5 px-2.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-slate-950 font-bold text-[11px] flex items-center justify-center gap-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 cursor-pointer"
            >
              {quickConnBusy && <RefreshCw className="w-3 h-3 animate-spin" />}
              <span>{quickAction.label}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
