import { useEffect, useState, useCallback } from 'react';
import { WifiOff, RefreshCw, AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';

export type NetworkState = 'online' | 'offline' | 'poor';

export function isNetworkError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }
  const msg =
    typeof err === 'string'
      ? err
      : err instanceof Error
        ? err.message
        : typeof err === 'object' && err !== null && 'message' in err
          ? String((err as { message?: unknown }).message ?? '')
          : '';

  return /failed to fetch|networkerror|network request failed|load failed|err_internet_disconnected|err_network_changed|timed out|timeout|aborted/i.test(
    msg
  );
}

export function getFriendlyConnectionMessage(err?: unknown): string {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'No internet connection. Check your mobile data or Wi-Fi and try again.';
  }
  if (err && isNetworkError(err)) {
    return 'Poor network connection. The request could not complete—please try again.';
  }
  return 'Poor network or no internet connection. Please check your connection and try again.';
}

export function ensureOnlineBeforeAction(): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    toast.error(
      'No internet connection. Please connect to the internet and try again.'
    );
    return false;
  }
  return true;
}

export function NetworkStatusGuard({
  pingUrl = '/favicon.ico',
}: {
  pingUrl?: string;
}) {
  const [status, setStatus] = useState<NetworkState>(() =>
    typeof navigator !== 'undefined' && navigator.onLine === false
      ? 'offline'
      : 'online'
  );
  const [checking, setChecking] = useState(false);

  const checkConnectivity = useCallback(async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setStatus('offline');
      return;
    }

    setChecking(true);
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 4000);

    try {
      const res = await fetch(`${pingUrl}?_=${Date.now()}`, {
        method: 'HEAD',
        cache: 'no-store',
        signal: controller.signal,
      });
      setStatus(res.ok || res.status < 500 ? 'online' : 'poor');
    } catch {
      setStatus(
        typeof navigator !== 'undefined' && navigator.onLine === false
          ? 'offline'
          : 'poor'
      );
    } finally {
      window.clearTimeout(timeoutId);
      setChecking(false);
    }
  }, [pingUrl]);

  useEffect(() => {
    const handleOffline = () => setStatus('offline');
    const handleOnline = () => {
      void checkConnectivity();
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setStatus('offline');
    }

    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [checkConnectivity]);

  if (status === 'online') return null;

  const isOffline = status === 'offline';

  return (
    <div
      role="status"
      aria-live="assertive"
      className="fixed bottom-4 left-1/2 z-50 w-[92%] max-w-md -translate-x-1/2 rounded-2xl border border-amber-500/40 bg-slate-950/95 px-4 py-3 text-white shadow-2xl backdrop-blur-md"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          {isOffline ? (
            <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          ) : (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          )}
          <div className="text-xs leading-snug">
            <p className="font-bold text-white">
              {isOffline
                ? 'No Internet Connection'
                : 'Poor Network Connection'}
            </p>
            <p className="mt-0.5 text-slate-300">
              {isOffline
                ? 'You are offline. Reconnect to continue using VevuPay.'
                : 'Your connection is weak or unstable. Actions may fail or time out.'}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void checkConnectivity()}
          disabled={checking}
          className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] font-bold text-cyan-300 transition hover:bg-slate-800 disabled:opacity-50"
        >
          <RefreshCw className={`h-3 w-3 ${checking ? 'animate-spin' : ''}`} />
          {checking ? 'Checking' : 'Retry'}
        </button>
      </div>
    </div>
  );
}
