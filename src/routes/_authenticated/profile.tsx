// src/routes/_authenticated/profile.tsx
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Loader2,
  User,
  Mail,
  Shield,
  ChevronRight,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/lib/supabase";

export const Route = createFileRoute("/_authenticated/profile")({
  head: () => ({ meta: [{ title: "Profile — VevuPay" }] }),
  component: ProfilePage,
});

function ProfilePage() {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<any>(null);
  const [devices, setDevices] = useState<any[]>([]);

  useEffect(() => {
    const fetchProfile = async () => {
      if (!user) {
        setLoading(false);
        return;
      }

      try {
        const [{ data, error }, { data: devs }] = await Promise.all([
          supabase
            .from("profiles")
            .select("*")
            .eq("id", user.id)
            .maybeSingle(),
          supabase
            .from("user_devices")
            .select("*")
            .eq("user_id", user.id)
            .order("last_used", { ascending: false }),
        ]);

        if (error) {
          console.error("Profile fetch error:", error);
          toast.error(error.message || "Failed to load profile");
        } else {
          setProfile(data);
        }

        setDevices(devs || []);
      } catch (err: any) {
        console.error("Error fetching profile:", err);
        toast.error(err?.message || "Failed to load profile");
      } finally {
        setLoading(false);
      }
    };

    fetchProfile();
  }, [user]);

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  const isVerified = !!profile?.is_verified;

  return (
    <div className="mx-auto max-w-2xl px-4 py-6">
      <h1 className="text-2xl font-bold mb-6">Profile</h1>

      {/* Profile Card */}
      <div className="surface p-6 mb-6 text-center">
        <div className="mx-auto w-20 h-20 rounded-full bg-gradient-to-r from-blue-500 to-green-500 flex items-center justify-center text-white text-3xl font-bold mb-4">
          {profile?.full_name?.charAt(0)?.toUpperCase() ||
            user?.email?.charAt(0)?.toUpperCase() ||
            "U"}
        </div>

        <div className="flex items-center justify-center gap-2 mb-1">
          <h2 className="text-xl font-bold">
            {profile?.full_name || "User"}
          </h2>
          {isVerified ? (
            <span title="Verified Account">
              <CheckCircle2 className="h-5 w-5 text-green-500" />
            </span>
          ) : (
            <span title="Unverified Account">
              <AlertTriangle className="h-5 w-5 text-amber-500" />
            </span>
          )}
        </div>

        <p className="text-sm text-muted-foreground">
          {profile?.email || user?.email}
        </p>

        {profile?.referral_code && (
          <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
            <div className="inline-flex items-center gap-2 bg-secondary/40 px-4 py-1.5 rounded-full text-sm">
              <Sparkles className="h-3.5 w-3.5 text-yellow-500" />
              <span className="text-muted-foreground">
                Referral Code:
              </span>
              <span className="font-mono font-bold">
                {profile.referral_code}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Account Verification Status Box (Shown if not verified) */}
      {!isVerified && (
        <div className="surface p-4 mb-4 border border-amber-500/30 bg-amber-500/5">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-amber-500/10">
                <AlertTriangle className="h-5 w-5 text-amber-500" />
              </div>
              <div>
                <p className="text-sm font-medium">Account Not Verified</p>
                <p className="text-xs text-muted-foreground">
                  Verify your email address to unlock full platform features.
                </p>
              </div>
            </div>

            <button
              onClick={() => navigate({ to: "/verify-account" })}
              className="rounded-lg bg-primary px-4 py-2 text-xs font-medium text-primary-foreground hover:opacity-95 whitespace-nowrap"
            >
              Verify Now
            </button>
          </div>
        </div>
      )}

      {/* Password Security Settings */}
      <button
        onClick={() => navigate({ to: "/security" })}
        className="surface p-4 w-full flex items-center justify-between hover:border-primary transition"
      >
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-blue-500/10">
            <Shield className="h-5 w-5 text-blue-500" />
          </div>

          <div className="text-left">
            <p className="font-medium">Security Settings</p>
            <p className="text-xs text-muted-foreground">
              Manage your account password
            </p>
          </div>
        </div>

        <ChevronRight className="h-5 w-5 text-muted-foreground" />
      </button>

      {/* Profile Information */}
      <div className="surface p-4 mt-4">
        <div className="flex items-center gap-3 p-2">
          <User className="h-4 w-4 text-muted-foreground" />

          <div className="flex-1">
            <p className="text-xs text-muted-foreground">
              Full Name
            </p>
            <p className="text-sm">
              {profile?.full_name || "Not set"}
            </p>
          </div>
        </div>

        <div className="divider-soft" />

        <div className="flex items-center gap-3 p-2">
          <Mail className="h-4 w-4 text-muted-foreground" />

          <div className="flex-1">
            <p className="text-xs text-muted-foreground">
              Email
            </p>
            <p className="text-sm">
              {profile?.email || user?.email}
            </p>
          </div>
        </div>
      </div>

      {/* Trusted Devices */}
      {devices.length > 0 && (
        <div className="surface p-4 mt-4">
          <p className="text-xs font-medium text-muted-foreground mb-2">
            Trusted Devices
          </p>

          <div className="space-y-1">
            {devices.slice(0, 3).map((device: any) => (
              <div
                key={device.id}
                className="flex items-center justify-between text-sm py-1 border-b border-border/30"
              >
                <span className="truncate max-w-[70%]">
                  {device.device_name || "Unknown Device"}
                </span>

                <span className="text-xs text-muted-foreground">
                  {device.last_used
                    ? new Date(device.last_used).toLocaleDateString()
                    : ""}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="mt-6 p-3 rounded-lg bg-secondary/20 text-xs text-muted-foreground text-center">
        <p>
          Account created:{" "}
          {profile?.created_at
            ? new Date(profile.created_at).toLocaleDateString()
            : "N/A"}
        </p>
      </div>
    </div>
  );
}
