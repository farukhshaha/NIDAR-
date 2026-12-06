import React, { useState, useEffect } from 'react';
import { Satellite, Compass, AlertTriangle, CheckCircle, ShieldAlert, Radio } from 'lucide-react';
import { useTelemetryStore } from '../stores/useTelemetryStore';
import { useConnectionStore } from '../stores/useConnectionStore';
import { useAlertStore } from '../stores/useAlertStore';

interface GcsGpsStatusPanelProps {
  className?: string;
  compact?: boolean;
}

export const GcsGpsStatusPanel: React.FC<GcsGpsStatusPanelProps> = ({ className = '', compact = false }) => {
  const { telemetry } = useTelemetryStore();
  const { operationMode, dataSource, mockGnssActive, setMockGnssActive, vehicleStatus } = useConnectionStore();
  const { addAlert } = useAlertStore();
  const gps = telemetry.gps;
  const pos = telemetry.position;
  const att = telemetry.attitude;

  const [isMockActive, setIsMockActive] = useState(mockGnssActive);
  const [mockLoading, setMockLoading] = useState(false);
  const isHardwareMode = operationMode === 'HARDWARE' || dataSource === 'HARDWARE';

  useEffect(() => {
    setIsMockActive(mockGnssActive);
  }, [mockGnssActive]);

  // Poll or check current mock GNSS status on mount
  useEffect(() => {
    fetch('/api/telemetry/mock-gps')
      .then((res) => res.json())
      .then((data) => {
        if (data && data.mock_gnss_enabled !== undefined) {
          const active = Boolean(data.mock_gnss_enabled);
          setIsMockActive(active);
          setMockGnssActive(active);
        }
      })
      .catch(() => {});
  }, [setMockGnssActive]);

  const toggleMockGnss = async () => {
    if (isHardwareMode && !isMockActive) {
      addAlert({
        type: 'WARNING',
        title: 'MOCK GNSS BLOCKED IN HARDWARE MODE',
        message: 'Switch operating mode to SIMULATOR in Network Settings before injecting Mock GNSS.',
      });
      return;
    }
    setMockLoading(true);
    try {
      const nextState = !isMockActive;
      const res = await fetch('/api/telemetry/mock-gps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: nextState,
          latitude: 12.9716,
          longitude: 77.5946,
          altitude: 120.0,
          satellites: 14,
        }),
      });
      if (res.ok) {
        setIsMockActive(nextState);
        setMockGnssActive(nextState);
      } else {
        const err = await res.json().catch(() => ({ detail: 'Mock GNSS request rejected' }));
        addAlert({
          type: 'WARNING',
          title: 'MOCK GNSS REJECTED',
          message: err.detail || 'Mock GNSS cannot be enabled in current mode.',
        });
      }
    } catch (err) {
      console.error('Failed to toggle mock GNSS:', err);
    } finally {
      setMockLoading(false);
    }
  };

  // Derive values strictly from telemetry without fabricating missing HDOP/VDOP, satellite count, or live age
  const lat = gps.latitude ?? pos.latitude;
  const lon = gps.longitude ?? pos.longitude;
  const alt = gps.altitude_m ?? pos.altitude_m;
  const relAlt = gps.relative_altitude_m ?? pos.relative_altitude_m;
  const heading = telemetry.navigation?.heading_deg ?? gps.heading_deg ?? att.yaw_deg ?? null;
  const rawSats = gps.satellites;
  const hdop = gps.hdop ?? null;
  const vdop = gps.vdop ?? null;
  const isReplay = dataSource === 'REPLAY';
  const isDisconnected = !isReplay && vehicleStatus === 'DISCONNECTED';

  // Standard MAVLink fix_type mapping:
  // 0-1: No Fix, 2: 2D, 3: 3D, 4: DGPS, 5: RTK Float, 6: RTK Fixed
  const fixType = gps.fix_type ?? (gps.fix_status === '3D_FIX' ? 3 : gps.fix_status === '2D_FIX' ? 2 : gps.fix_status?.includes('RTK') || gps.fix_status === 'DGPS' ? 4 : (gps.gps_fix ? 3 : null));
  const hasCoordinates = lat !== null && lon !== null && (lat !== 0 || lon !== 0);
  const isStale = isDisconnected || (!isMockActive && (vehicleStatus === 'STALE' || vehicleStatus === 'DEGRADED' || gps.is_stale));
  const hasFix = !isDisconnected && !isStale && (gps.gps_fix || (fixType !== null && fixType >= 2) || isMockActive) && hasCoordinates;

  const getFixLabel = () => {
    if (isDisconnected) return 'LINK DISCONNECTED';
    if (isStale) return 'LAST KNOWN (STALE)';
    if (fixType === null && !isMockActive) return 'UNKNOWN';
    if (!hasFix) return 'NO GPS FIX';
    switch (fixType) {
      case 0:
      case 1:
        return 'NO FIX';
      case 2:
        return '2D FIX';
      case 3:
        return '3D FIX';
      case 4:
        return 'DGPS';
      case 5:
        return 'RTK FLOAT';
      case 6:
        return 'RTK FIXED';
      default:
        return gps.fix_status && gps.fix_status !== 'NO_FIX' ? gps.fix_status.replace('_', ' ') : '3D FIX';
    }
  };
  const fixLabel = getFixLabel();
  const satsDisplay = rawSats !== null && rawSats !== undefined ? `${rawSats} sats` : 'Unknown';

  const lastUpdateStr = isDisconnected
    ? (gps.last_update_ms ? `${Math.max(0, Math.round((Date.now() - gps.last_update_ms) / 1000))}s ago (LOST)` : 'Waiting')
    : isStale
    ? (gps.last_update_ms ? `${Math.max(0, Math.round((Date.now() - gps.last_update_ms) / 1000))}s ago (STALE)` : 'STALE')
    : gps.last_update_ms
    ? `${Math.max(0, Math.round((Date.now() - gps.last_update_ms) / 1000))}s ago`
    : gps.timestamp
    ? new Date(gps.timestamp).toLocaleTimeString()
    : 'Unknown';

  if (compact) {
    return (
      <div className={`flex items-center gap-3 px-3 py-1.5 bg-slate-950/85 backdrop-blur border border-slate-800 rounded font-mono text-[11px] ${className}`}>
        <div className="flex items-center gap-1.5">
          {hasFix ? (
            <CheckCircle className="w-3.5 h-3.5 text-emerald-400" />
          ) : isStale ? (
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 animate-pulse" />
          ) : (
            <ShieldAlert className="w-3.5 h-3.5 text-rose-400" />
          )}
          <span className={`font-bold ${hasFix ? 'text-emerald-400' : isStale ? 'text-amber-400' : 'text-rose-400'}`}>
            {fixLabel}
          </span>
        </div>
        <div className="text-slate-400">
          LAT: <span className="text-slate-200">{lat !== null ? lat.toFixed(6) : '--'}</span>
        </div>
        <div className="text-slate-400">
          LON: <span className="text-slate-200">{lon !== null ? lon.toFixed(6) : '--'}</span>
        </div>
        <div className="text-slate-400">
          ALT: <span className="text-slate-200">{alt !== null ? `${alt.toFixed(1)}m` : '--'}</span>
        </div>
        <div className="text-slate-400">
          SAT: <span className="text-cyan-400">{rawSats !== null && rawSats !== undefined ? rawSats : 'Unknown'}</span>
        </div>
        <div className="text-slate-400">
          HDOP: <span className="text-slate-200">{hdop !== null && hdop !== undefined ? hdop.toFixed(1) : 'Unknown'}</span>
        </div>
        <div className="text-slate-400">
          HDG: <span className="text-slate-200">{heading !== null && heading !== undefined ? `${Math.round(heading)}°` : 'Unknown'}</span>
        </div>
      </div>
    );
  }

  return (
    <div className={`bg-slate-900 border border-slate-800 rounded-lg p-3 font-mono text-xs ${className}`}>
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 mb-2.5 border-b border-slate-800">
        <div className="flex items-center gap-2">
          <Satellite className="w-4 h-4 text-cyan-400" />
          <span className="font-bold uppercase tracking-wider text-slate-200 text-[11px]">
            GNSS / GPS Receiver State
          </span>
          {isMockActive && (
            <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40">
              MOCK INJECTOR ACTIVE
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {/* Toggleable Mock GNSS / Telemetry Injector for Dev / Offline Bench Mode (disabled in HARDWARE mode) */}
          <button
            type="button"
            onClick={toggleMockGnss}
            disabled={mockLoading || (isHardwareMode && !isMockActive)}
            title={
              isHardwareMode && !isMockActive
                ? 'Mock GNSS is disabled while operating mode is HARDWARE'
                : 'Toggle Mock GNSS injection with 3D Fix & 14 satellites for offline bench testing'
            }
            className={`px-2 py-0.5 rounded text-[10px] font-bold border transition flex items-center gap-1 disabled:opacity-40 ${
              isMockActive
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/50 shadow-[0_0_8px_rgba(245,158,11,0.25)]'
                : 'bg-slate-800/80 text-slate-400 border-slate-700 hover:text-slate-200'
            }`}
          >
            <Radio className={`w-3 h-3 ${isMockActive ? 'text-amber-400 animate-pulse' : 'text-slate-400'}`} />
            {isMockActive ? 'MOCK GNSS: ON' : isHardwareMode ? 'MOCK GNSS: LOCKED (HW)' : 'INJECT MOCK GNSS'}
          </button>

          {/* Fix Badge */}
          {hasFix ? (
            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              {fixLabel}
            </span>
          ) : isStale ? (
            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/10 text-amber-400 border border-amber-500/30 flex items-center gap-1">
              <AlertTriangle className="w-3 h-3 text-amber-400" />
              {isDisconnected ? 'LINK DISCONNECTED' : 'GPS DATA STALE'}
            </span>
          ) : (
            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-500/10 text-rose-400 border border-rose-500/30 flex items-center gap-1">
              <ShieldAlert className="w-3 h-3 text-rose-400" />
              {fixLabel}
            </span>
          )}
        </div>
      </div>

      {/* Grid of Key GPS Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2 text-center">
        <div className="bg-slate-950/70 p-2 rounded border border-slate-800/80">
          <span className="text-[9px] text-slate-500 uppercase block tracking-wider">LATITUDE</span>
          <span className="text-slate-100 font-bold text-xs mt-0.5 block">
            {lat !== null && lat !== undefined ? `${lat.toFixed(6)}°` : 'Unknown'}
          </span>
        </div>

        <div className="bg-slate-950/70 p-2 rounded border border-slate-800/80">
          <span className="text-[9px] text-slate-500 uppercase block tracking-wider">LONGITUDE</span>
          <span className="text-slate-100 font-bold text-xs mt-0.5 block">
            {lon !== null && lon !== undefined ? `${lon.toFixed(6)}°` : 'Unknown'}
          </span>
        </div>

        <div className="bg-slate-950/70 p-2 rounded border border-slate-800/80">
          <span className="text-[9px] text-slate-500 uppercase block tracking-wider">ALTITUDE</span>
          <span className="text-emerald-400 font-bold text-xs mt-0.5 block">
            {alt !== null && alt !== undefined ? `${alt.toFixed(1)} m` : 'Unknown'}
          </span>
          {relAlt !== null && relAlt !== undefined && (
            <span className="text-[9px] text-slate-400 block mt-0.5">
              Rel: {relAlt.toFixed(1)}m
            </span>
          )}
        </div>

        <div className="bg-slate-950/70 p-2 rounded border border-slate-800/80">
          <span className="text-[9px] text-slate-500 uppercase block tracking-wider flex items-center justify-center gap-1">
            <Compass className="w-2.5 h-2.5 text-cyan-400" /> HEADING
          </span>
          <span className="text-cyan-300 font-bold text-xs mt-0.5 block">
            {heading !== null && heading !== undefined ? `${Math.round(heading)}°` : 'Unknown'}
          </span>
        </div>

        <div className="bg-slate-950/70 p-2 rounded border border-slate-800/80">
          <span className="text-[9px] text-slate-500 uppercase block tracking-wider flex items-center justify-center gap-1">
            <Satellite className="w-2.5 h-2.5 text-amber-400" /> SATELLITES
          </span>
          <span className="text-amber-300 font-bold text-xs mt-0.5 block">
            {satsDisplay}
          </span>
        </div>

        <div className="bg-slate-950/70 p-2 rounded border border-slate-800/80">
          <span className="text-[9px] text-slate-500 uppercase block tracking-wider">HDOP / VDOP</span>
          <span className="text-slate-200 font-bold text-xs mt-0.5 block">
            {hdop !== null && hdop !== undefined ? hdop.toFixed(1) : '--'} / {vdop !== null && vdop !== undefined ? vdop.toFixed(1) : '--'}
          </span>
          {hdop === null && vdop === null && (
            <span className="text-[9px] text-slate-500 block">Unknown</span>
          )}
        </div>

        <div className="bg-slate-950/70 p-2 rounded border border-slate-800/80">
          <span className="text-[9px] text-slate-500 uppercase block tracking-wider">LAST UPDATE</span>
          <span className={`text-xs mt-0.5 block font-bold ${isStale ? 'text-amber-400' : 'text-slate-400'}`}>
            {lastUpdateStr}
          </span>
        </div>
      </div>
    </div>
  );
};
