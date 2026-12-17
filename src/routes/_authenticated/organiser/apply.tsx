// src/routes/_authenticated/organiser/apply.tsx
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import {
  ArrowLeft,
  Building2,
  CheckCircle2,
  Clock,
  AlertTriangle,
  Ban,
  Loader2,
  Send,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/lib/supabase";

export const Route = createFileRoute("/_authenticated/organiser/apply")({
  head: () => ({ meta: [{ title: "Organiser Application — VevuPay" }] }),
  component: OrganiserApplyPage,
});

interface OrganiserAppRow {
  id: string;
  applicant_type: "individual" | "business";
  display_name: string;
  business_name: string | null;
  cac_number: string | null;
  contact_email: string;
  contact_phone: string | null;
  bio: string | null;
  website_or_social: string | null;
  status: "pending" | "info_requested" | "approved" | "rejected";
  reapplication_allowed: boolean | null;
  admin_notes: string | null;
  created_at: string;
  updated_at: string;
}

function OrganiserApplyPage() {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [existingOrg, setExistingOrg] = useState<any>(null);
  const [latestApp, setLatestApp] = useState<OrganiserAppRow | null>(null);

  const [applicantType, setApplicantType] = useState<"individual" | "business">(
    "individual",
  );
  const [displayName, setDisplayName] = useState("");
  const [businessName, setBusinessName] = useState("");
  const [cacNumber, setCacNumber] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [bio, setBio] = useState("");
  const [websiteOrSocial, setWebsiteOrSocial] = useState("");

  const loadState = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const [{ data: org }, { data: apps, error: appErr }] = await Promise.all([
        supabase
          .from("ticketing_organisers")
          .select("id, display_name, status, suspension_reason")
          .eq("user_id", user.id)
          .maybeSingle(),
        supabase
          .from("organiser_applications")
          .select("*")
          .eq("applicant_id", user.id)
          .order("created_at", { ascending: false })
          .limit(1),
      ]);

      if (appErr) throw appErr;

      setExistingOrg(org);
      const current = apps && apps.length > 0 ? (apps[0] as OrganiserAppRow) : null;
      setLatestApp(current);

      if (current) {
        setApplicantType(current.applicant_type);
        setDisplayName(current.display_name || "");
        setBusinessName(current.business_name || "");
        setCacNumber(current.cac_number || "");
        setContactEmail(current.contact_email || user.email || "");
        setContactPhone(current.contact_phone || "");
        setBio(current.bio || "");
        setWebsiteOrSocial(current.website_or_social || "");
      } else {
        setContactEmail(user.email || "");
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to load organiser application status");
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const canSubmitNewOrResubmit = useCallback(() => {
    if (existingOrg?.status === "approved") return false;
    if (existingOrg?.status === "suspended" || existingOrg?.status === "revoked") {
      return false;
    }
    if (!latestApp) return true;
    if (latestApp.status === "info_requested") return true;
    if (latestApp.status === "rejected") {
      return latestApp.reapplication_allowed !== false;
    }
    return false;
  }, [existingOrg, latestApp]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;

    if (!displayName.trim() || !contactEmail.trim()) {
      toast.error("Please enter your organiser display name and contact email.");
      return;
    }

    if (applicantType === "business" && !businessName.trim()) {
      toast.error("Please provide your registered business name.");
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        applicant_id: user.id,
        applicant_type: applicantType,
        display_name: displayName.trim(),
        business_name:
          applicantType === "business" ? businessName.trim() : businessName.trim() || null,
        cac_number: cacNumber.trim() || null,
        contact_email: contactEmail.trim().toLowerCase(),
        contact_phone: contactPhone.trim() || null,
        bio: bio.trim() || null,
        website_or_social: websiteOrSocial.trim() || null,
        status: "pending" as const,
        updated_at: new Date().toISOString(),
      };

      if (
        latestApp &&
        (latestApp.status === "info_requested" || latestApp.status === "rejected")
      ) {
        const { error } = await supabase
          .from("organiser_applications")
          .update(payload)
          .eq("id", latestApp.id)
          .eq("applicant_id", user.id);

        if (error) throw error;
        toast.success("Application updated and resubmitted for review.");
      } else {
        const { error } = await supabase
          .from("organiser_applications")
          .insert(payload);

        if (error) throw error;
        toast.success("Organiser application submitted!");
      }

      await loadState();
    } catch (err: any) {
      toast.error(err?.message || "Could not submit application");
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  const allowForm = canSubmitNewOrResubmit();

  return (
    <div className="mx-auto max-w-2xl px-4 py-6 space-y-6">
      <button
        type="button"
        onClick={() => navigate({ to: "/tickets" as any })}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to Events
      </button>

      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <Building2 className="h-6 w-6 text-primary" />
          Become a VevuPay Event Organiser
        </h1>
        <p className="text-xs text-muted-foreground mt-1">
          Create and manage events, sell paid or free tickets, track your separate ticketing balance, and withdraw proceeds via Paystack.
        </p>
      </div>

      {/* Current Account / Application Banner */}
      {existingOrg?.status === "approved" ? (
        <div className="surface rounded-2xl p-5 border border-emerald-500/40 space-y-3">
          <div className="flex items-center gap-2 text-emerald-400 font-bold text-sm">
            <CheckCircle2 className="h-5 w-5" />
            Organiser Account Approved
          </div>
          <p className="text-xs text-muted-foreground">
            Your organiser profile ({existingOrg.display_name}) is active and approved.
          </p>
          <button
            type="button"
            onClick={() => navigate({ to: "/organiser" as any })}
            className="rounded-xl bg-brand-gradient px-4 py-2.5 text-xs font-semibold text-primary-foreground"
          >
            Open Organiser Dashboard
          </button>
        </div>
      ) : existingOrg?.status === "suspended" || existingOrg?.status === "revoked" ? (
        <div className="surface rounded-2xl p-5 border border-destructive/40 space-y-2">
          <div className="flex items-center gap-2 text-destructive font-bold text-sm">
            <Ban className="h-5 w-5" />
            Organiser Account {existingOrg.status === "suspended" ? "Suspended" : "Revoked"}
          </div>
          {existingOrg.suspension_reason && (
            <p className="text-xs text-muted-foreground">
              Reason: {existingOrg.suspension_reason}
            </p>
          )}
        </div>
      ) : latestApp ? (
        <div className="surface rounded-2xl p-5 border border-border space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Latest Application Status
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/15 px-3 py-1 text-xs font-bold uppercase text-primary">
              {latestApp.status === "pending" && <Clock className="h-3.5 w-3.5" />}
              {latestApp.status === "info_requested" && (
                <AlertTriangle className="h-3.5 w-3.5" />
              )}
              {latestApp.status === "rejected" && <Ban className="h-3.5 w-3.5" />}
              {latestApp.status.replace("_", " ")}
            </span>
          </div>

          <p className="text-sm font-semibold">{latestApp.display_name}</p>

          {latestApp.admin_notes && (
            <div className="rounded-xl bg-secondary/40 p-3 text-xs text-foreground">
              <strong>Reviewer Note:</strong> {latestApp.admin_notes}
            </div>
          )}

          {latestApp.status === "rejected" &&
            latestApp.reapplication_allowed === false && (
              <p className="text-xs text-destructive">
                Reapplication is not currently permitted on this application.
              </p>
            )}
        </div>
      ) : null}

      {/* Application / Resubmission Form */}
      {allowForm && (
        <form onSubmit={(e) => void handleSubmit(e)} className="surface rounded-2xl p-5 space-y-4">
          <h2 className="text-base font-bold">
            {latestApp ? "Update & Resubmit Application" : "Submit Organiser Application"}
          </h2>

          <div className="grid grid-cols-2 gap-2">
            {(
              [
                { value: "individual", label: "Individual Organiser" },
                { value: "business", label: "Registered Business / Org" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setApplicantType(opt.value)}
                className={`rounded-xl border py-2.5 text-xs font-semibold transition ${
                  applicantType === opt.value
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-border bg-card text-muted-foreground"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold">
                Public Organiser / Brand Name *
              </label>
              <input
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="e.g. Vevu Live / Brand Name"
                className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold">
                Contact Email *
              </label>
              <input
                type="email"
                required
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
                placeholder="events@example.com"
                className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm"
              />
            </div>

            {applicantType === "business" && (
              <>
                <div>
                  <label className="mb-1 block text-xs font-semibold">
                    Business / Company Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                    placeholder="Registered business name"
                    className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold">
                    CAC / Registration Number (Optional)
                  </label>
                  <input
                    type="text"
                    value={cacNumber}
                    onChange={(e) => setCacNumber(e.target.value)}
                    placeholder="RC / BN number"
                    className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm"
                  />
                </div>
              </>
            )}

            <div>
              <label className="mb-1 block text-xs font-semibold">
                Phone Number
              </label>
              <input
                type="tel"
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
                placeholder="+234..."
                className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold">
                Website or Social Handle
              </label>
              <input
                type="text"
                value={websiteOrSocial}
                onChange={(e) => setWebsiteOrSocial(e.target.value)}
                placeholder="https://instagram.com/..."
                className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold">
              Event Experience &amp; Plans
            </label>
            <textarea
              rows={3}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder="Tell us about the types of events you host or plan to host..."
              className="w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-2 rounded-xl bg-brand-gradient px-6 py-3 text-sm font-semibold text-primary-foreground shadow-lg transition hover:opacity-95 disabled:opacity-50"
          >
            {submitting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            {latestApp ? "Resubmit Application" : "Submit Application"}
          </button>
        </form>
      )}
    </div>
  );
}
