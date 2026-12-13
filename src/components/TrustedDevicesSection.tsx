import { useCallback, useEffect, useState } from 'react';
import { Laptop, Smartphone, Trash2, Loader2, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase';

interface TrustedDeviceRow {
  device_id: string;
  device_label: string | null;
  verified_at: string;
  last_used_at: string;
}

const DEVICE_ID_STORAGE_KEY = 'vevupay_device_id';

function getCurrentDeviceId(): string {
  try {
    return localStorage.getItem(DEVICE_ID_STORAGE_KEY)?.trim() || '';
  } catch {
    return '';
  }
}

function formatDate(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return 'Unknown';
  return new Intl.DateTimeFormat('en-NG', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(parsed);
}

export function TrustedDevicesSection({ userId }: { userId: string }) {
  const [devices, setDevices] = useState<TrustedDeviceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const currentDeviceId = getCurrentDeviceId();

  const loadDevices = useCallback(async () => {
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from('trusted_devices')
        .select('device_id, device_label, verified_at, last_used_at')
        .eq('user_id', userId)
        .order('last_used_at', { ascending: false });

      if (error) throw error;
      setDevices(data ?? []);
    } catch (err: any) {
      toast.error(err?.message || 'Could not load trusted devices.');
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    if (userId) {
      loadDevices();
    }
  }, [userId, loadDevices]);

  const handleRevokeDevice = async (targetDeviceId: string) => {
    if (revokingId) return;
    setRevokingId(targetDeviceId);

    try {
      const { error } = await supabase
        .from('trusted_devices')
        .delete()
        .eq('user_id', userId)
        .eq('device_id', targetDeviceId);

      if (error) throw error;

      setDevices((prev) =>
        prev.filter((item) => item.device_id !== targetDeviceId)
      );

      if (targetDeviceId === currentDeviceId) {
        toast.info(
          'Current device removed from trusted devices. Next login from this device will require a new email OTP.'
        );
      } else {
        toast.success('Trusted device revoked.');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to revoke device.');
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <div className="surface space-y-4 p-5 sm:p-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold">
            <ShieldCheck className="h-5 w-5 text-primary" />
            Trusted Devices
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Devices verified with an email code can sign in without a new-device
            OTP prompt, even if your network IP changes.
          </p>
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-8 text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" />
        </div>
      ) : devices.length === 0 ? (
        <p className="rounded-xl border border-border bg-secondary/40 p-4 text-sm text-muted-foreground">
          No trusted devices recorded yet.
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {devices.map((device) => {
            const isCurrent =
              Boolean(currentDeviceId) && device.device_id === currentDeviceId;
            const label = device.device_label || 'Registered Device';
            const isMobile = /android|ios|mobile|phone/i.test(label);
            const Icon = isMobile ? Smartphone : Laptop;

            return (
              <li
                key={device.device_id}
                className="flex items-center justify-between gap-4 p-4"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="truncate text-sm font-semibold">
                      {label}
                    </span>
                    {isCurrent && (
                      <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-semibold text-primary">
                        This device
                      </span>
                    )}
                  </div>
                  <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                    ID: {device.device_id.slice(0, 8)}...
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Verified {formatDate(device.verified_at)} · Last active{' '}
                    {formatDate(device.last_used_at)}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => handleRevokeDevice(device.device_id)}
                  disabled={revokingId === device.device_id}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs font-semibold text-destructive transition hover:bg-destructive/20 disabled:opacity-50"
                >
                  {revokingId === device.device_id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="h-3.5 w-3.5" />
                  )}
                  Revoke
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
