import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  AlertOctagon,
  ChevronDown,
  Compass,
  Crosshair,
  ExternalLink,
  Maximize2,
  Plug,
  Radio,
  Route,
  ScrollText,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { PrimaryFlightDisplay } from '../components/PrimaryFlightDisplay';
import { ArtificialHorizon } from '../components/ArtificialHorizon';
import { TelemetryHealthPanel } from '../components/TelemetryHealthPanel';
import { GcsGpsMap, type GcsGpsMapHandle } from '../components/GcsGpsMap';
import { TacticalMissionTimeline } from '../components/TacticalMissionTimeline';
import { GcsGpsStatusPanel } from '../components/GcsGpsStatusPanel';
import { SafetyFailsafePanel } from '../components/SafetyFailsafePanel';
import { SensorHealthWidget } from '../components/SensorHealthWidget';
import { PreFlightCheckPanel } from '../components/PreFlightCheckPanel';
import { OperatorControlPanel } from '../components/OperatorControlPanel';
import { ActivityEventLog } from '../components/ActivityEventLog';
import { useTelemetryStore } from '../stores/useTelemetryStore';
import { useConnectionStore } from '../stores/useConnectionStore';
import { useDataHealthStore } from '../stores/useDataHealthStore';
import { useMissionStore } from '../stores/useMissionStore';
import { useAlertStore } from '../stores/useAlertStore';
import { evaluatePreFlightChecks } from '../utils/flightEvaluation';

interface DashboardPageProps {
  onNavigateTab?: (tab: string) => void;
}

export const DashboardPage: React.FC<DashboardPageProps> = ({ onNavigateTab }) => {
  const { telemetry } = useTelemetryStore();
  const {
    vehicleStatus,
    isWsConnected,
    dataSource,
    mockGnssActive,
    setQuickConnOpen,
  } = useConnectionStore();
  const { health } = useDataHealthStore();
  const { alerts, clearAlerts } = useAlertStore();
  const {
    activeMissionId,
    waypoints,
    setWaypoints,
    homePosition,
    currentWaypointIndex,
    missionProgress,
    uploadStatus,
  } = useMissionStore();

  const mapRef = useRef<GcsGpsMapHandle | null>(null);
  const attitudeSectionRef = useRef<HTMLDivElement | null>(null);
  const attitudeToggleRef = useRef<HTMLButtonElement | null>(null);
  const missionPanelRef = useRef<HTMLDivElement | null>(null);
  const missionToggleRef = useRef<HTMLButtonElement | null>(null);
  const eventsDrawerRef = useRef<HTMLDivElement | null>(null);
  const eventsToggleRef = useRef<HTMLButtonElement | null>(null);

  // Expandable disclosures
  const [attitudeExpanded, setAttitudeExpanded] = useState(false);
  const [missionExpanded, setMissionExpanded] = useState(false);
  const [eventsExpanded, setEventsExpanded] = useState(false);

  const navigate = (tab: string) => {
    if (onNavigateTab) {
      onNavigateTab(tab);
    } else {
      window.location.hash = tab === 'settings' ? 'network' : tab;
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const active = document.activeElement;
      if (attitudeExpanded && attitudeSectionRef.current?.contains(active)) {
        e.stopPropagation();
        setAttitudeExpanded(false);
        attitudeToggleRef.current?.focus();
      } else if (missionExpanded && missionPanelRef.current?.contains(active)) {
        e.stopPropagation();
        setMissionExpanded(false);
        missionToggleRef.current?.focus();
      } else if (eventsExpanded && eventsDrawerRef.current?.contains(active)) {
        e.stopPropagation();
        setEventsExpanded(false);
        eventsToggleRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [attitudeExpanded, missionExpanded, eventsExpanded]);

  const isReplay = dataSource === 'REPLAY';
  const isDisconnected = !isReplay && vehicleStatus === 'DISCONNECTED';
  const isStale = !isReplay && (vehicleStatus === 'STALE' || vehicleStatus === 'DEGRADED' || isDisconnected);
  const hasTelemetryPackets = health.received_packets > 0 || isReplay;
  const dataAgeSec = health.last_packet_age_ms !== null ? (health.last_packet_age_ms / 1000).toFixed(1) : '--';

  const lat = telemetry.gps.latitude ?? telemetry.position.latitude;
  const lon = telemetry.gps.longitude ?? telemetry.position.longitude;
  const alt = telemetry.gps.altitude_m ?? telemetry.position.altitude_m;

  // Derived distance to home (backend authoritative or coordinate Haversine)
  let distToHomeM: number | null = telemetry.navigation?.distance_to_home_m ?? null;
  if (distToHomeM === null && lat !== null && lon !== null && homePosition?.lat && homePosition?.lon) {
    const p1 = (homePosition.lat * Math.PI) / 180;
    const p2 = (lat * Math.PI) / 180;
    const dPhi = ((lat - homePosition.lat) * Math.PI) / 180;
    const dLambda = ((lon - homePosition.lon) * Math.PI) / 180;
    const a =
      Math.sin(dPhi / 2) * Math.sin(dPhi / 2) +
      Math.cos(p1) * Math.cos(p2) * Math.sin(dLambda / 2) * Math.sin(dLambda / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    distToHomeM = 6371000 * c;
  }
  const distToHomeDisplay =
    !hasTelemetryPackets || distToHomeM === null
      ? 'Unknown'
      : distToHomeM >= 1000
      ? `${(distToHomeM / 1000).toFixed(2)} km`
      : `${distToHomeM.toFixed(0)} m`;

  // Technical Readiness vs Organiser Clearance (strictly distinct)
  const preflightEval = evaluatePreFlightChecks({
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

  // Mission & Flight phase summary (no fabricated WP01 when empty)
  const totalWaypoints = waypoints.length;
  const isMissionActive = Boolean(missionProgress?.is_active || telemetry.flight.mode === 'AUTO');
  const activeWpIdx = missionProgress?.current_seq ?? currentWaypointIndex;
  const currentPhaseLabel = isDisconnected
    ? 'Unknown (Link Lost)'
    : !hasTelemetryPackets
    ? 'Awaiting Telemetry'
    : isMissionActive && totalWaypoints > 0
    ? `AUTO · WP ${String(Math.min(totalWaypoints, (activeWpIdx ?? 0) + 1)).padStart(2, '0')}/${String(totalWaypoints).padStart(2, '0')}`
    : telemetry.flight.mode || 'STANDBY';
  const nextWaypoint =
    totalWaypoints > 0
      ? waypoints[Math.min(totalWaypoints - 1, activeWpIdx ?? 0)]
      : null;
  const nextWaypointLabel = nextWaypoint
    ? `WP#${nextWaypoint.id} (${nextWaypoint.alt_m}m)`
    : 'None planned';
  const progressPct =
    missionProgress?.progress_pct !== undefined && missionProgress?.progress_pct !== null
      ? Math.round(missionProgress.progress_pct)
      : totalWaypoints > 0 && activeWpIdx !== null && isMissionActive
      ? Math.round((Math.min(totalWaypoints, activeWpIdx + 1) / totalWaypoints) * 100)
      : 0;

  // Critical Fault Condition Check (GCS threshold observations; never infer aircraft actions on link loss)
  const batPct = telemetry.battery.percentage;
  const isCriticalBattery = batPct !== null && batPct <= 15;
  const isArmed = telemetry.flight.armed === true;
  const isUnstableTilt = isArmed && Math.max(Math.abs(telemetry.attitude.roll_deg ?? 0), Math.abs(telemetry.attitude.pitch_deg ?? 0)) > 45;
  const rawAircraftMode = !isDisconnected ? telemetry.flight.mode : null;
  const aircraftReportedMode =
    rawAircraftMode && rawAircraftMode.toUpperCase() !== 'UNKNOWN' ? rawAircraftMode : null;
  const aircraftReportedActionText = isDisconnected
    ? 'Unknown (vehicle link lost)'
    : aircraftReportedMode === 'LAND'
    ? 'Aircraft reports landing (LAND mode)'
    : aircraftReportedMode === 'RTL'
    ? 'Aircraft reports RTL mode'
    : aircraftReportedMode
    ? `Aircraft reports mode: ${aircraftReportedMode} (no landing reported)`
    : 'Unknown (no mapped aircraft mode reported)';

  // Waypoint Editing Handlers for Interactive Map
  const handleWaypointMoved = (index: number, wpLat: number, wpLon: number) => {
    const updated = [...waypoints];
    if (updated[index]) {
      updated[index] = { ...updated[index], lat: wpLat, lon: wpLon };
      setWaypoints(updated);
    }
  };

  const handleAddWaypoint = (coords: { lat: number; lon: number }) => {
    const newWpId = waypoints.length + 1;
    setWaypoints([
      ...waypoints,
      {
        id: newWpId,
        lat: coords.lat,
        lon: coords.lon,
        alt_m: 50,
        action: 'WAYPOINT',
      },
    ]);
  };

  const handleDeleteWaypoint = (index: number) => {
    const updated = waypoints
      .filter((_, idx) => idx !== index)
      .map((w, idx) => ({ ...w, id: idx + 1 }));
    setWaypoints(updated);
  };

  return (
    <div className="space-y-3">
      {/* 0. Active Data Source Banner (Hardware / Simulator / Replay / Mock GNSS / Unknown) */}
      <div
        className={`rounded-lg px-3.5 py-2 border font-mono text-[11px] flex flex-wrap items-center justify-between gap-2 ${
          dataSource === 'HARDWARE'
            ? 'bg-emerald-950/30 border-emerald-500/40 text-emerald-300'
            : dataSource === 'REMOTE_SIMULATOR'
            ? 'bg-violet-950/30 border-violet-500/40 text-violet-300'
            : dataSource === 'SIMULATOR'
            ? 'bg-indigo-950/30 border-indigo-500/40 text-indigo-300'
            : dataSource === 'REPLAY'
            ? 'bg-sky-950/40 border-sky-500/40 text-sky-300'
            : dataSource === 'MOCK_GNSS' || mockGnssActive
            ? 'bg-amber-950/30 border-amber-500/40 text-amber-300'
            : 'bg-slate-900/70 border-slate-700 text-slate-300'
        }`}
      >
        <div className="flex items-center gap-2">
          <span className="font-bold uppercase tracking-wider">
            Data Source: {dataSource === 'REMOTE_SIMULATOR' ? 'REMOTE SIMULATOR' : dataSource}
          </span>
          {mockGnssActive && dataSource !== 'MOCK_GNSS' && (
            <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[10px] font-bold">
              MOCK GNSS OVERLAY
            </span>
          )}
          <span className="text-slate-400">•</span>
          <span className="text-slate-300">
            Browser WS: <strong>{isWsConnected ? 'ONLINE' : 'OFFLINE'}</strong>
          </span>
          <span className="text-slate-400">•</span>
          <span className="text-slate-300">
            Vehicle Link: <strong>{isReplay ? 'REPLAY STREAM' : vehicleStatus}</strong>
          </span>
        </div>
        <span className="text-[10px] text-slate-400">
          {dataSource === 'HARDWARE'
            ? 'Confirmed hardware radio/UDP source'
            : dataSource === 'REMOTE_SIMULATOR'
            ? 'Remote simulator stream over configured link (not flight hardware)'
            : dataSource === 'SIMULATOR'
            ? 'Simulated MAVLink testbench stream'
            : dataSource === 'REPLAY'
            ? 'Historical SQLite session playback (not live aircraft)'
            : dataSource === 'MOCK_GNSS'
            ? 'Synthetic bench GNSS coordinates'
            : 'Source unconfirmed until verified telemetry arrives'}
        </span>
      </div>

      {/* 1. High-Priority GCS Threshold Observation Banner */}
      {(isCriticalBattery || isUnstableTilt) && (
        <div className="bg-red-950/60 border-2 border-red-500 rounded-lg p-3.5 flex flex-col md:flex-row items-start md:items-center justify-between gap-3 font-mono text-xs shadow-xl animate-pulse">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded bg-red-600/30 flex items-center justify-center text-red-400 shrink-0">
              <AlertOctagon className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-extrabold text-red-200 tracking-wider text-sm">
                  {isCriticalBattery
                    ? `GCS OBSERVATION: BATTERY CRITICAL (≤15%)${isStale ? ' [STALE]' : ''}`
                    : `GCS OBSERVATION: HIGH TILT ANGLE (>45°)${isStale ? ' [STALE]' : ''}`}
                </span>
                <span className="bg-red-500/30 text-red-300 px-2 py-0.5 rounded text-[10px] font-bold">
                  GCS THRESHOLD ALERT
                </span>
              </div>
              <div className="text-[11px] text-red-300/90 mt-1">
                {isCriticalBattery
                  ? `Observed battery: ${batPct?.toFixed(0)}% (${telemetry.battery.voltage_v?.toFixed(1) ?? '--'}V) • ${aircraftReportedActionText}`
                  : `Observed attitude >45° • ${aircraftReportedActionText}`}
              </div>
            </div>
          </div>
          <div className="text-right shrink-0">
            <span className="text-xs font-bold text-red-200 bg-red-900/60 px-2.5 py-1 rounded border border-red-500/50">
              {isDisconnected ? `LINK LOST • AGE ${dataAgeSec}s` : 'OPERATOR REVIEW REQUIRED'}
            </span>
          </div>
        </div>
      )}

      {/* 2. Telemetry Loss & Stale Telemetry Banner (always shown on vehicle link loss/staleness) */}
      {isStale && (
        <div className="bg-amber-950/40 border border-amber-500/40 rounded-lg p-3.5 flex flex-col md:flex-row items-start md:items-center justify-between gap-3 font-mono text-xs shadow-lg">
          <div className="flex items-start md:items-center gap-3">
            <div className="w-8 h-8 rounded bg-amber-500/20 flex items-center justify-center text-amber-400 shrink-0 mt-0.5 md:mt-0">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-amber-300 tracking-wider">
                  {isDisconnected
                    ? hasTelemetryPackets
                      ? 'VEHICLE LINK LOST'
                      : 'NO VEHICLE HEARTBEAT / TELEMETRY'
                    : `VEHICLE TELEMETRY ${vehicleStatus}`}
                </span>
                <span className="bg-amber-500/20 text-amber-400 px-1.5 py-0.5 rounded text-[10px]">
                  {hasTelemetryPackets ? 'STALE • PRESERVING LAST KNOWN VALUES' : 'AWAITING TELEMETRY'}
                </span>
              </div>
              <div className="text-[11px] text-slate-300 mt-1 flex flex-wrap gap-x-4 gap-y-1">
                <span>Last Known Pos: <strong className="text-white">{lat !== null ? `${lat.toFixed(5)}°` : '--'}, {lon !== null ? `${lon.toFixed(5)}°` : '--'}</strong></span>
                <span>Last Known Alt: <strong className="text-white">{alt !== null ? `${alt.toFixed(1)} m` : '--'} MSL</strong></span>
                <span>Last Known Mode: <strong className="text-cyan-400">{telemetry.flight.mode ?? 'Unknown'} {telemetry.flight.armed === null ? '' : telemetry.flight.armed ? '(ARMED)' : '(DISARMED)'}</strong></span>
                <span>Mission: <strong className="text-slate-200">{activeMissionId}</strong></span>
                <span>Last Update Age: <strong className="text-amber-400">{dataAgeSec} s</strong></span>
              </div>
            </div>
          </div>
          <div className="text-[10px] text-slate-300 md:text-right shrink-0">
            <span className="text-amber-300 font-semibold">Current Aircraft Action: Unknown</span>
            <div className="text-slate-400">
              {isDisconnected ? 'No live link to confirm aircraft behaviour' : 'Telemetry degraded/stale; verify link health'}
            </div>
          </div>
        </div>
      )}

      {/* 3. Flight Primary Telemetry Readouts (4 Compact Metric Cards) */}
      <PrimaryFlightDisplay />

      {/* 4. Main Three-Column Flight Cockpit (~23 / 52 / 25 on desktop, responsive reflow below xl) */}
      <div
        data-testid="cockpit-grid"
        className="grid grid-cols-1 lg:grid-cols-[minmax(0,62fr)_minmax(300px,38fr)] xl:grid-cols-[minmax(265px,23fr)_minmax(0,52fr)_minmax(290px,25fr)] gap-3 items-start"
      >
        {/* Left Column (~23% on xl+): Companion Detail Panel 1 — Telemetry Integrity & Details */}
        <div
          data-testid="cockpit-left"
          className="min-w-0 order-3 lg:order-3 lg:col-span-2 xl:col-span-1 xl:order-1"
        >
          <TelemetryHealthPanel onNavigateTab={navigate} />
        </div>

        {/* Centre Column (~52% on xl+): Satellite-Hybrid 2D Map with VEGAPilot-01 Overlay */}
        <div
          data-testid="cockpit-center"
          className="min-w-0 order-1 lg:order-1 xl:order-2"
        >
          <GcsGpsMap
            ref={mapRef}
            initialProvider="google_hybrid"
            heightClass="h-[360px] sm:h-[400px] lg:h-[420px] xl:h-[430px] 2xl:h-[480px]"
            showHudOverlays={true}
            onWaypointMoved={handleWaypointMoved}
            onMapClickWaypointAdd={handleAddWaypoint}
            onDeleteWaypoint={handleDeleteWaypoint}
            onNavigateSettings={() => navigate('settings')}
            className="shadow-xl border-slate-800"
          />
        </div>

        {/* Right Column (~25% on xl+): Operator Controls above Expandable Attitude Indicator */}
        <div
          data-testid="cockpit-right"
          className="min-w-0 order-2 lg:order-2 xl:order-3 space-y-3"
        >
          <OperatorControlPanel />

          <div
            ref={attitudeSectionRef}
            data-testid="expandable-attitude-section"
            className="bg-slate-900 border border-slate-800 rounded-lg overflow-hidden"
          >
            <button
              ref={attitudeToggleRef}
              type="button"
              aria-expanded={attitudeExpanded}
              onClick={() => setAttitudeExpanded((prev) => !prev)}
              className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-slate-800/60 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
            >
              <span className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-200">
                <Compass className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                <span>Attitude Indicator</span>
              </span>
              <span className="flex items-center gap-2 font-mono text-[11px] text-slate-300">
                {!attitudeExpanded && (
                  <span className="hidden sm:inline text-slate-400">
                    R {telemetry.attitude.roll_deg !== null && telemetry.attitude.roll_deg !== undefined ? `${telemetry.attitude.roll_deg.toFixed(1)}°` : '--'} · P {telemetry.attitude.pitch_deg !== null && telemetry.attitude.pitch_deg !== undefined ? `${telemetry.attitude.pitch_deg.toFixed(1)}°` : '--'} · H {telemetry.attitude.yaw_deg !== null && telemetry.attitude.yaw_deg !== undefined ? `${telemetry.attitude.yaw_deg.toFixed(0)}°` : '--'}
                  </span>
                )}
                <ChevronDown
                  className={`w-4 h-4 text-slate-400 transition-transform ${attitudeExpanded ? 'rotate-180' : ''}`}
                />
              </span>
            </button>

            {attitudeExpanded && (
              <div className="border-t border-slate-800/80 p-2 bg-slate-950/40">
                <ArtificialHorizon
                  rollDeg={telemetry.attitude.roll_deg}
                  pitchDeg={telemetry.attitude.pitch_deg}
                  yawDeg={telemetry.attitude.yaw_deg}
                  isStale={isStale}
                />
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 5. Safe Visible Cockpit Shortcuts (non-flight actions only) */}
      <div
        data-testid="cockpit-shortcuts-bar"
        className="flex flex-wrap items-center justify-between gap-2 bg-slate-900/75 border border-slate-800 rounded-lg px-3 py-2 font-mono text-[11px]"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-conn-shortcut="true"
            onClick={() => setQuickConnOpen(true)}
            className="px-2.5 py-1 rounded bg-slate-950 hover:bg-slate-800 border border-slate-700 text-cyan-300 font-semibold flex items-center gap-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
          >
            <Plug className="w-3.5 h-3.5" />
            <span>Open Connection Setup</span>
          </button>
          <button
            type="button"
            disabled={lat === null || lon === null}
            onClick={() => mapRef.current?.recenterOnDrone()}
            className="px-2.5 py-1 rounded bg-slate-950 hover:bg-slate-800 disabled:opacity-40 border border-slate-700 text-slate-200 font-semibold flex items-center gap-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
          >
            <Crosshair className="w-3.5 h-3.5 text-cyan-400" />
            <span>Recenter Map</span>
          </button>
          <button
            type="button"
            onClick={() => mapRef.current?.fitMission()}
            className="px-2.5 py-1 rounded bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 font-semibold flex items-center gap-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5 text-amber-400" />
            <span>Fit Mission</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('diagnostics')}
            className="px-2.5 py-1 rounded bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 font-semibold flex items-center gap-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
          >
            <Radio className="w-3.5 h-3.5 text-emerald-400" />
            <span>Open Diagnostics</span>
          </button>
          <button
            ref={eventsToggleRef}
            type="button"
            aria-expanded={eventsExpanded}
            aria-controls="cockpit-events-drawer"
            onClick={() => setEventsExpanded((prev) => !prev)}
            className={`px-2.5 py-1 rounded border font-semibold flex items-center gap-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer ${
              eventsExpanded
                ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40'
                : 'bg-slate-950 hover:bg-slate-800 text-slate-200 border-slate-700'
            }`}
          >
            <ScrollText className="w-3.5 h-3.5 text-cyan-400" />
            <span>View Events</span>
            {alerts.length > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-slate-800 text-[10px] text-slate-300">
                {alerts.length}
              </span>
            )}
          </button>
        </div>

        <button
          type="button"
          onClick={() => navigate('missions')}
          className="px-2.5 py-1 rounded bg-slate-950 hover:bg-slate-800 border border-slate-800 text-cyan-300 hover:text-cyan-200 font-semibold flex items-center gap-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
        >
          <span>Open Missions</span>
          <ExternalLink className="w-3 h-3" />
        </button>
      </div>

      {/* 6. Companion Detail Panel 2: Compact Mission & Readiness Summary Row + Expanded Drawer */}
      <div
        ref={missionPanelRef}
        data-testid="mission-readiness-panel"
        className="bg-slate-900 border border-slate-800 rounded-lg overflow-hidden font-mono"
      >
        <div className="px-3 py-2 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 min-w-0">
            <div className="flex items-center gap-1.5 text-slate-200 font-bold uppercase tracking-wider">
              <Route className="w-4 h-4 text-cyan-400 shrink-0" />
              <span>Mission &amp; Readiness</span>
            </div>

            <div className="text-[11px] text-slate-300">
              <span className="text-slate-400">Phase:</span>{' '}
              <strong className={isDisconnected ? 'text-amber-300' : 'text-cyan-300'}>{currentPhaseLabel}</strong>
            </div>

            <div className="text-[11px] text-slate-300">
              <span className="text-slate-400">Next WP:</span>{' '}
              <strong className="text-slate-100">{nextWaypointLabel}</strong>
            </div>

            <div className="text-[11px] text-slate-300 flex items-center gap-1.5">
              <span className="text-slate-400">Progress:</span>{' '}
              <strong className="text-slate-100">{progressPct}%</strong>
              <span className="w-12 h-1.5 rounded-full bg-slate-950 border border-slate-800 overflow-hidden inline-block">
                <span
                  className="block h-full bg-cyan-400 transition-all"
                  style={{ width: `${Math.min(100, Math.max(0, progressPct))}%` }}
                />
              </span>
            </div>

            <div className="text-[11px] text-slate-300">
              <span className="text-slate-400">Dist Home:</span>{' '}
              <strong className="text-emerald-300">{distToHomeDisplay}</strong>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <span
              className={`px-2 py-0.5 rounded border text-[10px] font-bold flex items-center gap-1 ${
                preflightEval.isTechReady
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                  : preflightEval.hasFail
                  ? 'bg-red-500/15 text-red-300 border-red-500/40'
                  : 'bg-amber-500/15 text-amber-300 border-amber-500/40'
              }`}
              title="Technical GCS telemetry readiness check summary"
            >
              <ShieldCheck className="w-3 h-3 shrink-0" />
              <span>TECH: {preflightEval.overallState}</span>
            </span>

            <span
              className="px-2 py-0.5 rounded border border-slate-700 bg-slate-950 text-slate-300 text-[10px] font-bold"
              title="Organiser range clearance is an external human sign-off and is never inferred from telemetry"
            >
              {preflightEval.organiserClearanceLabel}
            </span>

            <button
              ref={missionToggleRef}
              type="button"
              aria-expanded={missionExpanded}
              aria-controls="mission-readiness-details"
              onClick={() => setMissionExpanded((prev) => !prev)}
              className="px-2.5 py-1 rounded bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 text-[11px] font-bold flex items-center gap-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
            >
              <span>Mission &amp; Readiness Details</span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-cyan-400 transition-transform ${missionExpanded ? 'rotate-180' : ''}`}
              />
            </button>
          </div>
        </div>

        {missionExpanded && (
          <div
            id="mission-readiness-details"
            data-testid="mission-readiness-details"
            className="border-t border-slate-800 p-3 space-y-3 bg-slate-950/40"
          >
            <TacticalMissionTimeline
              waypoints={waypoints}
              currentWaypointIndex={currentWaypointIndex}
              homePosition={homePosition}
              isMissionActive={isMissionActive}
            />

            <GcsGpsStatusPanel />

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <SensorHealthWidget />
              <SafetyFailsafePanel />
            </div>

            <PreFlightCheckPanel />

            <div className="flex items-center justify-between pt-1 border-t border-slate-800/70 text-[11px] text-slate-400">
              <span>Full waypoint editing, geofence setup, and LoRa/MAVLink mission upload live in Missions.</span>
              <button
                type="button"
                onClick={() => navigate('missions')}
                className="text-cyan-300 hover:text-cyan-200 font-bold flex items-center gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 rounded px-1 cursor-pointer"
              >
                <span>Open Missions Page</span>
                <ExternalLink className="w-3 h-3" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 7. Expandable Events & Routine Connection History Drawer */}
      {eventsExpanded && (
        <div
          ref={eventsDrawerRef}
          id="cockpit-events-drawer"
          data-testid="cockpit-events-drawer"
          className="bg-slate-900 border border-slate-800 rounded-lg p-3 space-y-3 font-mono"
        >
          <div className="flex items-center justify-between border-b border-slate-800 pb-2">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-200">
              <ScrollText className="w-4 h-4 text-cyan-400" />
              <span>Events &amp; Routine Connection History</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => navigate('telemetry')}
                className="text-[11px] text-cyan-300 hover:text-cyan-200 flex items-center gap-1 px-2 py-0.5 rounded border border-slate-800 bg-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
              >
                <span>Telemetry Logs</span>
                <ExternalLink className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setEventsExpanded(false);
                  eventsToggleRef.current?.focus();
                }}
                className="text-[11px] text-slate-300 hover:text-white px-2 py-0.5 rounded border border-slate-700 bg-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <ActivityEventLog />

            {/* Routine Connection & Session Notifications History (replaces blocking corner toast spam) */}
            <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-3 flex flex-col justify-between">
              <div className="flex items-center justify-between pb-2 mb-2 border-b border-slate-800">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-200">
                  Connection &amp; Stream Notifications
                </span>
                {alerts.length > 0 && (
                  <button
                    type="button"
                    onClick={clearAlerts}
                    className="text-[10px] text-slate-400 hover:text-rose-300 flex items-center gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 rounded px-1 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" /> Clear
                  </button>
                )}
              </div>

              <div className="bg-slate-950/90 rounded border border-slate-800/80 max-h-44 overflow-y-auto divide-y divide-slate-800/60 text-xs">
                {alerts.length === 0 ? (
                  <div className="p-4 text-center text-slate-500 text-[11px]">
                    No connection notifications recorded this session.
                  </div>
                ) : (
                  alerts.map((al) => (
                    <div key={al.id} className="p-2 space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                            al.type === 'ERROR' || al.type === 'WARNING'
                              ? 'bg-red-500/10 text-red-300 border-red-500/30'
                              : al.type === 'GAP'
                              ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                              : al.type === 'RECOVERY'
                              ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                              : 'bg-sky-500/10 text-sky-300 border-sky-500/30'
                          }`}
                        >
                          {al.type}
                        </span>
                        <span className="text-[10px] text-slate-500">
                          {new Date(al.timestamp).toLocaleTimeString()}
                        </span>
                      </div>
                      <div className="text-[11px] font-bold text-slate-200">{al.title}</div>
                      <div className="text-[10px] text-slate-400">{al.message}</div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default DashboardPage;
