import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Cpu,
  Menu,
  Pin,
  PinOff,
  Power,
  Radio,
  RefreshCw,
  Sliders,
  X,
} from 'lucide-react';
import { useAlertStore } from '../stores/useAlertStore';
import { useConnectionStore } from '../stores/useConnectionStore';
import { useDataHealthStore } from '../stores/useDataHealthStore';
import { useMissionStore } from '../stores/useMissionStore';
import { useTelemetryStore } from '../stores/useTelemetryStore';
import {
  fetchNetworkConfig,
  updateNetworkConfig,
} from '../services/apiService';
import { wsClient } from '../services/websocketService';
import type { VehicleSource } from '../types/telemetry';
import {
  executeQuickConnectionAction,
  useSharedQuickConnectionDecision,
} from '../utils/connectionActions';
import {
  formatLastContactText,
  getConnectionStageLabel,
  getDataSourceLabel,
  getVehicleSourceLabel,
  NAV_ITEMS,
} from '../utils/connectionHeader';
import { formatLatencyMs, resolveEffectiveLatency } from '../utils/latency';

interface NavbarProps {
  currentTab: string;
  onSelectTab: (tab: string) => void;
}

type NavOpenMode = 'closed' | 'hover' | 'pinned';

export const Navbar: React.FC<NavbarProps> = ({ currentTab, onSelectTab }) => {
  const {
    wsStatus,
    isWsConnected,
    vehicleStatus,
    connectionStage,
    vehicleSource,
    requestedSource,
    sourceSwitchStatus,
    sourceSwitchMessage,
    dataSource,
    expectedSystemId,
    expectedComponentId,
    observedSystemId,
    observedComponentId,
    observedEndpoint,
    identityMismatch,
    mismatchReason,
    mockGnssActive,
    isQuickConnOpen: connOpen,
    isQuickConnPinned: connPinned,
    quickConnBusy: connActionBusy,
    quickConnFeedback: connFeedback,
    networkConfigSnapshot: networkCfg,
    setQuickConnOpen: setConnOpen,
    setQuickConnPinned: setConnPinned,
    setQuickConnFeedback: setConnFeedback,
    setNetworkConfigSnapshot: setNetworkCfg,
    setSourceSwitchPending,
    setSourceSwitchSuccess,
    setSourceSwitchError,
  } = useConnectionStore();
  const { health } = useDataHealthStore();
  const { activeMissionId, setUploadStatus, clearFlightTrail } = useMissionStore();
  const { telemetry } = useTelemetryStore();
  const { addAlert } = useAlertStore();

  const [isTogglingWs, setIsTogglingWs] = useState(false);

  // 1. Navigation dropdown state (pointer-hover + click/tap/keyboard)
  const [navOpenMode, setNavOpenMode] = useState<NavOpenMode>('closed');
  const navContainerRef = useRef<HTMLDivElement | null>(null);
  const navTriggerRef = useRef<HTMLButtonElement | null>(null);
  const navItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const navHoverTimerRef = useRef<number | null>(null);
  const hoverOpenedAtRef = useRef<number>(0);

  // 2. Simulation dropdown state (Local Simulator / Remote Simulator)
  const [simMenuOpen, setSimMenuOpen] = useState(false);
  const simMenuRef = useRef<HTMLDivElement | null>(null);
  const simTriggerRef = useRef<HTMLButtonElement | null>(null);
  const simItemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // 3. Shared Quick Connection Popover refs
  const connPopoverRef = useRef<HTMLDivElement | null>(null);
  const connTriggerRef = useRef<HTMLButtonElement | null>(null);

  const isNavOpen = navOpenMode !== 'closed';
  const currentNavItem = NAV_ITEMS.find((n) => n.id === currentTab) || NAV_ITEMS[0];

  const loadNetworkSnapshot = useCallback(async () => {
    try {
      const cfg = await fetchNetworkConfig();
      setNetworkCfg(cfg);
    } catch {
      // Keep last known config snapshot or null
    }
  }, [setNetworkCfg]);

  useEffect(() => {
    if (connOpen) {
      void loadNetworkSnapshot();
    }
  }, [connOpen, vehicleSource, loadNetworkSnapshot]);

  // Global keyboard support: Escape closes menus/unpinned popover; Alt+C toggles quick connection popover
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (navOpenMode !== 'closed') {
          setNavOpenMode('closed');
          navTriggerRef.current?.focus();
        }
        if (simMenuOpen) {
          setSimMenuOpen(false);
          simTriggerRef.current?.focus();
        }
        if (connOpen && !connPinned) {
          setConnOpen(false);
          connTriggerRef.current?.focus();
        }
      } else if (e.altKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        setConnOpen(!connOpen);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [navOpenMode, simMenuOpen, connOpen, connPinned, setConnOpen]);

  // Outside pointer/click dismissal
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if ((target as Element)?.closest?.('[data-conn-shortcut="true"]')) {
        return;
      }
      if (navOpenMode !== 'closed' && navContainerRef.current && !navContainerRef.current.contains(target)) {
        setNavOpenMode('closed');
      }
      if (simMenuOpen && simMenuRef.current && !simMenuRef.current.contains(target)) {
        setSimMenuOpen(false);
      }
      if (
        connOpen &&
        !connPinned &&
        connPopoverRef.current &&
        !connPopoverRef.current.contains(target) &&
        connTriggerRef.current &&
        !connTriggerRef.current.contains(target)
      ) {
        setConnOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [navOpenMode, simMenuOpen, connOpen, connPinned, setConnOpen]);

  useEffect(() => {
    return () => {
      if (navHoverTimerRef.current) window.clearTimeout(navHoverTimerRef.current);
    };
  }, []);

  const clearHoverTimer = () => {
    if (navHoverTimerRef.current) {
      window.clearTimeout(navHoverTimerRef.current);
      navHoverTimerRef.current = null;
    }
  };

  const handleNavMouseEnter = () => {
    clearHoverTimer();
    if (navOpenMode === 'closed') {
      hoverOpenedAtRef.current = Date.now();
      setNavOpenMode('hover');
    }
  };

  const handleNavMouseLeave = () => {
    clearHoverTimer();
    if (navOpenMode === 'hover') {
      navHoverTimerRef.current = window.setTimeout(() => {
        setNavOpenMode((prev) => (prev === 'hover' ? 'closed' : prev));
      }, 140);
    }
  };

  const handleNavTriggerClick = () => {
    clearHoverTimer();
    if (navOpenMode === 'pinned') {
      setNavOpenMode('closed');
    } else if (navOpenMode === 'hover' && Date.now() - hoverOpenedAtRef.current > 250) {
      setNavOpenMode('closed');
    } else {
      setNavOpenMode('pinned');
    }
  };

  const handleNavTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (navOpenMode === 'closed') {
        setNavOpenMode('pinned');
        window.requestAnimationFrame(() => navItemRefs.current[0]?.focus());
      } else {
        setNavOpenMode('closed');
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setNavOpenMode('pinned');
      window.requestAnimationFrame(() => navItemRefs.current[0]?.focus());
    }
  };

  const handleNavItemKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      navItemRefs.current[(idx + 1) % NAV_ITEMS.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      navItemRefs.current[(idx - 1 + NAV_ITEMS.length) % NAV_ITEMS.length]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      navItemRefs.current[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      navItemRefs.current[NAV_ITEMS.length - 1]?.focus();
    }
  };

  const handleSelectNavItem = (tabId: string) => {
    setNavOpenMode('closed');
    onSelectTab(tabId);
  };

  // Source Selection (Requests backend profile update; never starts simulator or flight)
  const handleSelectVehicleSource = async (targetSource: VehicleSource) => {
    setSimMenuOpen(false);
    if (sourceSwitchStatus === 'PENDING') return;

    const targetLabel = getVehicleSourceLabel(targetSource);
    setSourceSwitchPending(
      targetSource,
      `Requesting ${targetLabel} (currently confirmed: ${getVehicleSourceLabel(vehicleSource)})...`
    );
    setConnFeedback(null);
    setConnOpen(true);

    try {
      const res = await updateNetworkConfig({
        vehicle_source: targetSource,
        operation_mode: targetSource === 'REAL_ARIES' ? 'HARDWARE' : 'SIMULATOR',
        json_recovery_enabled: targetSource === 'REAL_ARIES' ? false : undefined,
      });

      const confirmedSource: VehicleSource = res?.config?.vehicle_source || targetSource;
      const confirmedMode: string = res?.config?.operation_mode || (confirmedSource === 'REAL_ARIES' ? 'HARDWARE' : 'SIMULATOR');
      setSourceSwitchSuccess(
        confirmedSource,
        confirmedMode,
        `${getVehicleSourceLabel(confirmedSource)} confirmed. Waiting passively for MAVLink heartbeat.`
      );
      setUploadStatus('NOT_UPLOADED', '');
      clearFlightTrail();
      await loadNetworkSnapshot();

      addAlert({
        type: 'INFO',
        title: `SOURCE CONFIRMED: ${getVehicleSourceLabel(confirmedSource).toUpperCase()}`,
        message:
          confirmedSource === 'REAL_ARIES'
            ? 'Real ARIES profile active (Autonomous mission workflow). Simulator, replay, and mock GNSS locked out; listening passively.'
            : `${getVehicleSourceLabel(confirmedSource)} profile active. No simulator or mission was started.`,
      });
    } catch (err: any) {
      const msg = err?.message || `Failed to switch source to ${targetLabel}`;
      setSourceSwitchError(msg);
      addAlert({
        type: 'WARNING',
        title: 'SOURCE SWITCH FAILED',
        message: `${msg}. Confirmed source remains ${getVehicleSourceLabel(vehicleSource)}.`,
      });
    }
  };

  const handleToggleWs = async () => {
    if (isTogglingWs) return;
    setIsTogglingWs(true);
    try {
      await wsClient.toggle();
    } finally {
      setIsTogglingWs(false);
    }
  };

  const quickAction = useSharedQuickConnectionDecision();

  const handleQuickAction = () =>
    executeQuickConnectionAction({
      onNavigateSettings: () => onSelectTab('settings'),
      closePopoverIfUnpinned: true,
    });

  // Top-right permanent telemetry health readouts (no fabricated estimates when empty/disconnected)
  const isVehicleDisconnected = vehicleStatus === 'DISCONNECTED';
  const isReplay = dataSource === 'REPLAY';
  const hasMeasuredTelemetry = !isVehicleDisconnected && !isReplay && health.received_packets > 0;

  const packetAgeSec =
    hasMeasuredTelemetry && health.last_packet_age_ms !== null && health.last_packet_age_ms >= 0
      ? (health.last_packet_age_ms / 1000).toFixed(2)
      : '--';

  const rawLatency =
    hasMeasuredTelemetry &&
    health.transport_latency_ms !== null &&
    health.transport_latency_ms !== undefined
      ? resolveEffectiveLatency(
          health.transport_latency_ms,
          telemetry.source_timestamp,
          telemetry.received_at,
          health.jitter_ms
        )
      : null;
  const latencyDisplay = formatLatencyMs(rawLatency, {
    isDisconnected: !hasMeasuredTelemetry,
    showUnit: true,
  });

  const getConfirmedSourceBadge = () => {
    if (sourceSwitchStatus === 'PENDING' && requestedSource) {
      return (
        <span
          title={`Requested ${getVehicleSourceLabel(requestedSource)}; confirmed remains ${getVehicleSourceLabel(vehicleSource)}`}
          className="flex items-center gap-1.5 px-2 py-1 rounded-full text-[10px] font-mono font-bold bg-amber-500/15 text-amber-300 border border-amber-500/40"
        >
          <RefreshCw className="w-3 h-3 animate-spin" />
          <span>REQ: {getVehicleSourceLabel(requestedSource).toUpperCase()}</span>
        </span>
      );
    }

    if (dataSource === 'HARDWARE') {
      return (
        <span
          title="Confirmed Real ARIES Hardware Telemetry Source"
          className="px-2 py-1 rounded-full text-[10px] font-mono font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/40"
        >
          SRC: HARDWARE
        </span>
      );
    }
    if (dataSource === 'REMOTE_SIMULATOR') {
      return (
        <span
          title="Confirmed Remote Simulator Telemetry Source"
          className="px-2 py-1 rounded-full text-[10px] font-mono font-bold bg-violet-500/15 text-violet-300 border border-violet-500/40"
        >
          SRC: REMOTE SIMULATOR
        </span>
      );
    }
    if (dataSource === 'SIMULATOR') {
      return (
        <span
          title="Confirmed Local Simulator Telemetry Source"
          className="px-2 py-1 rounded-full text-[10px] font-mono font-bold bg-indigo-500/15 text-indigo-300 border border-indigo-500/40"
        >
          SRC: LOCAL SIM{mockGnssActive ? ' + MOCK GNSS' : ''}
        </span>
      );
    }
    if (dataSource === 'REPLAY') {
      return (
        <span
          title="Historical SQLite Session Replay"
          className="px-2 py-1 rounded-full text-[10px] font-mono font-bold bg-sky-500/15 text-sky-300 border border-sky-500/40"
        >
          SRC: REPLAY
        </span>
      );
    }
    if (dataSource === 'MOCK_GNSS' || mockGnssActive) {
      return (
        <span
          title="Mock GNSS Injector Active"
          className="px-2 py-1 rounded-full text-[10px] font-mono font-bold bg-amber-500/15 text-amber-300 border border-amber-500/40"
        >
          SRC: MOCK GNSS
        </span>
      );
    }
    return (
      <span
        title={`Profile: ${getVehicleSourceLabel(vehicleSource)} (no confirmed packets yet)`}
        className="px-2 py-1 rounded-full text-[10px] font-mono font-bold bg-slate-800 text-slate-300 border border-slate-700"
      >
        SRC: UNKNOWN ({vehicleSource === 'REAL_ARIES' ? 'ARIES' : vehicleSource === 'REMOTE_SIMULATOR' ? 'REMOTE SIM' : 'LOCAL SIM'})
      </span>
    );
  };

  const getVehicleLinkTriggerContent = () => {
    if (isReplay) {
      return {
        cls: 'bg-sky-500/10 text-sky-300 border-sky-500/30',
        dot: 'bg-sky-400',
        text: 'REPLAY STREAM',
      };
    }
    if (!isWsConnected) {
      return {
        cls: 'bg-slate-900 text-slate-400 border-slate-700',
        dot: 'bg-slate-500',
        text: 'VEHICLE: UNKNOWN (WS OFF)',
      };
    }
    if (identityMismatch) {
      return {
        cls: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
        dot: 'bg-rose-400',
        text: 'ID / ENDPOINT MISMATCH',
      };
    }
    switch (vehicleStatus) {
      case 'LIVE':
        return {
          cls: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30',
          dot: 'bg-emerald-500 animate-pulse',
          text: telemetry.last_heartbeat_at ? 'VEHICLE LIVE' : 'PACKETS LIVE (NO HB)',
        };
      case 'DEGRADED':
        return {
          cls: 'bg-amber-500/10 text-amber-400 border-amber-500/30',
          dot: 'bg-amber-500',
          text: 'VEHICLE DEGRADED',
        };
      case 'STALE':
        return {
          cls: 'bg-orange-500/10 text-orange-400 border-orange-500/30',
          dot: 'bg-orange-500',
          text: 'VEHICLE STALE',
        };
      default:
        return {
          cls: 'bg-red-500/10 text-red-400 border-red-500/30',
          dot: 'bg-red-500',
          text: health.received_packets > 0 ? 'VEHICLE LINK LOST' : 'NO AIRCRAFT HEARTBEAT',
        };
    }
  };

  const linkBadge = getVehicleLinkTriggerContent();
  const isSimSelected = vehicleSource === 'LOCAL_SIMULATOR' || vehicleSource === 'REMOTE_SIMULATOR';
  const isRealSelected = vehicleSource === 'REAL_ARIES';

  return (
    <header className="border-b border-slate-800 bg-slate-950/90 backdrop-blur sticky top-0 z-50">
      <div className="max-w-[1720px] mx-auto px-3 sm:px-4 py-2 flex flex-wrap items-center justify-between gap-2">
        {/* Left: Compact Brand + Hover/Click Dropdown Navigation + Source Switch */}
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <img
              src="/yeti-logo.png"
              alt="YETI Logo"
              className="h-7 w-auto max-w-[60px] object-contain rounded border border-cyan-500/30 bg-slate-950/80"
            />
            <div className="hidden lg:block leading-tight">
              <div className="flex items-center gap-1.5">
                <span className="font-bold text-xs tracking-wider text-slate-100">VEGAPILOT GCS</span>
              </div>
              <div className="text-[10px] text-slate-400 font-mono flex items-center gap-1.5">
                <span>{telemetry.drone_id}</span>
                <span>•</span>
                <span className="text-cyan-400 truncate max-w-[120px]">{activeMissionId}</span>
              </div>
            </div>
          </div>

          {/* Navigation Drop-down (Hover on top nav area OR click/tap/Enter/Space) */}
          <div
            ref={navContainerRef}
            className="relative"
            onMouseEnter={handleNavMouseEnter}
            onMouseLeave={handleNavMouseLeave}
          >
            <button
              ref={navTriggerRef}
              type="button"
              aria-haspopup="menu"
              aria-expanded={isNavOpen}
              aria-controls="gcs-nav-menu"
              onClick={handleNavTriggerClick}
              onKeyDown={handleNavTriggerKeyDown}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs font-medium transition cursor-pointer ${
                isNavOpen
                  ? 'bg-slate-800 border-cyan-500/50 text-cyan-300'
                  : 'bg-slate-900 border-slate-700/80 text-slate-100 hover:border-slate-600'
              }`}
            >
              <Menu className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
              <span className="truncate max-w-[160px]">{currentNavItem.label}</span>
              <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform ${isNavOpen ? 'rotate-180' : ''}`} />
            </button>

            {isNavOpen && (
              <div className="absolute left-0 top-full pt-1 z-50 w-60">
                <div
                  id="gcs-nav-menu"
                  role="menu"
                  aria-label="GCS Sections"
                  className="bg-slate-900 border border-slate-700 rounded-lg shadow-2xl py-1.5 font-sans"
                >
                  {NAV_ITEMS.map((item, idx) => {
                    const isCurrent = currentTab === item.id;
                    return (
                      <button
                        key={item.id}
                        ref={(el) => {
                          navItemRefs.current[idx] = el;
                        }}
                        type="button"
                        role="menuitem"
                        aria-current={isCurrent ? 'page' : undefined}
                        onClick={() => handleSelectNavItem(item.id)}
                        onKeyDown={(e) => handleNavItemKeyDown(e, idx)}
                        className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between transition cursor-pointer ${
                          isCurrent
                            ? 'bg-cyan-950/50 text-cyan-300 font-semibold'
                            : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                        }`}
                      >
                        <span>{item.label}</span>
                        {isCurrent && <Check className="w-3.5 h-3.5 text-cyan-400" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Visible Simulation vs Real Aircraft Controls */}
          <div className="flex items-center gap-1 bg-slate-900/90 border border-slate-800 rounded-lg p-0.5 font-mono">
            {/* Simulation Selector (Local Simulator / Remote Simulator) */}
            <div ref={simMenuRef} className="relative">
              <button
                ref={simTriggerRef}
                type="button"
                aria-haspopup="menu"
                aria-expanded={simMenuOpen}
                aria-controls="gcs-sim-source-menu"
                disabled={sourceSwitchStatus === 'PENDING'}
                onClick={() => setSimMenuOpen((prev) => !prev)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setSimMenuOpen(true);
                    window.requestAnimationFrame(() => simItemRefs.current[0]?.focus());
                  }
                }}
                className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-bold whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50 ${
                  isSimSelected
                    ? 'bg-indigo-600/30 text-indigo-200 border border-indigo-500/50'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
                title="Select simulation source (Local Simulator or Remote Simulator)"
              >
                <span>
                  Simulation
                  {isSimSelected
                    ? vehicleSource === 'REMOTE_SIMULATOR'
                      ? ' · Remote'
                      : ' · Local'
                    : ''}
                </span>
                <ChevronDown className="w-3 h-3" />
              </button>

              {simMenuOpen && (
                <div
                  id="gcs-sim-source-menu"
                  role="menu"
                  aria-label="Simulation Sources"
                  className="absolute left-0 top-full mt-1 z-50 w-60 bg-slate-900 border border-slate-700 rounded-lg shadow-2xl py-1"
                >
                  <button
                    ref={(el) => {
                      simItemRefs.current[0] = el;
                    }}
                    type="button"
                    role="menuitem"
                    onClick={() => void handleSelectVehicleSource('LOCAL_SIMULATOR')}
                    className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between hover:bg-slate-800 cursor-pointer ${
                      vehicleSource === 'LOCAL_SIMULATOR' ? 'text-cyan-300 font-bold' : 'text-slate-200'
                    }`}
                  >
                    <div>
                      <div>Local Simulator</div>
                      <div className="text-[10px] text-slate-400 font-normal">Managed loopback rehearsal</div>
                    </div>
                    {vehicleSource === 'LOCAL_SIMULATOR' && <Check className="w-3.5 h-3.5 text-cyan-400" />}
                  </button>
                  <button
                    ref={(el) => {
                      simItemRefs.current[1] = el;
                    }}
                    type="button"
                    role="menuitem"
                    onClick={() => void handleSelectVehicleSource('REMOTE_SIMULATOR')}
                    className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between hover:bg-slate-800 cursor-pointer ${
                      vehicleSource === 'REMOTE_SIMULATOR' ? 'text-violet-300 font-bold' : 'text-slate-200'
                    }`}
                  >
                    <div>
                      <div>Remote Simulator</div>
                      <div className="text-[10px] text-slate-400 font-normal">Computer B via UDP / LoRa bridge</div>
                    </div>
                    {vehicleSource === 'REMOTE_SIMULATOR' && <Check className="w-3.5 h-3.5 text-violet-400" />}
                  </button>
                </div>
              )}
            </div>

            {/* Real Aircraft Button (ARIES v3 Profile + Autonomous Mission workflow) */}
            <button
              type="button"
              disabled={sourceSwitchStatus === 'PENDING'}
              onClick={() => void handleSelectVehicleSource('REAL_ARIES')}
              className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-bold whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-50 ${
                isRealSelected
                  ? 'bg-emerald-600/30 text-emerald-200 border border-emerald-500/50'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
              title="Switch to Real ARIES v3 hardware profile (Autonomous mission workflow; does not start flight)"
            >
              <Cpu className="w-3 h-3" />
              <span>Real Aircraft</span>
            </button>
          </div>
        </div>

        {/* Right: Permanently visible Transport Latency & Packet Age + Source + Vehicle Popover + Browser WS */}
        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
          {/* Always-visible Transport Latency & Packet Age */}
          <div className="flex items-center gap-2.5 text-[11px] font-mono bg-slate-900/70 border border-slate-800/80 rounded-md px-2.5 py-1">
            <div className="flex flex-col items-end leading-tight">
              <span className="text-[9px] text-slate-500 uppercase tracking-wider">Transport Latency</span>
              <span className="text-slate-200 font-semibold" data-testid="header-transport-latency">
                {latencyDisplay}
              </span>
            </div>
            <div className="w-[1px] h-5 bg-slate-800" />
            <div className="flex flex-col items-end leading-tight">
              <span className="text-[9px] text-slate-500 uppercase tracking-wider">Packet Age</span>
              <span
                data-testid="header-packet-age"
                className={`font-semibold ${
                  hasMeasuredTelemetry && health.status === 'LIVE' ? 'text-emerald-400' : 'text-slate-400'
                }`}
              >
                {packetAgeSec} {packetAgeSec !== '--' ? 's' : ''}
              </span>
            </div>
          </div>

          {/* Confirmed / Requested Aircraft Source Badge */}
          <div className="hidden xl:flex items-center">{getConfirmedSourceBadge()}</div>

          {/* Quick Connection Popover Trigger (Vehicle Link) */}
          <div className="relative">
            <button
              ref={connTriggerRef}
              type="button"
              aria-haspopup="dialog"
              aria-expanded={connOpen}
              aria-controls="gcs-quick-connection-popover"
              onClick={() => setConnOpen(!connOpen)}
              title="Open Quick Connection Details (Alt+C)"
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-mono font-bold border transition cursor-pointer ${linkBadge.cls}`}
            >
              {identityMismatch ? (
                <AlertTriangle className="w-3 h-3 shrink-0" />
              ) : (
                <span className={`w-2 h-2 rounded-full shrink-0 ${linkBadge.dot}`} />
              )}
              <span>{linkBadge.text}</span>
              <ChevronDown className="w-3 h-3 opacity-80" />
            </button>

            {connOpen && (
              <div
                id="gcs-quick-connection-popover"
                ref={connPopoverRef}
                role="dialog"
                aria-label="Vehicle Connection Details"
                className="absolute right-0 top-full mt-1.5 z-50 w-80 sm:w-96 bg-slate-900 border border-slate-700 rounded-xl shadow-2xl p-3.5 font-mono text-xs space-y-3"
              >
                <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                  <div>
                    <div className="font-bold text-slate-100 uppercase tracking-wider text-[11px]">
                      Connection Status &amp; Profile
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {getVehicleSourceLabel(vehicleSource)}
                      {vehicleSource === 'REAL_ARIES' ? ' • Autonomous mission workflow' : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-pressed={connPinned}
                      onClick={() => setConnPinned(!connPinned)}
                      title={connPinned ? 'Unpin popover' : 'Pin popover open'}
                      className={`px-2 py-1 rounded text-[10px] border flex items-center gap-1 cursor-pointer ${
                        connPinned
                          ? 'bg-cyan-950/60 border-cyan-500/50 text-cyan-300'
                          : 'bg-slate-800 border-slate-700 text-slate-300 hover:text-white'
                      }`}
                    >
                      {connPinned ? <Pin className="w-3 h-3" /> : <PinOff className="w-3 h-3" />}
                      <span>{connPinned ? 'Pinned' : 'Pin'}</span>
                    </button>
                    <button
                      type="button"
                      aria-label="Close connection popover"
                      onClick={() => {
                        setConnPinned(false);
                        setConnOpen(false);
                        connTriggerRef.current?.focus();
                      }}
                      className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Requested vs Confirmed Source Transition Banner */}
                {sourceSwitchStatus !== 'IDLE' && (
                  <div
                    className={`p-2 rounded border text-[11px] ${
                      sourceSwitchStatus === 'PENDING'
                        ? 'bg-amber-950/40 border-amber-500/40 text-amber-200'
                        : sourceSwitchStatus === 'ERROR'
                        ? 'bg-rose-950/40 border-rose-500/40 text-rose-200'
                        : 'bg-emerald-950/30 border-emerald-500/30 text-emerald-200'
                    }`}
                  >
                    {sourceSwitchStatus === 'PENDING' && requestedSource && (
                      <div>
                        <strong>Requested:</strong> {getVehicleSourceLabel(requestedSource)} •{' '}
                        <strong>Confirmed:</strong> {getVehicleSourceLabel(vehicleSource)}
                      </div>
                    )}
                    {sourceSwitchStatus === 'ERROR' && (
                      <div>
                        <strong>Switch Failed:</strong> {sourceSwitchMessage} (Confirmed:{' '}
                        {getVehicleSourceLabel(vehicleSource)})
                      </div>
                    )}
                    {sourceSwitchStatus === 'SUCCESS' && (
                      <div>
                        <strong>Confirmed:</strong> {getVehicleSourceLabel(vehicleSource)}
                      </div>
                    )}
                  </div>
                )}

                {/* Profile, Link State, IDs, Last Contact */}
                <div className="space-y-1.5 text-[11px]">
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-400">Confirmed Source:</span>
                    <span className="text-slate-100 font-bold">{getDataSourceLabel(dataSource)}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-400">Vehicle Link Stage:</span>
                    <span className="text-cyan-300 font-bold">
                      {getConnectionStageLabel(connectionStage)} ({vehicleStatus})
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-400">Browser Connection:</span>
                    <span className={isWsConnected ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                      Browser WS: {isWsConnected ? 'ONLINE' : wsStatus}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-400">Last Contact:</span>
                    <span className="text-slate-200">
                      {formatLastContactText(telemetry.last_heartbeat_at, health.last_packet_age_ms)}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-400">Link Endpoint:</span>
                    <span className="text-slate-200">
                      {networkCfg
                        ? `${networkCfg.telemetry_transport} ${networkCfg.gcs_bind_host}:${networkCfg.telemetry_port} → ${networkCfg.drone_ip}:${networkCfg.drone_port ?? networkCfg.telemetry_port}`
                        : `UDP (observed: ${observedEndpoint || 'none'})`}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-400">Sys / Comp ID:</span>
                    <span className="text-slate-200">
                      Exp {expectedSystemId}:{expectedComponentId} • Obs {observedSystemId ?? '--'}:
                      {observedComponentId ?? '--'}
                    </span>
                  </div>
                </div>

                {identityMismatch && mismatchReason && (
                  <div className="p-2 rounded bg-rose-950/40 border border-rose-500/40 text-rose-300 text-[10px]">
                    {mismatchReason}
                  </div>
                )}

                {connFeedback && (
                  <div className="p-2 rounded bg-slate-950 border border-slate-800 text-cyan-300 text-[10px]">
                    {connFeedback}
                  </div>
                )}

                {/* Next Useful Action */}
                <div className="pt-2 border-t border-slate-800 space-y-2">
                  <div className="text-[10px] text-slate-400">{quickAction.reason}</div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={connActionBusy}
                      onClick={() => void handleQuickAction()}
                      className="flex-1 py-1.5 px-3 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer"
                    >
                      {connActionBusy && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                      <span>{quickAction.label}</span>
                    </button>
                    {quickAction.kind !== 'OPEN_SETTINGS' && (
                      <button
                        type="button"
                        onClick={() => {
                          if (!connPinned) setConnOpen(false);
                          onSelectTab('settings');
                        }}
                        className="py-1.5 px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px] flex items-center gap-1 cursor-pointer"
                      >
                        <Sliders className="w-3 h-3" />
                        <span>Settings</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Separate Browser WebSocket Label & Toggle */}
          {isTogglingWs || wsStatus === 'CONNECTING' || wsStatus === 'DISCONNECTING' ? (
            <button
              type="button"
              disabled
              title="Updating browser WebSocket stream..."
              className="flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-mono font-semibold bg-sky-500/10 text-sky-400 border border-sky-500/30 cursor-wait"
            >
              <RefreshCw className="w-3 h-3 animate-spin text-sky-400" />
              <span>Browser: {wsStatus === 'DISCONNECTING' ? 'CLOSING' : 'CONNECTING'}</span>
            </button>
          ) : wsStatus === 'RECONNECTING' ? (
            <button
              type="button"
              onClick={handleToggleWs}
              title="Browser WebSocket reconnecting • Click to cancel"
              className="flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-mono font-semibold bg-sky-500/10 hover:bg-sky-500/20 text-sky-400 border border-sky-500/30 cursor-pointer"
            >
              <Radio className="w-3 h-3 animate-pulse" />
              <span>Browser: RETRYING</span>
            </button>
          ) : isWsConnected ? (
            <button
              type="button"
              onClick={handleToggleWs}
              title="Browser WebSocket connected • Click to disconnect browser stream (does not stop simulator)"
              className="flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-mono font-semibold bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700 cursor-pointer"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              <span>Browser WS: ON</span>
              <span className="inline-flex items-center gap-0.5 text-[9px] text-rose-400 bg-rose-950/60 px-1 rounded border border-rose-500/30">
                <Power className="w-2.5 h-2.5" />
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleToggleWs}
              title="Browser WebSocket disconnected • Click to reconnect browser stream"
              className="flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-mono font-semibold bg-slate-900 hover:bg-slate-800 text-rose-300 border border-rose-500/30 cursor-pointer"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
              <span>Browser WS: OFF</span>
              <span className="inline-flex items-center gap-0.5 text-[9px] text-emerald-400 bg-emerald-950/60 px-1 rounded border border-emerald-500/30">
                <Power className="w-2.5 h-2.5" />
              </span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
