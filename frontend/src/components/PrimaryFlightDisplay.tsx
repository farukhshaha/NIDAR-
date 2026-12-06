import React from 'react';
import { Battery, Navigation, Gauge, Shield, Satellite } from 'lucide-react';
import { useTelemetryStore } from '../stores/useTelemetryStore';
import { useConnectionStore } from '../stores/useConnectionStore';
import { useDataHealthStore } from '../stores/useDataHealthStore';

export const PrimaryFlightDisplay: React.FC = () => {
  const { telemetry } = useTelemetryStore();
  const { vehicleStatus, dataSource } = useConnectionStore();
  const { health } = useDataHealthStore();

  const isReplay = dataSource === 'REPLAY';
  const hasReceivedData = isReplay || health.received_packets > 0;
  const isWaiting = !hasReceivedData && !isReplay;
  const isStale = !isReplay && hasReceivedData && (vehicleStatus === 'STALE' || vehicleStatus === 'DISCONNECTED' || vehicleStatus === 'DEGRADED');

  const formatNum = (val: number | null | undefined, dec = 1, fallback = '--') => {
    return val !== null && val !== undefined ? val.toFixed(dec) : fallback;
  };

  const getFreshnessBadge = () => {
    if (isStale) return 'LAST KNOWN';
    if (isWaiting) return 'WAITING';
    return null;
  };
  const freshnessBadge = getFreshnessBadge();

  const getGpsFixLabel = (fix: number | null | undefined) => {
    switch (fix) {
      case 3:
        return '3D FIX';
      case 2:
        return '2D FIX';
      case 4:
        return 'DGPS';
      case 5:
        return 'RTK FLOAT';
      case 6:
        return 'RTK FIXED';
      default:
        return fix !== null && fix !== undefined ? `FIX (${fix})` : 'NO FIX';
    }
  };

  const isArmed = telemetry.flight.armed === true;

  return (
    <div
      data-testid="primary-flight-display"
      className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5"
    >
      {/* 1. Altitude Card */}
      <div className="bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 flex flex-col justify-between gap-1 relative overflow-hidden">
        <div className="flex items-center justify-between text-slate-400">
          <span className="text-[11px] font-semibold uppercase tracking-wider flex items-center gap-1.5">
            <Gauge className="w-3.5 h-3.5 text-cyan-400" /> Altitude
          </span>
          {freshnessBadge && (
            <span className={`text-[9px] font-mono px-1 rounded ${isStale ? 'text-amber-400 bg-amber-500/10' : 'text-slate-400 bg-slate-800'}`}>
              {freshnessBadge}
            </span>
          )}
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <div className="text-2xl xl:text-[26px] leading-tight font-extrabold font-mono text-slate-100 tracking-tight">
            {formatNum(telemetry.position.altitude_m, 1)} <span className="text-xs font-normal text-slate-400">m</span>
          </div>
          <span className="text-[10px] font-mono text-slate-500">MSL</span>
        </div>
        <div className="text-[11px] font-mono text-slate-400 flex items-center justify-between">
          <span>
            Rel: <span className="text-cyan-300 font-semibold">{formatNum(telemetry.position.relative_altitude_m, 1)} m</span>
          </span>
          <span className="text-slate-500">Baro/GPS</span>
        </div>
      </div>

      {/* 2. Ground Speed Card */}
      <div className="bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 flex flex-col justify-between gap-1 relative overflow-hidden">
        <div className="flex items-center justify-between text-slate-400">
          <span className="text-[11px] font-semibold uppercase tracking-wider flex items-center gap-1.5">
            <Navigation className="w-3.5 h-3.5 text-cyan-400" /> Ground Speed
          </span>
          {freshnessBadge && (
            <span className={`text-[9px] font-mono px-1 rounded ${isStale ? 'text-amber-400 bg-amber-500/10' : 'text-slate-400 bg-slate-800'}`}>
              {freshnessBadge}
            </span>
          )}
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <div className="text-2xl xl:text-[26px] leading-tight font-extrabold font-mono text-slate-100 tracking-tight">
            {formatNum(telemetry.velocity.ground_speed_mps, 1)}{' '}
            <span className="text-xs font-normal text-slate-400">m/s</span>
          </div>
          <span className="text-[10px] font-mono text-slate-400">
            {telemetry.velocity.ground_speed_mps !== null && telemetry.velocity.ground_speed_mps !== undefined
              ? `${(telemetry.velocity.ground_speed_mps * 3.6).toFixed(1)} km/h`
              : '-- km/h'}
          </span>
        </div>
        <div className="text-[11px] font-mono text-slate-400">
          V-Speed:{' '}
          <span className={`${(telemetry.velocity.vertical_speed_mps ?? 0) >= 0 ? 'text-emerald-400' : 'text-amber-400'} font-semibold`}>
            {formatNum(telemetry.velocity.vertical_speed_mps, 1)} m/s
          </span>
        </div>
      </div>

      {/* 3. Power / Battery Card */}
      <div className="bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 flex flex-col justify-between gap-1 relative overflow-hidden">
        <div className="flex items-center justify-between text-slate-400 gap-1">
          <span className="text-[11px] font-semibold uppercase tracking-wider flex items-center gap-1.5">
            <Battery className="w-3.5 h-3.5 text-emerald-400" /> Power / Battery
          </span>
          <div className="flex items-center gap-1">
            {telemetry.battery.percentage === null ? (
              <span className="text-[9px] font-mono text-slate-500 bg-slate-800 px-1 rounded">NO DATA</span>
            ) : (telemetry.battery.percentage ?? 100) <= 15 ? (
              <span className="text-[9px] font-mono font-bold text-red-400 bg-red-500/20 border border-red-500/40 px-1 rounded animate-pulse">
                CRITICAL
              </span>
            ) : (telemetry.battery.percentage ?? 100) <= 25 ? (
              <span className="text-[9px] font-mono font-bold text-amber-400 bg-amber-500/20 border border-amber-500/40 px-1 rounded">
                LOW
              </span>
            ) : (
              <span className="text-[9px] font-mono font-semibold text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 px-1 rounded">
                NORMAL
              </span>
            )}
            {freshnessBadge && (
              <span className={`text-[9px] font-mono px-1 rounded ${isStale ? 'text-amber-400 bg-amber-500/10' : 'text-slate-400 bg-slate-800'}`}>
                {isStale ? 'STALE' : freshnessBadge}
              </span>
            )}
          </div>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <span className={`text-2xl xl:text-[26px] leading-tight font-extrabold font-mono tracking-tight ${
              (telemetry.battery.percentage ?? 100) <= 15
                ? 'text-red-500 animate-pulse'
                : (telemetry.battery.percentage ?? 100) <= 25
                ? 'text-amber-400'
                : 'text-emerald-400'
            }`}>
              {formatNum(telemetry.battery.percentage, 0)}%
            </span>
            <span className="text-xs font-mono text-slate-300">
              {formatNum(telemetry.battery.voltage_v, 1)} V
            </span>
          </div>
          <span className="text-[11px] font-mono text-slate-300 font-semibold">
            {formatNum(telemetry.battery.current_a, 1)} A
          </span>
        </div>
        <div className="w-full bg-slate-800 h-1 rounded-full overflow-hidden">
          <div
            className={`h-full transition-all duration-300 ${
              (telemetry.battery.percentage ?? 100) <= 15
                ? 'bg-red-500'
                : (telemetry.battery.percentage ?? 100) <= 25
                ? 'bg-amber-500'
                : 'bg-emerald-500'
            }`}
            style={{ width: `${Math.max(0, Math.min(100, telemetry.battery.percentage ?? 0))}%` }}
          />
        </div>
      </div>

      {/* 4. Flight State Card */}
      <div className="bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 flex flex-col justify-between gap-1 relative overflow-hidden">
        <div className="flex items-center justify-between text-slate-400 gap-1">
          <span className="text-[11px] font-semibold uppercase tracking-wider flex items-center gap-1.5">
            <Shield className="w-3.5 h-3.5 text-cyan-400" /> Flight State
          </span>
          <div className="flex items-center gap-1">
            {telemetry.flight.mode === 'RTL' && (
              <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 animate-pulse">
                RTH ACTIVE
              </span>
            )}
            {isArmed ? (
              <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-red-500/20 text-red-400 border border-red-500/40 animate-pulse">
                ARMED
              </span>
            ) : (
              <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">
                DISARMED
              </span>
            )}
          </div>
        </div>
        <div className="text-xl xl:text-2xl leading-tight font-black font-mono text-cyan-300 tracking-wide flex items-center gap-2 truncate">
          <span className="truncate">{telemetry.flight.mode || 'UNKNOWN'}</span>
          {freshnessBadge && (
            <span className={`text-[9px] font-mono px-1 py-0.5 rounded shrink-0 ${isStale ? 'text-amber-400 bg-amber-500/10' : 'text-slate-400 bg-slate-800'}`}>
              {freshnessBadge}
            </span>
          )}
        </div>
        <div className="text-[11px] font-mono text-slate-400 flex items-center justify-between gap-1">
          <span className="flex items-center gap-1.5 truncate">
            <Satellite className="w-3 h-3 text-cyan-400 shrink-0" />
            <span>{getGpsFixLabel(telemetry.gps.fix_type)}</span>
            <span>•</span>
            <span className="text-slate-200 font-semibold">
              {telemetry.gps.satellites !== null && telemetry.gps.satellites !== undefined
                ? `${telemetry.gps.satellites} sats`
                : 'Sats: Unknown'}
            </span>
          </span>
          <span className="text-[10px] text-slate-500 shrink-0">#{telemetry.source_sequence ?? '--'}</span>
        </div>
      </div>
    </div>
  );
};
