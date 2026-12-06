import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle, X } from 'lucide-react';
import { useAlertStore, type AlertItem } from '../stores/useAlertStore';

const TOAST_AUTO_DISMISS_MS = 6000;

/**
 * Non-blocking transient toast renderer for urgent non-routine stream alerts (GAP / WARNING / ERROR).
 * Routine INFO & RECOVERY notifications remain in the Events & Connection History drawer rather than blocking the cockpit.
 */
export const GapRecoveryToast: React.FC = () => {
  const { alerts } = useAlertStore();
  const [dismissedIds, setDismissedIds] = useState<Record<string, boolean>>({});
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(interval);
  }, []);

  const visibleToasts = alerts
    .filter((alert) => {
      if (alert.type === 'INFO' || alert.type === 'RECOVERY') return false;
      if (dismissedIds[alert.id]) return false;
      return nowMs - alert.timestamp < TOAST_AUTO_DISMISS_MS;
    })
    .slice(0, 2);

  if (visibleToasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-4 left-4 z-40 flex flex-col gap-2 max-w-xs pointer-events-none"
    >
      {visibleToasts.map((alert: AlertItem) => {
        const isGap = alert.type === 'GAP';
        const borderClass = isGap
          ? 'border-amber-500/50 bg-slate-950/95 text-amber-300'
          : 'border-red-500/50 bg-slate-950/95 text-red-300';
        const icon = isGap ? (
          <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
        ) : alert.type === 'WARNING' || alert.type === 'ERROR' ? (
          <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
        ) : (
          <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0" />
        );

        return (
          <div
            key={alert.id}
            role="status"
            className={`pointer-events-auto border rounded-lg p-2.5 shadow-xl backdrop-blur transition-all duration-200 ${borderClass}`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2 min-w-0">
                {icon}
                <div className="min-w-0">
                  <div className="text-[11px] font-bold font-mono tracking-wide truncate">
                    {alert.title}
                  </div>
                  <div className="text-[10px] text-slate-300 mt-0.5 line-clamp-2">{alert.message}</div>
                </div>
              </div>
              <button
                type="button"
                aria-label={`Dismiss ${alert.title}`}
                onClick={() => setDismissedIds((prev) => ({ ...prev, [alert.id]: true }))}
                className="text-slate-400 hover:text-slate-200 p-0.5 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
};
