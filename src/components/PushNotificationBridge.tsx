// src/components/PushNotificationBridge.tsx
import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Capacitor } from "@capacitor/core";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import {
  attachPushNotificationListeners,
  PUSH_RECEIVED_EVENT,
  type PushReceivedDetail,
  syncAndroidPushTokenIfPermitted,
} from "@/native/device-registration";

export function PushNotificationBridge() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!user || !Capacitor.isNativePlatform()) return;

    void attachPushNotificationListeners((path) => {
      navigate({ to: path as "/dashboard" });
    });

    void syncAndroidPushTokenIfPermitted();

    const handleReceived = (event: Event) => {
      const customEvent = event as CustomEvent<PushReceivedDetail>;
      const detail = customEvent.detail;
      if (!detail) return;

      const link =
        typeof detail.data?.link === "string" &&
        detail.data.link.startsWith("/") &&
        !detail.data.link.startsWith("//")
          ? detail.data.link
          : "/notifications";

      toast(detail.title || "VevuPay", {
        description: detail.body || undefined,
        action: {
          label: "Open",
          onClick: () => navigate({ to: link as "/dashboard" }),
        },
      });

      void queryClient.invalidateQueries({ queryKey: ["notifications", user.id] });
      void queryClient.invalidateQueries({ queryKey: ["unread-notifications", user.id] });
    };

    window.addEventListener(PUSH_RECEIVED_EVENT, handleReceived);
    return () => {
      window.removeEventListener(PUSH_RECEIVED_EVENT, handleReceived);
    };
  }, [user?.id, navigate, queryClient]);

  return null;
}
