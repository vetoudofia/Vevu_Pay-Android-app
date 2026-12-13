// src/hooks/useSingleDeviceSession.ts
import { useEffect, useRef } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { toast } from 'sonner';
import { supabase, clearSupabaseClientStorage } from '@/lib/supabase';

const SESSION_KEY = 'vevupay_active_session_id';

export function useSingleDeviceSession(userId?: string) {
  const navigate = useNavigate();
  const kickingOutRef = useRef(false);

  useEffect(() => {
    if (!userId) return;
    kickingOutRef.current = false;

    const forceLogoutNewDevice = async () => {
      if (kickingOutRef.current) return;
      kickingOutRef.current = true;

      localStorage.removeItem(SESSION_KEY);
      await supabase.auth.signOut({ scope: 'local' });
      clearSupabaseClientStorage({ includeAccountKeys: true });

      toast.error('New device login detected', {
        description: 'Your account was signed in on another device.',
      });

      navigate({ to: '/auth', replace: true });
    };

    const verifySessionMatches = async () => {
      const localSessionId = localStorage.getItem(SESSION_KEY);
      if (!localSessionId) return;

      const { data, error } = await supabase
        .from('profiles')
        .select('active_session_id')
        .eq('id', userId)
        .maybeSingle();

      if (error || !data?.active_session_id) return;

      if (data.active_session_id !== localSessionId) {
        await forceLogoutNewDevice();
      }
    };

    // 1. Check immediately on mount and whenever the app/tab comes back into focus
    void verifySessionMatches();
    const onFocus = () => void verifySessionMatches();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void verifySessionMatches();
      }
    };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);

    // 2. Instant kick-out via Supabase Realtime when another device overwrites active_session_id
    const channel = supabase
      .channel(`single-session-${userId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'profiles',
          filter: `id=eq.${userId}`,
        },
        (payload) => {
          const updatedId = (payload.new as { active_session_id?: string | null })
            ?.active_session_id;
          const localSessionId = localStorage.getItem(SESSION_KEY);

          if (updatedId && localSessionId && updatedId !== localSessionId) {
            void forceLogoutNewDevice();
          }
        }
      )
      .subscribe();

    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      void supabase.removeChannel(channel);
    };
  }, [userId, navigate]);
}
