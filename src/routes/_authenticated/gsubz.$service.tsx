// src/routes/_authenticated/gsubz.$service.tsx
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Loader2, AlertCircle, CheckCircle, ShieldAlert, KeyRound,
  ArrowLeft, Search, Gamepad2, Gift, Globe, GraduationCap,
  Plane, BusFront, Phone, ReceiptText, Fingerprint,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { callEdgeFunction, supabase } from "@/lib/supabase";
import { PageHeader } from "@/components/PageHeader";
import { SuccessScreen } from "@/components/SuccessScreen";
import { ErrorPopup } from "@/components/ErrorPopup";

type GsubzService = "games" | "gift_cards" | "esim" | "education" | "flights" | "bus" | "virtual_numbers";

type Game = {
  gameID: number;
  name: string;
  image: string | null;
  note: string | null;
  lines: number;
  products: number;
  fromPrice: number | string | null;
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

type GiftCardBrand = {
  brandID: number;
  name: string;
  image: string | null;
  note: string | null;
  lines: number;
  products: number;
  fromPrice: number;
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

type ParsedEdgeError = {
  message: string;
  code?: string;
  status?: number;
  rawError?: string;
  currentAmountChargedNgn?: number;
};

type BiometricEligibility = {
  eligible: boolean;
  deviceId: string | null;
};

type BiometricProof = {
  device_id: string;
  challenge_id: string;
  nonce: string;
  signature: string;
  transaction_payload_hash: string;
};

declare global {
  interface Window {
    VevuBiometrics?: {
      getDeviceId?: () => Promise<string> | string;
      signTransaction?: (params: {
        challengeId: string;
        signedMessage: string;
        promptTitle?: string;
        promptSubtitle?: string;
      }) => Promise<{ signature: string; nonce?: string } | string>;
    };
  }
}

const CODE_MESSAGES: Record<string, string> = {
  CANCEL_COOLDOWN: "You can cancel this number 2 minutes after buying it. Please wait a moment and try again.",
  NUMBER_STATE_LOCKED: "This number can no longer be modified because it is already finalized or refunded.",
  NUMBER_ORDER_NOT_FOUND: "Number order was not found.",
  PIN_FORMAT_INVALID: "PIN must be exactly 6 digits.",
  INCORRECT_TRANSACTION_PIN: "Incorrect transaction PIN. Please try again.",
  TOO_MANY_PIN_ATTEMPTS: "Too many incorrect PIN attempts. Please try again later.",
  PIN_NOT_SET: "Set up your 6-digit transaction PIN before completing a purchase.",
  INSUFFICIENT_WALLET_BALANCE: "Insufficient wallet balance for this purchase.",
  ACCOUNT_NOT_VERIFIED: "Please verify your account before completing transactions.",
  ACCOUNT_FROZEN: "Your account is currently frozen. Contact support for assistance.",
  PRICE_CHANGED: "The price for this product has changed. Please review the updated total and confirm.",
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
  flights: { label: "Flight Booking", blurb: "Search and book domestic and international flights.", Icon: Plane },
  bus: { label: "Bus Tickets", blurb: "Find available intercity buses and reserve seats.", Icon: BusFront },
  virtual_numbers: { label: "Virtual Numbers", blurb: "Get one-time SMS numbers or rent a number.", Icon: Phone },
};

const DELIVERY_NOTICE: Partial<Record<GsubzService, string>> = {
  virtual_numbers:
    "Your virtual number and incoming OTP codes appear in Transaction History → Receipt.",
  gift_cards:
    "Your gift card code and serial appear in Transaction History → Receipt after payment.",
  education:
    "Your exam PIN and serial appear in Transaction History → Receipt after payment.",
  esim:
    "Your eSIM QR code and activation details appear in Transaction History → Receipt after payment.",
  flights:
    "Your flight PNR and ticket details appear in Transaction History → Receipt after booking.",
  bus:
    "Your bus booking reference and seat ticket appear in Transaction History → Receipt after booking.",
};

function parseJsonObjectFromText(raw: string): Record<string, any> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object") return parsed;
  } catch {
    // ignore
  }
  const match = trimmed.match(/\{[\s\S]*\}/);
  if (match) {
    try {
      const parsed = JSON.parse(match[0]);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      // ignore
    }
  }
  return null;
}

async function extractEdgeError(err: any, fallback = "An unknown error occurred"): Promise<ParsedEdgeError> {
  if (!err) return { message: fallback };

  if (typeof err === "string") {
    const parsed = parseJsonObjectFromText(err);
    const code = typeof parsed?.code === "string" ? parsed.code : undefined;
    const message =
      (typeof parsed?.message === "string" && parsed.message.trim()) ||
      (typeof parsed?.error === "string" && parsed.error.trim()) ||
      (code && CODE_MESSAGES[code]) ||
      err;
    return {
      message,
      code,
      rawError: typeof parsed?.raw_error === "string" ? parsed.raw_error : undefined,
      currentAmountChargedNgn:
        typeof parsed?.current_amount_charged_ngn === "number"
          ? parsed.current_amount_charged_ngn
          : undefined,
    };
  }

  const context = err?.context;
  if (context && typeof context === "object" && typeof context.clone === "function") {
    const status = typeof context.status === "number" ? context.status : undefined;
    try {
      const text = await context.clone().text();
      const parsed = parseJsonObjectFromText(text);
      if (parsed) {
        const code = typeof parsed.code === "string" ? parsed.code : undefined;
        const message =
          (typeof parsed.message === "string" && parsed.message.trim()) ||
          (typeof parsed.error === "string" && parsed.error.trim()) ||
          (code && CODE_MESSAGES[code]) ||
          fallback;
        return {
          message,
          code,
          status,
          rawError: typeof parsed.raw_error === "string" ? parsed.raw_error : undefined,
          currentAmountChargedNgn:
            typeof parsed.current_amount_charged_ngn === "number"
              ? parsed.current_amount_charged_ngn
              : undefined,
        };
      }
      if (text.trim()) {
        return { message: text.trim(), status };
      }
    } catch {
      // Fall through to message parsing
    }
  }

  const msg = String(err?.message || err?.toString?.() || fallback);
  const parsed = parseJsonObjectFromText(msg);
  if (parsed) {
    const code = typeof parsed.code === "string" ? parsed.code : undefined;
    const message =
      (typeof parsed.message === "string" && parsed.message.trim()) ||
      (typeof parsed.error === "string" && parsed.error.trim()) ||
      (code && CODE_MESSAGES[code]) ||
      fallback;
    return {
      message,
      code,
      status: typeof err?.status === "number" ? err.status : undefined,
      rawError: typeof parsed.raw_error === "string" ? parsed.raw_error : undefined,
      currentAmountChargedNgn:
        typeof parsed.current_amount_charged_ngn === "number"
          ? parsed.current_amount_charged_ngn
          : undefined,
    };
  }

  const cleaned = msg.replace(/^Server error: \d+ - /, "");
  return {
    message: CODE_MESSAGES[cleaned] || cleaned || fallback,
    code: CODE_MESSAGES[cleaned] ? cleaned : undefined,
    status: typeof err?.status === "number" ? err.status : undefined,
  };
}

const getCleanErrorMessage = (err: any): string => {
  if (!err) return "An unknown error occurred";
  if (typeof err === "string") {
    const parsed = parseJsonObjectFromText(err);
    const code = typeof parsed?.code === "string" ? parsed.code : undefined;
    return (
      (typeof parsed?.message === "string" && parsed.message.trim()) ||
      (typeof parsed?.error === "string" && parsed.error.trim()) ||
      (code && CODE_MESSAGES[code]) ||
      CODE_MESSAGES[err] ||
      err
    );
  }
  const msg = String(err.message || err.toString() || "An unknown error occurred");
  const parsed = parseJsonObjectFromText(msg);
  if (parsed) {
    const code = typeof parsed.code === "string" ? parsed.code : undefined;
    return (
      (typeof parsed.message === "string" && parsed.message.trim()) ||
      (typeof parsed.error === "string" && parsed.error.trim()) ||
      (code && CODE_MESSAGES[code]) ||
      msg
    );
  }
  const cleaned = msg.replace(/^Server error: \d+ - /, "");
  return CODE_MESSAGES[cleaned] || cleaned;
};

const createReference = (category: string) => {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  return `vvp_${category}_${suffix}`;
};

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function buildGsubzAuthDetails(
  category: GsubzService,
  body: Record<string, any>,
): Record<string, unknown> {
  const customerInput =
    body.customer_input && typeof body.customer_input === "object"
      ? (body.customer_input as Record<string, unknown>)
      : {};

  if (category === "games") {
    return {
      category,
      gameID: String(body.gameID ?? body.game_id ?? "").trim(),
      productID: String(body.productID ?? body.product_id ?? "").trim(),
      ...customerInput,
    };
  }
  if (category === "gift_cards") {
    return {
      category,
      brandID: String(body.brandID ?? body.brand_id ?? "").trim(),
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
  if (category === "education") {
    return {
      category,
      serviceID: String(body.serviceID ?? body.service_id ?? "").trim().toLowerCase(),
      plan: String(body.plan ?? "").trim(),
      phone: String(body.phone ?? customerInput.phone ?? "").trim(),
    };
  }
  if (category === "flights") {
    return {
      category,
      searchID: String(body.searchID ?? "").trim(),
      token: String(body.token ?? "").trim(),
      passengers: Array.isArray(body.passengers) ? body.passengers : [],
      contact: body.contact && typeof body.contact === "object" ? body.contact : {},
    };
  }
  if (category === "bus") {
    return {
      category,
      token: String(body.token ?? "").trim(),
      seats: Array.isArray(body.seats) ? body.seats : [],
      passengers: Array.isArray(body.passengers) ? body.passengers : [],
      contact: body.contact && typeof body.contact === "object" ? body.contact : {},
    };
  }
  return {
    category,
    countryID: String(body.countryID ?? "").trim(),
    serviceCode: String(body.serviceCode ?? "").trim(),
    type: String(body.type ?? "otp").trim(),
    hours: body.hours == null ? "" : String(body.hours),
    autoRenew: body.autoRenew === true,
  };
}

function buildCanonicalPurchasePayload(
  userId: string,
  category: GsubzService,
  reference: string,
  grossAmount: number,
  body: Record<string, any>,
): string {
  const details = buildGsubzAuthDetails(category, body);
  return JSON.stringify([
    "VEVUPAY-PURCHASE-AUTH-V1",
    userId,
    category,
    reference,
    Math.round(grossAmount * 100),
    details,
  ]);
}

async function resolveBiometricEligibility(userId: string): Promise<BiometricEligibility> {
  try {
    const bridge = window.VevuBiometrics;
    if (!bridge?.signTransaction) return { eligible: false, deviceId: null };

    const { data: settings } = await supabase
      .from("user_biometric_settings")
      .select("biometric_enabled, biometric_device_id, transaction_biometrics_enabled")
      .eq("user_id", userId)
      .maybeSingle();

    if (
      settings?.biometric_enabled !== true ||
      settings?.transaction_biometrics_enabled !== true ||
      typeof settings?.biometric_device_id !== "string" ||
      !settings.biometric_device_id
    ) {
      return { eligible: false, deviceId: null };
    }

    const deviceId = settings.biometric_device_id.trim();
    if (bridge.getDeviceId) {
      const currentDeviceId = String((await bridge.getDeviceId()) ?? "").trim();
      if (currentDeviceId && currentDeviceId !== deviceId) {
        return { eligible: false, deviceId: null };
      }
    }

    const { data: device } = await supabase
      .from("user_devices")
      .select("id, platform, is_active, biometric_transactions_enabled, public_key_algorithm, attestation_status")
      .eq("user_id", userId)
      .eq("device_id", deviceId)
      .maybeSingle();

    if (
      !device ||
      device.platform !== "android" ||
      device.is_active !== true ||
      device.biometric_transactions_enabled !== true ||
      device.public_key_algorithm !== "ECDSA_P256_SHA256" ||
      device.attestation_status !== "verified"
    ) {
      return { eligible: false, deviceId: null };
    }

    return { eligible: true, deviceId };
  } catch {
    return { eligible: false, deviceId: null };
  }
}

async function createBiometricProof(params: {
  userId: string;
  deviceId: string;
  category: GsubzService;
  reference: string;
  amount: number;
  productLabel: string;
  body: Record<string, any>;
}): Promise<BiometricProof> {
  const bridge = window.VevuBiometrics;
  if (!bridge?.signTransaction) {
    throw new Error("Biometric signing is not available on this device.");
  }

  const canonical = buildCanonicalPurchasePayload(
    params.userId,
    params.category,
    params.reference,
    params.amount,
    params.body,
  );
  const payloadHash = await sha256Hex(canonical);

  const challenge = await callEdgeFunction<any>("create-transaction-challenge", {
    transaction_type: "purchase",
    transaction_reference: params.reference,
    transaction_payload_hash: payloadHash,
    device_id: params.deviceId,
  });

  const challengeId = String(challenge?.challenge_id ?? challenge?.id ?? "").trim();
  const nonce = String(challenge?.nonce ?? "").trim();
  const signedMessage = String(challenge?.signed_message ?? "").trim();

  if (!challengeId || !nonce || !signedMessage) {
    throw new Error("Could not create a biometric authorization challenge.");
  }

  const signed = await bridge.signTransaction({
    challengeId,
    signedMessage,
    promptTitle: "Authorize Purchase",
    promptSubtitle: `Pay ₦${params.amount.toLocaleString()} for ${params.productLabel}`,
  });

  const signature =
    typeof signed === "string"
      ? signed.trim()
      : String(signed?.signature ?? "").trim();
  const finalNonce =
    typeof signed === "object" && signed?.nonce ? String(signed.nonce).trim() : nonce;

  if (!signature) {
    throw new Error("Biometric authentication was cancelled.");
  }

  return {
    device_id: params.deviceId,
    challenge_id: challengeId,
    nonce: finalNonce,
    signature,
    transaction_payload_hash: payloadHash,
  };
}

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
    const text = await res.text().catch(() => "");
    const errBody = parseJsonObjectFromText(text) ?? {};
    throw new Error(
      (errBody as any)?.message ||
      (errBody as any)?.error ||
      text.trim() ||
      `Request failed (${res.status})`,
    );
  }
  return res.json();
}

async function callCataloguePost(body: Record<string, unknown>): Promise<any> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) throw new Error("Not authenticated");
  const base = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const anon = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  if (!base || !anon) throw new Error("Supabase environment variables are not configured.");
  const res = await fetch(`${base}/functions/v1/gsubz-catalogue-list`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      apikey: anon,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await res.text().catch(() => "");
  const data = parseJsonObjectFromText(text) ?? {};
  if (!res.ok) {
    throw new Error(data?.message || data?.error || text.trim() || `Request failed (${res.status})`);
  }
  return data;
}

export const Route = createFileRoute("/_authenticated/gsubz/$service")({
  head: ({ params }) => ({ meta: [{ title: `Buy ${params.service} — VevuPay` }] }),
  component: PurchaseGsubzPage,
});

function PurchaseGsubzPage() {
  const { service } = Route.useParams();
  const key = service as GsubzService;
  const cfg = GSUBZ_CONFIG[key];
  const deliveryNotice = DELIVERY_NOTICE[key];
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
  const [submitting, setSubmitting] = useState(false);
  const [biometricBusy, setBiometricBusy] = useState(false);
  const [biometricEligibility, setBiometricEligibility] = useState<BiometricEligibility>({
    eligible: false,
    deviceId: null,
  });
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
    setApiError(null);
    setShowSuccess(false);
    setPinSetupPromptOpen(false);
  }, [key]);

  useEffect(() => {
    if (!user?.id) {
      setBiometricEligibility({ eligible: false, deviceId: null });
      return;
    }
    let cancelled = false;
    resolveBiometricEligibility(user.id).then((res) => {
      if (!cancelled) setBiometricEligibility(res);
    });
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  const checkHasPin = async (): Promise<boolean> => {
    try {
      const res = await callEdgeFunction<any>("get-transaction-pin-status", {});
      return res?.hasPin === true;
    } catch {
      return true;
    }
  };

  const handleReadyForConfirm = async (payload: ConfirmPayload) => {
    if (preparingPin || submitting || biometricBusy) return;
    setPreparingPin(true);
    try {
      const hasPin = await checkHasPin();
      if (!hasPin && !biometricEligibility.eligible) {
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
        throw new Error(preview?.message || preview?.error || "Could not fetch current price");
      }

      setPinContext({
        reference,
        payload,
        preview: preview as PreviewData,
      });
      setPin("");
      setPinError(null);
      setShowPin(true);
    } catch (err: any) {
      const parsed = await extractEdgeError(err, "Could not prepare purchase.");
      setApiError(parsed.message);
    } finally {
      setPreparingPin(false);
    }
  };

  const finalizeSuccess = (amount: number, message?: string) => {
    toast.success(message || "Purchase successful!");
    setSuccessAmount(amount);
    setShowPin(false);
    setPin("");
    setPinContext(null);
    setShowSuccess(true);
    queryClient.invalidateQueries({ queryKey: ["wallet", user?.id] });
    queryClient.invalidateQueries({ queryKey: ["transactions", user?.id] });
  };

  const handlePurchaseResponse = async (res: any, fallbackAmount: number) => {
    if (res?.ok) {
      if (res.status === "processing") {
        toast.info(
          res.message ||
            "Your order is being processed. Check Transactions → Receipt for updates.",
        );
      }
      finalizeSuccess(fallbackAmount, res.message);
      return true;
    }

    const parsed = await extractEdgeError(
      res?.message || res?.error || "Purchase failed",
      "Purchase failed",
    );

    if (
      parsed.code === "PRICE_CHANGED" &&
      typeof parsed.currentAmountChargedNgn === "number"
    ) {
      setPinContext((prev) =>
        prev
          ? {
              ...prev,
              preview: {
                ...prev.preview,
                amount_charged_ngn: parsed.currentAmountChargedNgn!,
              },
            }
          : null,
      );
      setPin("");
      setPinError(
        `${parsed.message} Updated total: ₦${parsed.currentAmountChargedNgn.toLocaleString()}.`,
      );
      return false;
    }

    if (
      parsed.code?.includes("PIN") ||
      parsed.message.toLowerCase().includes("pin") ||
      parsed.message.toLowerCase().includes("biometric")
    ) {
      setPin("");
      setPinError(parsed.message);
      return false;
    }

    setShowPin(false);
    setPin("");
    setPinContext(null);
    setApiError(parsed.message);
    return false;
  };

  const executePurchaseWithBiometrics = async () => {
    if (submitting || biometricBusy || !pinContext || !user?.id || !biometricEligibility.deviceId) {
      return;
    }

    setBiometricBusy(true);
    setPinError(null);

    try {
      const proof = await createBiometricProof({
        userId: user.id,
        deviceId: biometricEligibility.deviceId,
        category: pinContext.payload.category,
        reference: pinContext.reference,
        amount: pinContext.preview.amount_charged_ngn,
        productLabel: pinContext.payload.summaryLabel || cfg.label,
        body: pinContext.payload.body,
      });

      const res = await callEdgeFunction<any>("gsubz-purchase", {
        ...pinContext.payload.body,
        category: pinContext.payload.category,
        reference: pinContext.reference,
        expected_amount_charged_ngn: pinContext.preview.amount_charged_ngn,
        ...proof,
      });

      await handlePurchaseResponse(res, pinContext.preview.amount_charged_ngn);
    } catch (err: any) {
      const parsed = await extractEdgeError(
        err,
        "Biometric verification failed. Enter your 6-digit PIN instead.",
      );
      if (parsed.code === "PRICE_CHANGED" && typeof parsed.currentAmountChargedNgn === "number") {
        setPinContext((prev) =>
          prev
            ? {
                ...prev,
                preview: {
                  ...prev.preview,
                  amount_charged_ngn: parsed.currentAmountChargedNgn!,
                },
              }
            : null,
        );
      }
      setPinError(parsed.message);
    } finally {
      setBiometricBusy(false);
    }
  };

  const executePurchaseWithPin = async () => {
    if (submitting || biometricBusy || !pinContext) return;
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

      await handlePurchaseResponse(res, pinContext.preview.amount_charged_ngn);
    } catch (err: any) {
      const parsed = await extractEdgeError(err, "Purchase could not be completed.");

      if (
        parsed.code === "PRICE_CHANGED" &&
        typeof parsed.currentAmountChargedNgn === "number"
      ) {
        setPinContext((prev) =>
          prev
            ? {
                ...prev,
                preview: {
                  ...prev.preview,
                  amount_charged_ngn: parsed.currentAmountChargedNgn!,
                },
              }
            : null,
        );
        setPin("");
        setPinError(
          `${parsed.message} Updated total: ₦${parsed.currentAmountChargedNgn.toLocaleString()}.`,
        );
        return;
      }

      if (
        parsed.code?.includes("PIN") ||
        parsed.message.toLowerCase().includes("pin")
      ) {
        setPin("");
        setPinError(parsed.message);
        return;
      }

      setShowPin(false);
      setPin("");
      setPinContext(null);
      setApiError(parsed.message);
    } finally {
      setSubmitting(false);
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

      {deliveryNotice && (
        <div className="mb-4 flex items-start gap-2.5 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs font-bold text-foreground">
          <ReceiptText className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
          <span>{deliveryNotice}</span>
        </div>
      )}

      {key === "games" && <GamesFlow onReady={handleReadyForConfirm} busy={preparingPin} />}
      {key === "gift_cards" && <GiftCardsFlow onReady={handleReadyForConfirm} busy={preparingPin} />}
      {key === "esim" && <EsimFlow onReady={handleReadyForConfirm} busy={preparingPin} />}
      {key === "education" && <EducationFlow onReady={handleReadyForConfirm} busy={preparingPin} />}
      {key === "flights" && <FlightsFlow onReady={handleReadyForConfirm} busy={preparingPin} />}
      {key === "bus" && <BusFlow onReady={handleReadyForConfirm} busy={preparingPin} />}
      {key === "virtual_numbers" && <VirtualNumbersFlow onReady={handleReadyForConfirm} busy={preparingPin} />}

      {showPin && pinContext && (
        <PinAuthModal
          amount={pinContext.preview.amount_charged_ngn}
          productName={pinContext.payload.summaryLabel}
          serviceLabel={cfg.label}
          deliveryNotice={deliveryNotice}
          pin={pin}
          setPin={setPin}
          pinError={pinError}
          submitting={submitting}
          biometricEligible={biometricEligibility.eligible}
          biometricBusy={biometricBusy}
          onBiometricConfirm={executePurchaseWithBiometrics}
          onPinConfirm={executePurchaseWithPin}
          onCancel={() => {
            if (submitting || biometricBusy) return;
            setShowPin(false);
            setPin("");
            setPinError(null);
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

// ── PIN / Biometric Auth Modal ───────────────────────────────────────
function PinAuthModal({
  amount,
  productName,
  serviceLabel,
  deliveryNotice,
  pin,
  setPin,
  pinError,
  submitting,
  biometricEligible,
  biometricBusy,
  onBiometricConfirm,
  onPinConfirm,
  onCancel,
  inputRef,
}: {
  amount: number;
  productName: string;
  serviceLabel: string;
  deliveryNotice?: string;
  pin: string;
  setPin: (v: string) => void;
  pinError: string | null;
  submitting: boolean;
  biometricEligible: boolean;
  biometricBusy: boolean;
  onBiometricConfirm: () => void;
  onPinConfirm: () => void;
  onCancel: () => void;
  inputRef: { current: HTMLInputElement | null };
}) {
  const locked = submitting || biometricBusy;

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4 backdrop-blur-sm"
      onClick={() => !locked && onCancel()}
    >
      <div
        className="w-full max-w-sm overflow-hidden bg-card rounded-t-3xl sm:rounded-3xl shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {deliveryNotice && (
          <div className="flex items-start gap-2 border-b border-amber-500/40 bg-amber-500/15 px-4 py-2.5 text-left">
            <ReceiptText className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
            <p className="text-[11px] font-extrabold leading-snug text-foreground">
              {deliveryNotice}
            </p>
          </div>
        )}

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
          {biometricEligible && (
            <button
              type="button"
              disabled={locked}
              onClick={onBiometricConfirm}
              className="mb-5 flex w-full items-center justify-center gap-2.5 rounded-2xl border border-primary/40 bg-primary/10 py-3.5 text-sm font-bold text-primary transition hover:bg-primary/15 disabled:opacity-50"
            >
              {biometricBusy ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <Fingerprint className="h-5 w-5" />
              )}
              {biometricBusy ? "Verifying biometrics…" : "Authorize with Biometrics"}
            </button>
          )}

          <div
            className="relative flex justify-center gap-2 sm:gap-3 cursor-text"
            onClick={() => !locked && inputRef.current?.focus()}
          >
            <input
              ref={inputRef}
              type="tel"
              inputMode="numeric"
              pattern="[0-9]*"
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
              autoFocus={!biometricEligible}
              aria-label="Transaction PIN"
              autoComplete="off"
              disabled={locked}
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
                } ${locked ? "opacity-50" : ""}`}
              >
                {pin.length > i ? "•" : ""}
              </div>
            ))}
          </div>

          {pinError && (
            <div
              role="alert"
              className="mt-4 p-3 rounded-lg bg-destructive/10 text-destructive text-sm text-center flex items-center justify-center gap-2"
            >
              <AlertCircle className="h-4 w-4 shrink-0" /> {pinError}
            </div>
          )}

          <div className="mt-8 flex gap-3">
            <button
              type="button"
              disabled={locked}
              onClick={onCancel}
              className="flex-1 py-3 rounded-xl bg-secondary text-foreground font-semibold hover:bg-secondary/80 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onPinConfirm}
              disabled={locked || pin.length !== 6}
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
