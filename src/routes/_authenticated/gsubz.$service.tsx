// src/routes/_authenticated/gsubz.$service.tsx
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Loader2, AlertCircle, CheckCircle, ShieldAlert, KeyRound,
  ArrowLeft, Search, Gamepad2, Gift, Globe, GraduationCap, Fingerprint,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { callEdgeFunction, supabase } from "@/lib/supabase";
import { PageHeader } from "@/components/PageHeader";
import { SuccessScreen } from "@/components/SuccessScreen";
import { ErrorPopup } from "@/components/ErrorPopup";
import { isTransactionBiometricEnabled } from "@/lib/device-biometrics";

type GsubzService = "games" | "gift_cards" | "esim" | "education";

type Game = {
  gameID: number;
  name: string;
  image: string | null;
  note: string | null;
  lines: number;
  products: number;
  fromPrice: number;
};

type RequirementField = {
  field: string;
  label: string;
  type: string;
  required: boolean;
  options: string[] | null;
};

type Product = {
  productID: string;
  name: string;
  price: number;
  kind: "amount" | "pack";
  inStock: boolean | null;
};

type ProductLine = {
  lineID: number;
  name: string;
  region: string;
  requirements: RequirementField[];
  products: Product[];
};

type EsimCountry = {
  country: string;
  locationCodes: string;
  plans: number;
};

type EsimPackage = {
  packageCode: string;
  name: string;
  country: string;
  dataGB: number;
  duration: number;
  durationUnit: string;
  price: number;
  refundable: boolean;
  topUp: boolean;
};

type ExamPlan = {
  displayName: string;
  value: string;
  price: number;
};

type ExamService = {
  serviceID: string;
  displayName: string;
  plans: ExamPlan[];
  min_price_ngn: number | null;
};

type ConfirmPayload = {
  category: GsubzService;
  body: Record<string, unknown>;
  summaryLabel: string;
  cataloguePrice: number;
};

type PreviewData = {
  ok: true;
  preview: true;
  reference: string;
  category: string;
  product_name: string;
  amount_charged_ngn: number;
};

type BiometricResult = {
  device_id: string;
  challenge_id: string;
  nonce: string;
  signature: string;
  transaction_payload_hash: string;
};

const GSUBZ_CONFIG: Record<GsubzService, {
  label: string;
  blurb: string;
  Icon: typeof Gamepad2;
}> = {
  games: { label: "Game Top-Up", blurb: "Instant top-up for popular games.", Icon: Gamepad2 },
  gift_cards: { label: "Gift Cards", blurb: "Buy gift cards from top brands.", Icon: Gift },
  esim: { label: "eSIM", blurb: "Travel data plans for any destination.", Icon: Globe },
  education: { label: "Exam Pins", blurb: "WAEC, NECO, NABTEB and JAMB pins.", Icon: GraduationCap },
};

const getCleanErrorMessage = (err: any): string => {
  if (!err) return "An unknown error occurred";
  if (typeof err === "string") {
    try {
      const parsed = JSON.parse(err);
      if (parsed.error) return parsed.error;
      if (parsed.message) return parsed.message;
    } catch {
      return err;
    }
    return err;
  }
  let msg = err.message || err.toString() || "An unknown error occurred";
  const jsonMatch = msg.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed.error) return parsed.error;
      if (parsed.message) return parsed.message;
    } catch {
      // ignore
    }
  }
  return msg.replace(/^Server error: \d+ - /, "");
};

const createReference = (category: string) => {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  return `vvp_${category}_${suffix}`;
};

async function callCatalogue(params: Record<string, string>): Promise<any> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error("Not authenticated");

  const base = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const anon = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  if (!base || !anon) {
    throw new Error("Supabase environment variables are not configured.");
  }

  const url = new URL(`${base}/functions/v1/gsubz-catalogue-list`);
  for (const [k, v] of Object.entries(params)) {
    if (v) url.searchParams.set(k, v);
  }

  const res = await fetch(url.toString(), {
    method: "GET",
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      apikey: anon,
    },
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(
      (errBody as any)?.error ||
      (errBody as any)?.message ||
      `Request failed (${res.status})`,
    );
  }
  return res.json();
}

// ---------------------------------------------------------------------
// Biometric helpers — Android bridge
// ---------------------------------------------------------------------
function getBiometricBridge(): any {
  const w = window as any;
  return w.VevuPayAndroid || w.AndroidBiometric || w.Android || null;
}

function isBiometricBridgeAvailable(): boolean {
  const bridge = getBiometricBridge();
  if (!bridge) return false;
  return Boolean(
    bridge.signPurchase ||
    bridge.requestSignature ||
    bridge.requestBiometricSignature ||
    bridge.signBiometric ||
    bridge.signWithBiometric
  );
}

async function requestBiometricSignature(params: {
  payloadHash: string;
  reference: string;
  service: string;
  amount: number;
  userId: string;
  details: Record<string, unknown>;
}): Promise<BiometricResult | null> {
  const bridge = getBiometricBridge();
  if (!bridge) return null;

  const fn =
    bridge.signPurchase ||
    bridge.requestSignature ||
    bridge.requestBiometricSignature ||
    bridge.signBiometric ||
    bridge.signWithBiometric;
  if (typeof fn !== "function") return null;

  try {
    const raw = await Promise.resolve(
      fn.call(
        bridge,
        JSON.stringify({
          payloadHash: params.payloadHash,
          reference: params.reference,
          service: params.service,
          amount: params.amount,
          userId: params.userId,
          details: params.details,
        }),
      ),
    );

    const result = typeof raw === "string" ? JSON.parse(raw) : raw;

    if (
      !result ||
      !result.signature ||
      !result.device_id ||
      !result.challenge_id ||
      !result.nonce
    ) {
      return null;
    }

    return {
      device_id: result.device_id,
      challenge_id: result.challenge_id,
      nonce: result.nonce,
      signature: result.signature,
      transaction_payload_hash: params.payloadHash,
    };
  } catch (e) {
    console.warn("[Biometric] request failed:", e);
    return null;
  }
}

function buildAuthDetails(
  category: string,
  body: Record<string, unknown>,
): Record<string, unknown> {
  const customerInput =
    body.customer_input && typeof body.customer_input === "object"
      ? (body.customer_input as Record<string, unknown>)
      : {};

  if (category === "games" || category === "gift_cards") {
    return {
      category,
      gameID: String(body.gameID ?? body.game_id ?? "").trim(),
      productID: String(body.productID ?? body.product_id ?? "").trim(),
      ...customerInput,
    };
  }
  if (category === "esim") {
    return {
      category,
      locationCode: String(body.locationCode ?? body.location_code ?? "").trim(),
      packageCode: String(body.packageCode ?? body.package_code ?? "").trim(),
    };
  }
  if (category === "education" || category === "premium") {
    return {
      category,
      serviceID: String(body.serviceID ?? body.service_id ?? "").trim().toLowerCase(),
      plan: String(body.plan ?? "").trim(),
      phone: String(body.phone ?? customerInput.phone ?? "").trim(),
    };
  }
  return { category };
}

async function computePayloadHash(params: {
  userId: string;
  category: string;
  reference: string;
  amount: number;
  details: Record<string, unknown>;
}): Promise<string> {
  const canonical = JSON.stringify([
    "VEVUPAY-PURCHASE-AUTH-V1",
    params.userId,
    params.category,
    params.reference,
    Math.round(params.amount * 100),
    params.details,
  ]);
  const buf = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical),
  );
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export const Route = createFileRoute("/_authenticated/gsubz/$service")({
  head: ({ params }) => ({ meta: [{ title: `Buy ${params.service} — VevuPay` }] }),
  component: PurchaseGsubzPage,
});

function PurchaseGsubzPage() {
  const { service } = Route.useParams();
  const key = service as GsubzService;
  const cfg = GSUBZ_CONFIG[key];
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [pinContext, setPinContext] = useState<{
    reference: string;
    payload: ConfirmPayload;
    preview: PreviewData;
  } | null>(null);
  const [showPin, setShowPin] = useState(false);
  const [pin, setPin] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const [biometricError, setBiometricError] = useState<string | null>(null);
  const [biometricReason, setBiometricReason] = useState<string | null>(null);
  const [biometricInProgress, setBiometricInProgress] = useState(false);
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [showSuccess, setShowSuccess] = useState(false);
  const [successAmount, setSuccessAmount] = useState(0);
  const [apiError, setApiError] = useState<string | null>(null);
  const [pinSetupPromptOpen, setPinSetupPromptOpen] = useState(false);
  const [preparingPin, setPreparingPin] = useState(false);
  const pinInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setPinContext(null);
    setShowPin(false);
    setPin("");
    setPinError(null);
    setBiometricError(null);
    setBiometricReason(null);
    setBiometricInProgress(false);
    setBiometricAvailable(false);
    setApiError(null);
    setShowSuccess(false);
    setPinSetupPromptOpen(false);
  }, [key]);

  useEffect(() => {
    if (!showPin) return;

    let cancelled = false;
    setBiometricAvailable(false);
    setBiometricReason(null);
    setBiometricError(null);
    setBiometricInProgress(false);

    (async () => {
      let enabled = false;
      try {
        enabled = await isTransactionBiometricEnabled();
      } catch (err) {
        console.warn("[Biometric] gsubz isTransactionBiometricEnabled threw:", err);
        if (!cancelled) {
          setBiometricReason("Could not read biometric setting.");
        }
        return;
      }

      const bridge = getBiometricBridge();
      const bridgeReady = isBiometricBridgeAvailable();

      console.info("[Biometric] gsubz modal check", {
        enabled,
        bridgeReady,
        hasBridgeObject: Boolean(bridge),
        bridgeKeys: bridge ? Object.getOwnPropertyNames(bridge) : [],
      });

      if (cancelled) return;

      if (!enabled) {
        setBiometricReason("Transaction biometrics are off for this session/account.");
        setBiometricAvailable(false);
        return;
      }

      if (!bridgeReady) {
        setBiometricReason("Android biometric bridge is not attached in this WebView.");
        setBiometricAvailable(false);
        return;
      }

      setBiometricAvailable(true);
    })();

    return () => {
      cancelled = true;
    };
  }, [showPin]);

  const checkHasPin = async (): Promise<boolean> => {
    try {
      const res = await callEdgeFunction<any>("get-transaction-pin-status", {});
      return res?.hasPin === true;
    } catch {
      return true;
    }
  };

  const handleReadyForConfirm = async (payload: ConfirmPayload) => {
    if (preparingPin || submitting) return;
    setPreparingPin(true);
    try {
      const hasPin = await checkHasPin();
      if (!hasPin) {
        setPinSetupPromptOpen(true);
        return;
      }

      const reference = createReference(key);
      const preview = await callEdgeFunction<any>("gsubz-purchase", {
        ...payload.body,
        category: payload.category,
        reference,
        preview: true,
      });

      if (!preview?.ok || !preview?.preview || !preview?.amount_charged_ngn) {
        throw new Error(preview?.error || "Could not fetch current price");
      }

      setPinContext({
        reference,
        payload,
        preview: preview as PreviewData,
      });
      setPin("");
      setPinError(null);
      setBiometricError(null);
      setBiometricReason(null);
      setShowPin(true);
    } catch (err: any) {
      setApiError(getCleanErrorMessage(err));
    } finally {
      setPreparingPin(false);
    }
  };

  const finalizeSuccess = (amount: number) => {
    toast.success("Purchase successful!");
    setSuccessAmount(amount);
    setShowPin(false);
    setPin("");
    setBiometricError(null);
    setBiometricReason(null);
    setPinContext(null);
    setShowSuccess(true);
    queryClient.invalidateQueries({ queryKey: ["wallet", user?.id] });
    queryClient.invalidateQueries({ queryKey: ["transactions", user?.id] });
  };

  const executePurchaseWithPin = async () => {
    if (submitting || !pinContext) return;
    if (!/^\d{6}$/.test(pin)) {
      setPinError("PIN must be exactly 6 digits");
      return;
    }

    setSubmitting(true);
    setPinError(null);

    try {
      const res = await callEdgeFunction<any>("gsubz-purchase", {
        ...pinContext.payload.body,
        category: pinContext.payload.category,
        reference: pinContext.reference,
        expected_amount_charged_ngn: pinContext.preview.amount_charged_ngn,
        pin,
      });

      if (res?.ok) {
        finalizeSuccess(pinContext.preview.amount_charged_ngn);
        return;
      }

      const cleanMsg = getCleanErrorMessage(
        res?.error || res?.message || "Purchase failed",
      );

      if (cleanMsg.toLowerCase().includes("pin")) {
        setPin("");
        setPinError(cleanMsg);
        return;
      }

      setShowPin(false);
      setPin("");
      setPinContext(null);
      setApiError(cleanMsg);
    } catch (err: any) {
      setShowPin(false);
      setPin("");
      setPinContext(null);
      setApiError(getCleanErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const executePurchaseWithBiometric = async () => {
    if (submitting || biometricInProgress || !pinContext || !user) return;

    const biometricEnabled = await isTransactionBiometricEnabled();
    if (!biometricEnabled || !isBiometricBridgeAvailable()) {
      setBiometricAvailable(false);
      setBiometricError("Purchase biometrics are not enabled for this device. Use your Transaction PIN.");
      return;
    }

    setBiometricInProgress(true);
    setBiometricError(null);

    try {
      const category = pinContext.payload.category;
      const amount = pinContext.preview.amount_charged_ngn;
      const details = buildAuthDetails(category, pinContext.payload.body);

      const payloadHash = await computePayloadHash({
        userId: user.id,
        category,
        reference: pinContext.reference,
        amount,
        details,
      });

      const biometric = await requestBiometricSignature({
        payloadHash,
        reference: pinContext.reference,
        service: category,
        amount,
        userId: user.id,
        details,
      });

      if (!biometric) {
        setBiometricError("Biometric authentication failed or was cancelled.");
        return;
      }

      const res = await callEdgeFunction<any>("gsubz-purchase", {
        ...pinContext.payload.body,
        category,
        reference: pinContext.reference,
        expected_amount_charged_ngn: amount,
        device_id: biometric.device_id,
        challenge_id: biometric.challenge_id,
        nonce: biometric.nonce,
        signature: biometric.signature,
        transaction_payload_hash: biometric.transaction_payload_hash,
      });

      if (res?.ok) {
        finalizeSuccess(amount);
        return;
      }

      const cleanMsg = getCleanErrorMessage(
        res?.error || res?.message || "Purchase failed",
      );

      if (
        cleanMsg.toLowerCase().includes("biometric") ||
        cleanMsg.toLowerCase().includes("authorization")
      ) {
        setBiometricError(cleanMsg);
        return;
      }

      setShowPin(false);
      setPin("");
      setPinContext(null);
      setApiError(cleanMsg);
    } catch (err: any) {
      setBiometricError(getCleanErrorMessage(err));
    } finally {
      setBiometricInProgress(false);
    }
  };

  if (!cfg) {
    return (
      <div className="mx-auto max-w-lg">
        <PageHeader title="Unknown service" backTo="/dashboard" />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl pb-24">
      <PageHeader eyebrow="Buy" title={cfg.label} subtitle={cfg.blurb} />

      {key === "games" && <GamesFlow onReady={handleReadyForConfirm} busy={preparingPin} />}
      {key === "gift_cards" && <GiftCardsFlow onReady={handleReadyForConfirm} busy={preparingPin} />}
      {key === "esim" && <EsimFlow onReady={handleReadyForConfirm} busy={preparingPin} />}
      {key === "education" && <EducationFlow onReady={handleReadyForConfirm} busy={preparingPin} />}

      {showPin && pinContext && (
        <AuthModal
          amount={pinContext.preview.amount_charged_ngn}
          productName={pinContext.payload.summaryLabel}
          serviceLabel={cfg.label}
          pin={pin}
          setPin={setPin}
          pinError={pinError}
          biometricAvailable={biometricAvailable}
          biometricReason={biometricReason}
          biometricInProgress={biometricInProgress}
          biometricError={biometricError}
          submitting={submitting}
          onPinConfirm={executePurchaseWithPin}
          onBiometricTap={executePurchaseWithBiometric}
          onCancel={() => {
            if (submitting || biometricInProgress) return;
            setShowPin(false);
            setPin("");
            setPinError(null);
            setBiometricError(null);
            setBiometricReason(null);
            setPinContext(null);
          }}
          inputRef={pinInputRef}
        />
      )}

      {pinSetupPromptOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[110] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-sm rounded-3xl border border-border bg-card p-6 text-card-foreground shadow-2xl">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/15 text-primary">
              <KeyRound className="h-6 w-6" />
            </div>
            <h3 className="text-center text-lg font-bold text-foreground">
              Set up your PIN first
            </h3>
            <p className="mt-1.5 text-center text-sm text-muted-foreground">
              You need a 6-digit transaction PIN before completing this purchase.
            </p>
            <div className="mt-6 flex gap-3">
              <button
                type="button"
                onClick={() => setPinSetupPromptOpen(false)}
                className="flex-1 rounded-xl bg-secondary py-3 text-sm font-semibold text-foreground hover:bg-secondary/80"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setPinSetupPromptOpen(false);
                  navigate({ to: "/security", search: { setupPin: "1" } });
                }}
                className="flex-1 rounded-xl bg-primary py-3 text-sm font-bold text-primary-foreground shadow-md hover:opacity-95"
              >
                Setup
              </button>
            </div>
          </div>
        </div>
      )}

      <SuccessScreen
        isOpen={showSuccess}
        amount={successAmount}
        onClose={() => {
          setShowSuccess(false);
          navigate({ to: "/transactions" });
        }}
      />

      <ErrorPopup isOpen={!!apiError} message={apiError} onClose={() => setApiError(null)} />
    </div>
  );
}

// ── Games Flow ───────────────────────────────────────────────────────
function GamesFlow({
  onReady,
  busy,
}: {
  onReady: (payload: ConfirmPayload) => void;
  busy: boolean;
}) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [games, setGames] = useState<Game[]>([]);
  const [loadingGames, setLoadingGames] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedGame, setSelectedGame] = useState<Game | null>(null);
  const [lines, setLines] = useState<ProductLine[]>([]);
  const [loadingLines, setLoadingLines] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState<{
    line: ProductLine;
    product: Product;
  } | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [validating, setValidating] = useState(false);
  const [validated, setValidated] = useState<{
    name?: string;
    region?: string;
    ok: boolean;
  } | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoadingGames(true);
      try {
        const data = await callCatalogue({ domain: "games" });
        if (!cancelled) setGames(data.games ?? []);
      } catch (err: any) {
        if (!cancelled) toast.error(getCleanErrorMessage(err));
      } finally {
        if (!cancelled) setLoadingGames(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!selectedGame) return;
    let cancelled = false;
    (async () => {
      setLoadingLines(true);
      try {
        const data = await callCatalogue({
          domain: "games",
          action: "products",
          gameID: String(selectedGame.gameID),
        });
        if (!cancelled) setLines(data.lines ?? []);
      } catch (err: any) {
        if (!cancelled) toast.error(getCleanErrorMessage(err));
      } finally {
        if (!cancelled) setLoadingLines(false);
      }
    })();
    return () => { cancelled = true; };
  }, [selectedGame]);

  const filteredGames = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return games;
    return games.filter((g) => g.name.toLowerCase().includes(q));
  }, [games, searchQuery]);

  const validatePlayer = async () => {
    if (!selectedProduct) return;
    const { line, product } = selectedProduct;

    for (const req of line.requirements) {
      if (req.required && !fields[req.field]?.trim()) {
        setValidationError(`${req.label} is required`);
        return;
      }
    }

    setValidationError(null);
    setValidating(true);
    setValidated(null);

    try {
      const res = await callEdgeFunction<any>("gsubz-catalogue-list", {
        action: "validate",
        productID: product.productID,
        fields,
      });

      const ok =
        res?.status === "successful" ||
        res?.description === "PLAYER_FOUND" ||
        res?.code === 200 ||
        res?.code === "200";

      if (ok) {
        setValidated({
          name: res.playerName ?? undefined,
          region: res.region ?? undefined,
          ok: true,
        });
        toast.success(res.playerName ? `Verified: ${res.playerName}` : "Player verified");
      } else {
        setValidationError(
          res?.api_response ||
          res?.description ||
          res?.message ||
          "Could not verify this player ID. Please check and try again.",
        );
        setValidated({ ok: false });
      }
    } catch (err: any) {
      setValidationError(getCleanErrorMessage(err));
      setValidated({ ok: false });
    } finally {
      setValidating(false);
    }
  };

  const proceedToPurchase = () => {
    if (!selectedGame || !selectedProduct) return;
    const { line, product } = selectedProduct;
    const needsValidation = line.requirements.length > 0;
    if (needsValidation && !validated?.ok) {
      toast.error("Please validate the player ID first");
      return;
    }
    const label = line.region
      ? `${selectedGame.name} (${line.region}) · ${product.name}`
      : `${selectedGame.name} · ${product.name}`;
    onReady({
      category: "games",
      summaryLabel: label,
      cataloguePrice: product.price,
      body: {
        gameID: selectedGame.gameID,
        productID: product.productID,
        customer_input: fields,
      },
    });
  };

  const goBack = () => {
    if (step === 2) {
      setSelectedGame(null);
      setLines([]);
      setStep(1);
    } else if (step === 3) {
      setSelectedProduct(null);
      setFields({});
      setValidated(null);
      setValidationError(null);
      setStep(2);
    }
  };

  if (step === 1) {
    return (
      <div className="space-y-4">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search games…"
            className="input-field pl-10"
          />
        </div>

        {loadingGames ? (
          <div className="grid grid-cols-3 gap-3">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="aspect-square animate-pulse rounded-2xl bg-secondary/70" />
            ))}
          </div>
        ) : filteredGames.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-secondary/40 p-8 text-center">
            <p className="font-semibold text-foreground">No games found</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {searchQuery ? "Try a different search term." : "No games available right now."}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-3">
            {filteredGames.map((g) => (
              <button
                key={g.gameID}
                type="button"
                onClick={() => {
                  setSelectedGame(g);
                  setStep(2);
                }}
                className="flex flex-col items-center gap-2 rounded-2xl border border-border bg-secondary/60 p-3 transition hover:border-primary/50 hover:bg-secondary"
              >
                <div className="relative h-16 w-16 overflow-hidden rounded-xl bg-primary/10">
                  {g.image ? (
                    <img src={g.image} alt={g.name} className="h-full w-full object-cover" />
                  ) : (
                    <div className="grid h-full w-full place-items-center text-lg font-black text-primary">
                      {g.name.slice(0, 2).toUpperCase()}
                    </div>
                  )}
                </div>
                <p className="line-clamp-2 text-center text-xs font-semibold text-foreground">
                  {g.name}
                </p>
                <p className="text-[10px] font-semibold text-primary">
                  from ₦{g.fromPrice.toLocaleString()}
                </p>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (step === 2 && selectedGame) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={goBack}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline"
        >
          <ArrowLeft className="h-4 w-4" /> All games
        </button>

        <div className="flex items-center gap-3 rounded-2xl border border-border bg-secondary/40 p-3">
          <div className="h-12 w-12 overflow-hidden rounded-xl bg-primary/10">
            {selectedGame.image ? (
              <img src={selectedGame.image} alt={selectedGame.name} className="h-full w-full object-cover" />
            ) : (
              <div className="grid h-full w-full place-items-center text-sm font-black text-primary">
                {selectedGame.name.slice(0, 2).toUpperCase()}
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold text-foreground">{selectedGame.name}</p>
            {selectedGame.note && (
              <p className="truncate text-xs text-muted-foreground">{selectedGame.note}</p>
            )}
          </div>
        </div>

        {loadingLines ? (
          <div className="space-y-3">
            {[0, 1].map((i) => (
              <div key={i} className="h-40 animate-pulse rounded-2xl bg-secondary/70" />
            ))}
          </div>
        ) : lines.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-secondary/40 p-8 text-center">
            <p className="font-semibold text-foreground">No products available</p>
          </div>
        ) : (
          <div className="space-y-4">
            {lines.map((line) => (
              <div key={line.lineID} className="rounded-2xl border border-border bg-secondary/30 p-4">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-bold text-foreground">{line.name}</p>
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-primary">
                      Region: {line.region}
                    </p>
                  </div>
                  <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
                    {line.products.length}{" "}
                    {line.products.length === 1 ? "product" : "products"}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  {line.products.map((product) => {
                    const soldOut = product.inStock === false;
                    return (
                      <button
                        key={product.productID}
                        type="button"
                        disabled={soldOut}
                        onClick={() => {
                          setSelectedProduct({ line, product });
                          setFields({});
                          setValidated(null);
                          setValidationError(null);
                          setStep(3);
                        }}
                        className={`flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition ${
                          soldOut
                            ? "border-border bg-secondary/30 opacity-50 cursor-not-allowed"
                            : "border-border bg-secondary/60 hover:border-primary/50 hover:bg-secondary"
                        }`}
                      >
                        <span className="line-clamp-2 text-xs font-bold text-foreground">
                          {product.name}
                        </span>
                        <span className="text-sm font-extrabold text-primary">
                          ₦{product.price.toLocaleString()}
                        </span>
                        {soldOut && (
                          <span className="text-[10px] font-semibold text-destructive">
                            Out of stock
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (step === 3 && selectedProduct) {
    const { line, product } = selectedProduct;
    const needsValidation = line.requirements.length > 0;

    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={goBack}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline"
        >
          <ArrowLeft className="h-4 w-4" /> Back to products
        </button>

        <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4">
          <p className="text-xs font-bold uppercase tracking-wider text-primary mb-1">
            Selected
          </p>
          <p className="text-sm font-bold text-foreground">{selectedGame?.name}</p>
          <p className="text-xs text-muted-foreground">
            {line.name} · {product.name}
          </p>
          <p className="mt-2 text-lg font-extrabold text-primary">
            ₦{product.price.toLocaleString()}
          </p>
        </div>

        {needsValidation ? (
          <div className="space-y-3">
            <div className="rounded-xl border border-border bg-secondary/40 p-4">
              <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Player Information
              </p>
              <div className="space-y-3">
                {line.requirements.map((req) => (
                  <div key={req.field}>
                    <label className="mb-1.5 block text-sm font-medium text-foreground">
                      {req.label}
                      {req.required && <span className="text-destructive"> *</span>}
                    </label>
                    {req.options && req.options.length > 0 ? (
                      <select
                        value={fields[req.field] ?? ""}
                        onChange={(e) => {
                          setFields({ ...fields, [req.field]: e.target.value });
                          setValidated(null);
                        }}
                        className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
                      >
                        <option value="">Select {req.label.toLowerCase()}</option>
                        {req.options.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type={req.type === "number" ? "number" : "text"}
                        inputMode={req.type === "number" ? "numeric" : "text"}
                        value={fields[req.field] ?? ""}
                        onChange={(e) => {
                          setFields({ ...fields, [req.field]: e.target.value });
                          setValidated(null);
                        }}
                        placeholder={`Enter ${req.label.toLowerCase()}`}
                        className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
                      />
                    )}
                  </div>
                ))}
              </div>

              <button
                type="button"
                onClick={validatePlayer}
                disabled={validating}
                className={`mt-4 w-full p-3 rounded-xl font-semibold transition flex items-center justify-center gap-2 ${
                  validated?.ok
                    ? "bg-success/20 text-success border border-success/30"
                    : "bg-secondary border border-border text-foreground hover:bg-secondary/80 disabled:opacity-50"
                }`}
              >
                {validating ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" /> Validating…
                  </>
                ) : validated?.ok ? (
                  <>
                    <CheckCircle className="h-4 w-4" /> Verified
                  </>
                ) : (
                  "Validate Player ID"
                )}
              </button>

              {validated?.ok && (
                <div className="mt-3 rounded-lg border border-success/30 bg-success/10 p-3 text-sm">
                  {validated.name && (
                    <p className="font-bold text-success">
                      {validated.name}
                      {validated.region && (
                        <span className="ml-2 rounded bg-success/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase">
                          {validated.region}
                        </span>
                      )}
                    </p>
                  )}
                  <p className="text-xs text-success/80 mt-0.5">
                    Confirm this is the correct account before continuing.
                  </p>
                </div>
              )}

              {validationError && (
                <div
                  role="alert"
                  className="mt-3 rounded-lg bg-destructive/10 p-3 text-sm text-destructive flex items-start gap-2"
                >
                  <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                  <span>{validationError}</span>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-border bg-secondary/40 p-4 text-sm text-muted-foreground">
            This product does not require any player information. You can proceed to payment.
          </div>
        )}

        <button
          type="button"
          onClick={proceedToPurchase}
          disabled={busy || (needsValidation && !validated?.ok)}
          className="w-full bg-primary hover:bg-primary/90 text-primary-foreground p-3 rounded-xl font-semibold shadow-md disabled:opacity-50 flex items-center justify-center gap-2"
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          {needsValidation && !validated?.ok
            ? "Validate to continue"
            : "Continue to payment"}
        </button>
      </div>
    );
  }

  return null;
}

// ── Gift Cards Flow ──────────────────────────────────────────────────
function GiftCardsFlow({
  onReady,
  busy,
}: {
  onReady: (payload: ConfirmPayload) => void;
  busy: boolean;
}) {
  const [step, setStep] = useState<1 | 2>(1);
  const [brands, setBrands] = useState<Game[]>([]);
  const [loadingBrands, setLoadingBrands] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedBrand, setSelectedBrand] = useState<Game | null>(null);
  const [lines, setLines] = useState<ProductLine[]>([]);
  const [loadingLines, setLoadingLines] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoadingBrands(true);
      try {
        const data = await callCatalogue({ domain: "gift_cards" });
        if (!cancelled) setBrands(data.games ?? []);
      } catch (err: any) {
        if (!cancelled) toast.error(getCleanErrorMessage(err));
      } finally {
        if (!cancelled) setLoadingBrands(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!selectedBrand) return;
    let cancelled = false;
    (async () => {
      setLoadingLines(true);
      try {
        const data = await callCatalogue({
          domain: "gift_cards",
          action: "products",
          gameID: String(selectedBrand.gameID),
        });
        if (!cancelled) setLines(data.lines ?? []);
      } catch (err: any) {
        if (!cancelled) toast.error(getCleanErrorMessage(err));
      } finally {
        if (!cancelled) setLoadingLines(false);
      }
    })();
    return () => { cancelled = true; };
  }, [selectedBrand]);

  const filteredBrands = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return brands;
    return brands.filter((b) => b.name.toLowerCase().includes(q));
  }, [brands, searchQuery]);

  if (step === 1) {
    return (
      <div className="space-y-4">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search gift card brands…"
            className="input-field pl-10"
          />
        </div>

        {loadingBrands ? (
          <div className="grid grid-cols-2 gap-3">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-28 animate-pulse rounded-2xl bg-secondary/70" />
            ))}
          </div>
        ) : filteredBrands.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-secondary/40 p-8 text-center">
            <p className="font-semibold text-foreground">No gift cards available</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {searchQuery ? "Try a different search term." : "Check back later."}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            {filteredBrands.map((b) => (
              <button
                key={b.gameID}
                type="button"
                onClick={() => {
                  setSelectedBrand(b);
                  setStep(2);
                }}
                className="flex items-center gap-3 rounded-2xl border border-border bg-secondary/60 p-3 text-left transition hover:border-primary/50 hover:bg-secondary"
              >
                <div className="h-12 w-12 shrink-0 overflow-hidden rounded-xl bg-primary/10">
                  {b.image ? (
                    <img src={b.image} alt={b.name} className="h-full w-full object-cover" />
                  ) : (
                    <div className="grid h-full w-full place-items-center text-sm font-black text-primary">
                      {b.name.slice(0, 2).toUpperCase()}
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold text-foreground">{b.name}</p>
                  <p className="text-xs font-semibold text-primary">
                    from ₦{b.fromPrice.toLocaleString()}
                  </p>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (step === 2 && selectedBrand) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={() => {
            setSelectedBrand(null);
            setLines([]);
            setStep(1);
          }}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline"
        >
          <ArrowLeft className="h-4 w-4" /> All gift cards
        </button>

        <div className="flex items-center gap-3 rounded-2xl border border-border bg-secondary/40 p-3">
          <div className="h-12 w-12 overflow-hidden rounded-xl bg-primary/10">
            {selectedBrand.image ? (
              <img src={selectedBrand.image} alt={selectedBrand.name} className="h-full w-full object-cover" />
            ) : (
              <div className="grid h-full w-full place-items-center text-sm font-black text-primary">
                {selectedBrand.name.slice(0, 2).toUpperCase()}
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold text-foreground">{selectedBrand.name}</p>
            <p className="text-xs text-muted-foreground">Choose a denomination</p>
          </div>
        </div>

        {loadingLines ? (
          <div className="grid grid-cols-2 gap-3">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-24 animate-pulse rounded-2xl bg-secondary/70" />
            ))}
          </div>
        ) : lines.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-secondary/40 p-8 text-center">
            <p className="font-semibold text-foreground">No denominations available</p>
          </div>
        ) : (
          <div className="space-y-4">
            {lines.map((line) => (
              <div key={line.lineID} className="rounded-2xl border border-border bg-secondary/30 p-4">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <p className="text-sm font-bold text-foreground">{line.name}</p>
                  {line.region && (
                    <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
                      Region: {line.region}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  {line.products.map((product) => (
                    <button
                      key={product.productID}
                      type="button"
                      disabled={busy || product.inStock === false}
                      onClick={() => {
                        const label = line.region
                          ? `${selectedBrand.name} (${line.region}) · ${product.name}`
                          : `${selectedBrand.name} · ${product.name}`;
                        onReady({
                          category: "gift_cards",
                          summaryLabel: label,
                          cataloguePrice: product.price,
                          body: {
                            gameID: selectedBrand.gameID,
                            productID: product.productID,
                            customer_input: {},
                          },
                        });
                      }}
                      className="flex flex-col items-start gap-1 rounded-xl border border-border bg-secondary/60 p-3 text-left transition hover:border-primary/50 hover:bg-secondary disabled:opacity-50"
                    >
                      <span className="text-xs font-bold text-foreground">
                        {product.name}
                      </span>
                      <span className="text-base font-extrabold text-primary">
                        ₦{product.price.toLocaleString()}
                      </span>
                      {line.region && (
                        <span className="text-[10px] text-muted-foreground">
                          Redeemable in {line.region}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return null;
}

// ── eSIM Flow ────────────────────────────────────────────────────────
function EsimFlow({
  onReady,
  busy,
}: {
  onReady: (payload: ConfirmPayload) => void;
  busy: boolean;
}) {
  const [step, setStep] = useState<1 | 2>(1);
  const [countries, setCountries] = useState<EsimCountry[]>([]);
  const [loadingCountries, setLoadingCountries] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCountry, setSelectedCountry] = useState<EsimCountry | null>(null);
  const [packages, setPackages] = useState<EsimPackage[]>([]);
  const [loadingPackages, setLoadingPackages] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoadingCountries(true);
      try {
        const data = await callCatalogue({ domain: "esim" });
        if (!cancelled) setCountries(data.countries ?? []);
      } catch (err: any) {
        if (!cancelled) toast.error(getCleanErrorMessage(err));
      } finally {
        if (!cancelled) setLoadingCountries(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!selectedCountry) return;
    let cancelled = false;
    (async () => {
      setLoadingPackages(true);
      try {
        const data = await callCatalogue({
          domain: "esim",
          action: "packages",
          locationCode: selectedCountry.locationCodes,
        });
        if (!cancelled) setPackages(data.packages ?? []);
      } catch (err: any) {
        if (!cancelled) toast.error(getCleanErrorMessage(err));
      } finally {
        if (!cancelled) setLoadingPackages(false);
      }
    })();
    return () => { cancelled = true; };
  }, [selectedCountry]);

  const uniqueCountries = useMemo(() => {
    const seen = new Set<string>();
    return countries.filter((c) => {
      const key = `${c.country.toLowerCase().trim()}|${c.locationCodes.toLowerCase().trim()}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [countries]);

  const filteredCountries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return uniqueCountries;
    return uniqueCountries.filter((c) => c.country.toLowerCase().includes(q));
  }, [uniqueCountries, searchQuery]);

  if (step === 1) {
    return (
      <div className="space-y-4">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search countries…"
            className="input-field pl-10"
          />
        </div>

        {loadingCountries ? (
          <div className="space-y-2">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-14 animate-pulse rounded-xl bg-secondary/70" />
            ))}
          </div>
        ) : filteredCountries.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-secondary/40 p-8 text-center">
            <p className="font-semibold text-foreground">No countries available</p>
          </div>
        ) : (
          <div className="space-y-2">
            {filteredCountries.map((c) => (
              <button
                key={c.locationCodes}
                type="button"
                onClick={() => {
                  setSelectedCountry(c);
                  setStep(2);
                }}
                className="flex w-full items-center justify-between gap-3 rounded-xl border border-border bg-secondary/60 p-4 text-left transition hover:border-primary/50 hover:bg-secondary"
              >
                <div>
                  <p className="text-sm font-bold text-foreground">{c.country}</p>
                  <p className="text-xs text-muted-foreground">{c.locationCodes}</p>
                </div>
                <span className="rounded-full bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
                  {c.plans} plans
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (step === 2 && selectedCountry) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={() => {
            setSelectedCountry(null);
            setPackages([]);
            setStep(1);
          }}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline"
        >
          <ArrowLeft className="h-4 w-4" /> All countries
        </button>

        <div className="rounded-2xl border border-border bg-secondary/40 p-4">
          <p className="text-sm font-bold text-foreground">{selectedCountry.country}</p>
          <p className="text-xs text-muted-foreground">
            {selectedCountry.locationCodes} · {selectedCountry.plans} packages
          </p>
        </div>

        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
          Your device must support eSIM and be carrier-unlocked. Scan the QR code
          or enter the activation code after purchase to install.
        </div>

        {loadingPackages ? (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-20 animate-pulse rounded-xl bg-secondary/70" />
            ))}
          </div>
        ) : packages.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-secondary/40 p-8 text-center">
            <p className="font-semibold text-foreground">No packages available</p>
          </div>
        ) : (
          <div className="space-y-2">
            {packages.map((pkg) => (
              <button
                key={pkg.packageCode}
                type="button"
                disabled={busy}
                onClick={() => {
                  onReady({
                    category: "esim",
                    summaryLabel: `${pkg.name} (${pkg.country})`,
                    cataloguePrice: pkg.price,
                    body: {
                      locationCode: selectedCountry.locationCodes,
                      packageCode: pkg.packageCode,
                    },
                  });
                }}
                className="flex w-full items-center justify-between gap-4 rounded-2xl border border-border bg-secondary/60 p-4 text-left transition hover:border-primary/50 hover:bg-secondary disabled:opacity-50"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold text-foreground">{pkg.name}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {pkg.dataGB}GB · {pkg.duration} {pkg.durationUnit.toLowerCase()}
                    {pkg.refundable ? " · Refundable" : " · Non-refundable"}
                    {pkg.topUp ? " · Top-up available" : ""}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-base font-extrabold text-primary">
                    ₦{pkg.price.toLocaleString()}
                  </p>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  return null;
}

// ── Education Flow ───────────────────────────────────────────────────
function EducationFlow({
  onReady,
  busy,
}: {
  onReady: (payload: ConfirmPayload) => void;
  busy: boolean;
}) {
  const [step, setStep] = useState<1 | 2>(1);
  const [services, setServices] = useState<ExamService[]>([]);
  const [loadingServices, setLoadingServices] = useState(true);
  const [selectedService, setSelectedService] = useState<ExamService | null>(null);
  const [selectedPlan, setSelectedPlan] = useState<ExamPlan | null>(null);
  const [phone, setPhone] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoadingServices(true);
      try {
        const data = await callCatalogue({ domain: "education" });
        if (!cancelled) setServices(data.services ?? []);
      } catch (err: any) {
        if (!cancelled) toast.error(getCleanErrorMessage(err));
      } finally {
        if (!cancelled) setLoadingServices(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const validatePhone = (value: string) => {
    const clean = value.replace(/\D/g, "");
    if (clean.length !== 11 && clean.length !== 13) return null;
    const numStr = clean.length === 13 ? clean.slice(3) : clean;
    if (!numStr.startsWith("0")) return null;
    return clean;
  };

  if (step === 1) {
    return (
      <div className="space-y-4">
        {loadingServices ? (
          <div className="grid grid-cols-2 gap-3">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-28 animate-pulse rounded-2xl bg-secondary/70" />
            ))}
          </div>
        ) : services.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-secondary/40 p-8 text-center">
            <p className="font-semibold text-foreground">No exam services available</p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            {services.map((svc) => {
              const hasPlans = svc.plans.length > 0;
              return (
                <button
                  key={svc.serviceID}
                  type="button"
                  disabled={!hasPlans}
                  onClick={() => {
                    if (!hasPlans) {
                      toast.error(`${svc.displayName} is currently unavailable`);
                      return;
                    }
                    setSelectedService(svc);
                    setSelectedPlan(svc.plans.length === 1 ? svc.plans[0] : null);
                    setStep(2);
                  }}
                  className={`flex flex-col gap-2 rounded-2xl border border-border bg-secondary/60 p-4 text-left transition ${
                    hasPlans
                      ? "hover:border-primary/50 hover:bg-secondary"
                      : "opacity-50 cursor-not-allowed"
                  }`}
                >
                  <div className="grid h-12 w-12 place-items-center rounded-xl bg-primary/10 text-lg font-black text-primary">
                    {svc.displayName.slice(0, 2).toUpperCase()}
                  </div>
                  <p className="text-sm font-bold text-foreground">{svc.displayName}</p>
                  {svc.min_price_ngn !== null ? (
                    <p className="text-xs font-semibold text-primary">
                      from ₦{svc.min_price_ngn.toLocaleString()}
                    </p>
                  ) : (
                    <p className="text-xs font-semibold text-muted-foreground">
                      Unavailable
                    </p>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  if (step === 2 && selectedService) {
    if (selectedService.plans.length === 0) {
      return (
        <div className="space-y-4">
          <button
            type="button"
            onClick={() => {
              setSelectedService(null);
              setSelectedPlan(null);
              setPhone("");
              setStep(1);
            }}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline"
          >
            <ArrowLeft className="h-4 w-4" /> All exams
          </button>
          <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-6 text-center">
            <p className="text-sm font-bold text-destructive">
              {selectedService.displayName} is currently unavailable
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Our exam pin provider isn't returning plans for this service right now.
              Please try a different exam or come back later.
            </p>
          </div>
        </div>
      );
    }

    const cleanedPhone = validatePhone(phone);
    const canProceed = !!selectedPlan && !!cleanedPhone && !busy;

    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={() => {
            setSelectedService(null);
            setSelectedPlan(null);
            setPhone("");
            setStep(1);
          }}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline"
        >
          <ArrowLeft className="h-4 w-4" /> All exams
        </button>

        <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4">
          <p className="text-xs font-bold uppercase tracking-wider text-primary mb-1">
            Selected Exam
          </p>
          <p className="text-lg font-extrabold text-foreground">
            {selectedService.displayName}
          </p>
        </div>

        {selectedService.plans.length > 1 && (
          <div className="space-y-2">
            <p className="text-sm font-semibold text-foreground">Choose a plan</p>
            <div className="grid grid-cols-1 gap-2">
              {selectedService.plans.map((plan) => (
                <button
                  key={plan.value}
                  type="button"
                  onClick={() => setSelectedPlan(plan)}
                  className={`flex items-center justify-between gap-3 rounded-xl border p-3 text-left transition ${
                    selectedPlan?.value === plan.value
                      ? "border-primary bg-primary/10"
                      : "border-border bg-secondary/60 hover:border-primary/50"
                  }`}
                >
                  <div>
                    <p className="text-sm font-bold text-foreground">{plan.displayName}</p>
                    <p className="text-xs text-muted-foreground">{plan.value}</p>
                  </div>
                  <p className="text-base font-extrabold text-primary">
                    ₦{plan.price.toLocaleString()}
                  </p>
                </button>
              ))}
            </div>
          </div>
        )}

        {selectedService.plans.length === 1 && selectedPlan && (
          <div className="rounded-xl border border-primary/30 bg-primary/5 p-4">
            <p className="text-xs font-semibold uppercase text-muted-foreground">Plan</p>
            <p className="text-sm font-bold text-foreground">
              {selectedPlan.displayName}
            </p>
            <p className="mt-2 text-xl font-extrabold text-primary">
              ₦{selectedPlan.price.toLocaleString()}
            </p>
          </div>
        )}

        <div>
          <label className="mb-1.5 block text-sm font-medium text-muted-foreground">
            Phone number
          </label>
          <input
            required
            type="tel"
            inputMode="tel"
            maxLength={14}
            value={phone}
            onChange={(e) => setPhone(e.target.value.replace(/\D/g, ""))}
            className="w-full rounded-xl border border-border bg-secondary p-3 text-sm text-foreground outline-none transition focus:border-primary"
            placeholder="08031234567"
          />
          <p className="mt-1 text-xs text-muted-foreground">
            Your PIN will appear in Transactions after successful delivery.
          </p>
        </div>

        <button
          type="button"
          disabled={!canProceed}
          onClick={() => {
            if (!selectedPlan || !cleanedPhone) return;
            onReady({
              category: "education",
              summaryLabel: `${selectedService.displayName} · ${selectedPlan.displayName}`,
              cataloguePrice: selectedPlan.price,
              body: {
                serviceID: selectedService.serviceID,
                plan: selectedPlan.value,
                phone: cleanedPhone,
              },
            });
          }}
          className="w-full bg-primary hover:bg-primary/90 text-primary-foreground p-3 rounded-xl font-semibold shadow-md disabled:opacity-50 flex items-center justify-center gap-2"
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          Continue to payment
        </button>
      </div>
    );
  }

  return null;
}

// ── Auth Modal (PIN + Biometric) ─────────────────────────────────────
function AuthModal({
  amount, productName, serviceLabel,
  pin, setPin, pinError,
  biometricAvailable, biometricReason, biometricInProgress, biometricError,
  submitting,
  onPinConfirm, onBiometricTap, onCancel, inputRef,
}: {
  amount: number;
  productName: string;
  serviceLabel: string;
  pin: string;
  setPin: (v: string) => void;
  pinError: string | null;
  biometricAvailable: boolean;
  biometricReason: string | null;
  biometricInProgress: boolean;
  biometricError: string | null;
  submitting: boolean;
  onPinConfirm: () => void;
  onBiometricTap: () => void;
  onCancel: () => void;
  inputRef: { current: HTMLInputElement | null };
}) {
  const busy = submitting || biometricInProgress;
  const displayError = pinError || biometricError;

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4 backdrop-blur-sm"
      onClick={() => !busy && onCancel()}
    >
      <div
        className="w-full max-w-sm bg-card rounded-t-3xl sm:rounded-3xl shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-6 text-center border-b border-border/50">
          <div className="mx-auto w-12 h-12 bg-primary/10 rounded-full flex items-center justify-center mb-3">
            <ShieldAlert className="h-6 w-6 text-primary" />
          </div>
          <h3 className="text-xl font-bold text-foreground">Confirm Payment</h3>
          <p className="text-sm text-muted-foreground mt-1">
            Confirm payment of{" "}
            <span className="font-bold text-foreground">
              ₦{amount.toLocaleString()}
            </span>{" "}
            for {productName || serviceLabel}.
          </p>
        </div>

        <div className="p-6">
          {/* Biometric option — shown first if available */}
          {biometricAvailable && (
            <>
              <button
                type="button"
                onClick={onBiometricTap}
                disabled={busy}
                className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-primary text-primary-foreground font-bold shadow-md disabled:opacity-50 hover:bg-primary/90 transition"
              >
                {biometricInProgress ? (
                  <>
                    <Loader2 className="h-5 w-5 animate-spin" />
                    Authenticating…
                  </>
                ) : (
                  <>
                    <Fingerprint className="h-5 w-5" />
                    Use Fingerprint
                  </>
                )}
              </button>

              <div className="flex items-center gap-3 my-4">
                <div className="h-px flex-1 bg-border" />
                <span className="text-xs text-muted-foreground">or enter PIN</span>
                <div className="h-px flex-1 bg-border" />
              </div>
            </>
          )}

          {/* PIN input */}
          <div
            className="relative flex justify-center gap-2 sm:gap-3 cursor-text"
            onClick={() => !busy && inputRef.current?.focus()}
          >
            <input
              ref={inputRef}
              type="text"
              inputMode="numeric"
              maxLength={6}
              value={pin}
              onChange={(e) => {
                const next = e.target.value.replace(/\D/g, "").slice(0, 6);
                setPin(next);
                if (next.length === 6) {
                  e.target.blur();
                }
              }}
              className="absolute inset-0 opacity-0 cursor-pointer"
              autoFocus={!biometricAvailable}
              aria-label="Transaction PIN"
              autoComplete="one-time-code"
              disabled={busy}
            />
            {[...Array(6)].map((_, i) => (
              <div
                key={i}
                className={`w-10 h-12 sm:w-12 sm:h-14 flex items-center justify-center text-xl font-bold rounded-xl border-2 transition-all duration-200 ${
                  pin.length === i
                    ? "border-primary bg-primary/5"
                    : pin.length > i
                    ? "border-primary/50 bg-primary/10 text-primary"
                    : "border-border bg-secondary text-foreground"
                } ${busy ? "opacity-50" : ""}`}
              >
                {pin.length > i ? "•" : ""}
              </div>
            ))}
          </div>

          {!biometricAvailable && biometricReason && (
            <p className="mt-3 text-center text-xs text-muted-foreground">
              {biometricReason}
            </p>
          )}

          {displayError && (
            <div
              role="alert"
              className="mt-4 p-3 rounded-lg bg-destructive/10 text-destructive text-sm text-center flex items-center justify-center gap-2"
            >
              <AlertCircle className="h-4 w-4 shrink-0" /> {displayError}
            </div>
          )}

          <div className="mt-8 flex gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="flex-1 py-3 rounded-xl bg-secondary text-foreground font-semibold hover:bg-secondary/80 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onPinConfirm}
              disabled={busy || pin.length !== 6}
              className="flex-[2] py-3 rounded-xl bg-primary text-primary-foreground font-bold shadow-md disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {submitting ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                "Confirm Payment"
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
