// src/routes/_authenticated/gsubz.$service.tsx (Mobile App with Biometrics + Full Service Flows)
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

type GsubzService =
  | "games"
  | "gift_cards"
  | "esim"
  | "education"
  | "flights"
  | "bus"
  | "virtual_numbers";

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
  CANCEL_COOLDOWN:
    "You can cancel this number 2 minutes after buying it. Please wait a moment and try again.",
  NUMBER_STATE_LOCKED:
    "This number can no longer be modified because it is already finalized or refunded.",
  NUMBER_ORDER_NOT_FOUND: "Number order was not found.",
  PIN_FORMAT_INVALID: "PIN must be exactly 6 digits.",
  INCORRECT_TRANSACTION_PIN: "Incorrect transaction PIN. Please try again.",
  TOO_MANY_PIN_ATTEMPTS:
    "Too many incorrect PIN attempts. Please try again later.",
  PIN_NOT_SET:
    "Set up your 6-digit transaction PIN before completing a purchase.",
  INSUFFICIENT_WALLET_BALANCE:
    "Insufficient wallet balance for this purchase.",
  ACCOUNT_NOT_VERIFIED:
    "Please verify your account before completing transactions.",
  ACCOUNT_FROZEN:
    "Your account is currently frozen. Contact support for assistance.",
  PRICE_CHANGED:
    "The price for this product has changed. Please review the updated total and confirm.",
};

const GSUBZ_CONFIG: Record<
  GsubzService,
  {
    label: string;
    blurb: string;
    Icon: typeof Gamepad2;
  }
> = {
  games: {
    label: "Game Top-Up",
    blurb: "Instant top-up for popular games.",
    Icon: Gamepad2,
  },
  gift_cards: {
    label: "Gift Cards",
    blurb: "Buy gift cards from top brands.",
    Icon: Gift,
  },
  esim: {
    label: "eSIM",
    blurb: "Travel data plans for any destination.",
    Icon: Globe,
  },
  education: {
    label: "Exam Pins",
    blurb: "WAEC, NECO, NABTEB and JAMB pins.",
    Icon: GraduationCap,
  },
  flights: {
    label: "Flight Booking",
    blurb: "Search and book domestic and international flights.",
    Icon: Plane,
  },
  bus: {
    label: "Bus Tickets",
    blurb: "Find available intercity buses and reserve seats.",
    Icon: BusFront,
  },
  virtual_numbers: {
    label: "Virtual Numbers",
    blurb: "Get one-time SMS numbers or rent a number.",
    Icon: Phone,
  },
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

async function extractEdgeError(
  err: any,
  fallback = "An unknown error occurred",
): Promise<ParsedEdgeError> {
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
      rawError:
        typeof parsed?.raw_error === "string" ? parsed.raw_error : undefined,
      currentAmountChargedNgn:
        typeof parsed?.current_amount_charged_ngn === "number"
          ? parsed.current_amount_charged_ngn
          : undefined,
    };
  }

  const context = err?.context;
  if (
    context &&
    typeof context === "object" &&
    typeof context.clone === "function"
  ) {
    const status =
      typeof context.status === "number" ? context.status : undefined;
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
          rawError:
            typeof parsed.raw_error === "string" ? parsed.raw_error : undefined,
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
      rawError:
        typeof parsed.raw_error === "string" ? parsed.raw_error : undefined,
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
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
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
      serviceID: String(body.serviceID ?? body.service_id ?? "")
        .trim()
        .toLowerCase(),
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
      contact:
        body.contact && typeof body.contact === "object" ? body.contact : {},
    };
  }
  if (category === "bus") {
    return {
      category,
      token: String(body.token ?? "").trim(),
      seats: Array.isArray(body.seats) ? body.seats : [],
      passengers: Array.isArray(body.passengers) ? body.passengers : [],
      contact:
        body.contact && typeof body.contact === "object" ? body.contact : {},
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

async function resolveBiometricEligibility(
  userId: string,
): Promise<BiometricEligibility> {
  try {
    const bridge = window.VevuBiometrics;
    if (!bridge?.signTransaction) return { eligible: false, deviceId: null };
    const { data: settings } = await supabase
      .from("user_biometric_settings")
      .select(
        "biometric_enabled, biometric_device_id, transaction_biometrics_enabled",
      )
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
      .select(
        "id, platform, is_active, biometric_transactions_enabled, public_key_algorithm, attestation_status",
      )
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
  const challengeId = String(
    challenge?.challenge_id ?? challenge?.id ?? "",
  ).trim();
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
    typeof signed === "object" && signed?.nonce
      ? String(signed.nonce).trim()
      : nonce;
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
  const {
    data: { session },
  } = await supabase.auth.getSession();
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
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) throw new Error("Not authenticated");
  const base = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const anon = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  if (!base || !anon) {
    throw new Error("Supabase environment variables are not configured.");
  }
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
    throw new Error(
      data?.message || data?.error || text.trim() || `Request failed (${res.status})`,
    );
  }
  return data;
}

export const Route = createFileRoute("/_authenticated/gsubz/$service")({
  head: ({ params }) => ({
    meta: [{ title: `Buy ${params.service} — VevuPay` }],
  }),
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
  const [biometricEligibility, setBiometricEligibility] =
    useState<BiometricEligibility>({ eligible: false, deviceId: null });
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
        throw new Error(
          preview?.message || preview?.error || "Could not fetch current price",
        );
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
    if (
      submitting ||
      biometricBusy ||
      !pinContext ||
      !user?.id ||
      !biometricEligibility.deviceId
    ) {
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
      const parsed = await extractEdgeError(
        err,
        "Purchase could not be completed.",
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

      {key === "games" && (
        <GamesFlow onReady={handleReadyForConfirm} busy={preparingPin} />
      )}
      {key === "gift_cards" && (
        <GiftCardsFlow onReady={handleReadyForConfirm} busy={preparingPin} />
      )}
      {key === "esim" && (
        <EsimFlow onReady={handleReadyForConfirm} busy={preparingPin} />
      )}
      {key === "education" && (
        <EducationFlow onReady={handleReadyForConfirm} busy={preparingPin} />
      )}
      {key === "flights" && (
        <FlightsFlow onReady={handleReadyForConfirm} busy={preparingPin} />
      )}
      {key === "bus" && (
        <BusFlow onReady={handleReadyForConfirm} busy={preparingPin} />
      )}
      {key === "virtual_numbers" && (
        <VirtualNumbersFlow onReady={handleReadyForConfirm} busy={preparingPin} />
      )}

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

      <ErrorPopup
        isOpen={!!apiError}
        message={apiError}
        onClose={() => setApiError(null)}
      />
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
    return () => {
      cancelled = true;
    };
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
    return () => {
      cancelled = true;
    };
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
        toast.success(
          res.playerName ? `Verified: ${res.playerName}` : "Player verified",
        );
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
      const parsed = await extractEdgeError(err, "Could not verify player ID.");
      setValidationError(parsed.message);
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
              <div
                key={i}
                className="aspect-square animate-pulse rounded-2xl bg-secondary/70"
              />
            ))}
          </div>
        ) : filteredGames.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-secondary/40 p-8 text-center">
            <p className="font-semibold text-foreground">No games found</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {searchQuery
                ? "Try a different search term."
                : "No games available right now."}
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
                    <img
                      src={g.image}
                      alt={g.name}
                      className="h-full w-full object-cover"
                    />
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
                  from ₦{Number(g.fromPrice ?? 0).toLocaleString()}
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
              <img
                src={selectedGame.image}
                alt={selectedGame.name}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="grid h-full w-full place-items-center text-sm font-black text-primary">
                {selectedGame.name.slice(0, 2).toUpperCase()}
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold text-foreground">
              {selectedGame.name}
            </p>
            {selectedGame.note && (
              <p className="truncate text-xs text-muted-foreground">
                {selectedGame.note}
              </p>
            )}
          </div>
        </div>

        {loadingLines ? (
          <div className="space-y-3">
            {[0, 1].map((i) => (
              <div
                key={i}
                className="h-40 animate-pulse rounded-2xl bg-secondary/70"
              />
            ))}
          </div>
        ) : lines.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-secondary/40 p-8 text-center">
            <p className="font-semibold text-foreground">No products available</p>
          </div>
        ) : (
          <div className="space-y-4">
            {lines.map((line) => (
              <div
                key={line.lineID}
                className="rounded-2xl border border-border bg-secondary/30 p-4"
              >
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-bold text-foreground">
                      {line.name}
                    </p>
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
          <p className="mb-1 text-xs font-bold uppercase tracking-wider text-primary">
            Selected
          </p>
          <p className="text-sm font-bold text-foreground">
            {selectedGame?.name}
          </p>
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
                      {req.required && (
                        <span className="text-destructive"> *</span>
                      )}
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
                        <option value="">
                          Select {req.label.toLowerCase()}
                        </option>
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
                className={`mt-4 flex w-full items-center justify-center gap-2 rounded-xl p-3 font-semibold transition ${
                  validated?.ok
                    ? "border border-success/30 bg-success/20 text-success"
                    : "border border-border bg-secondary text-foreground hover:bg-secondary/80 disabled:opacity-50"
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
                  <p className="mt-0.5 text-xs text-success/80">
                    Confirm this is the correct account before continuing.
                  </p>
                </div>
              )}

              {validationError && (
                <div
                  role="alert"
                  className="mt-3 flex items-start gap-2 rounded-lg bg-destructive/10 p-3 text-sm text-destructive"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{validationError}</span>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-border bg-secondary/40 p-4 text-sm text-muted-foreground">
            This product does not require any player information. You can proceed
            to payment.
          </div>
        )}

        <button
          type="button"
          onClick={proceedToPurchase}
          disabled={busy || (needsValidation && !validated?.ok)}
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary p-3 font-semibold text-primary-foreground shadow-md hover:bg-primary/90 disabled:opacity-50"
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
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [brands, setBrands] = useState<GiftCardBrand[]>([]);
  const [loadingBrands, setLoadingBrands] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedBrand, setSelectedBrand] = useState<GiftCardBrand | null>(null);
  const [lines, setLines] = useState<ProductLine[]>([]);
  const [loadingLines, setLoadingLines] = useState(false);
  const [pendingProduct, setPendingProduct] = useState<{
    line: ProductLine;
    product: Product;
  } | null>(null);
  const [giftFields, setGiftFields] = useState<Record<string, string>>({});
  const [giftFieldError, setGiftFieldError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoadingBrands(true);
      try {
        const data = await callCatalogue({ domain: "gift_cards" });
        if (!cancelled) setBrands(data.brands ?? []);
      } catch (err: any) {
        if (!cancelled) toast.error(getCleanErrorMessage(err));
      } finally {
        if (!cancelled) setLoadingBrands(false);
      }
    })();
    return () => {
      cancelled = true;
    };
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
          brandID: String(selectedBrand.brandID),
        });
        if (!cancelled) setLines(data.lines ?? []);
      } catch (err: any) {
        if (!cancelled) toast.error(getCleanErrorMessage(err));
      } finally {
        if (!cancelled) setLoadingLines(false);
      }
    })();
    return () => {
      cancelled = true;
    };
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
              <div
                key={i}
                className="h-28 animate-pulse rounded-2xl bg-secondary/70"
              />
            ))}
          </div>
        ) : filteredBrands.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-secondary/40 p-8 text-center">
            <p className="font-semibold text-foreground">
              No gift cards available
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              {searchQuery ? "Try a different search term." : "Check back later."}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            {filteredBrands.map((b) => (
              <button
                key={b.brandID}
                type="button"
                onClick={() => {
                  setSelectedBrand(b);
                  setStep(2);
                }}
                className="flex items-center gap-3 rounded-2xl border border-border bg-secondary/60 p-3 text-left transition hover:border-primary/50 hover:bg-secondary"
              >
                <div className="h-12 w-12 shrink-0 overflow-hidden rounded-xl bg-primary/10">
                  {b.image ? (
                    <img
                      src={b.image}
                      alt={b.name}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="grid h-full w-full place-items-center text-sm font-black text-primary">
                      {b.name.slice(0, 2).toUpperCase()}
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold text-foreground">
                    {b.name}
                  </p>
                  <p className="text-xs font-semibold text-primary">
                    from ₦{Number(b.fromPrice ?? 0).toLocaleString()}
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
              <img
                src={selectedBrand.image}
                alt={selectedBrand.name}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="grid h-full w-full place-items-center text-sm font-black text-primary">
                {selectedBrand.name.slice(0, 2).toUpperCase()}
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold text-foreground">
              {selectedBrand.name}
            </p>
            <p className="text-xs text-muted-foreground">
              Choose a denomination
            </p>
          </div>
        </div>

        {loadingLines ? (
          <div className="grid grid-cols-2 gap-3">
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-24 animate-pulse rounded-2xl bg-secondary/70"
              />
            ))}
          </div>
        ) : lines.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-secondary/40 p-8 text-center">
            <p className="font-semibold text-foreground">
              No denominations available
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {lines.map((line) => (
              <div
                key={line.lineID}
                className="rounded-2xl border border-border bg-secondary/30 p-4"
              >
                <div className="mb-3 flex items-center justify-between gap-2">
                  <p className="text-sm font-bold text-foreground">
                    {line.name}
                  </p>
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
                        if (line.requirements?.length) {
                          setPendingProduct({ line, product });
                          setGiftFields({});
                          setGiftFieldError("");
                          setStep(3);
                          return;
                        }
                        const label = line.region
                          ? `${selectedBrand.name} (${line.region}) · ${product.name}`
                          : `${selectedBrand.name} · ${product.name}`;
                        onReady({
                          category: "gift_cards",
                          summaryLabel: label,
                          cataloguePrice: product.price,
                          body: {
                            brandID: selectedBrand.brandID,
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

  if (step === 3 && selectedBrand && pendingProduct) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={() => {
            setStep(2);
            setPendingProduct(null);
            setGiftFieldError("");
          }}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary"
        >
          <ArrowLeft className="h-4 w-4" /> Back to denominations
        </button>
        <div className="rounded-2xl border border-border bg-secondary/40 p-4">
          <p className="text-sm font-bold text-foreground">
            {selectedBrand.name} · {pendingProduct.product.name}
          </p>
          <p className="mt-1 text-xl font-extrabold text-primary">
            ₦{pendingProduct.product.price.toLocaleString()}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Complete the details required for this gift card.
          </p>
        </div>
        <div className="space-y-3 rounded-2xl border border-border bg-card p-4">
          {pendingProduct.line.requirements.map((field) => (
            <div key={field.field}>
              <label className="mb-1 block text-xs font-semibold text-muted-foreground">
                {field.label}
                {field.required ? " *" : ""}
              </label>
              {field.options?.length ? (
                <select
                  value={giftFields[field.field] ?? ""}
                  onChange={(event) =>
                    setGiftFields((current) => ({
                      ...current,
                      [field.field]: event.target.value,
                    }))
                  }
                  className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
                >
                  <option value="">Choose {field.label}</option>
                  {field.options.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type={
                    field.type === "number"
                      ? "number"
                      : field.type === "email"
                      ? "email"
                      : "text"
                  }
                  value={giftFields[field.field] ?? ""}
                  onChange={(event) =>
                    setGiftFields((current) => ({
                      ...current,
                      [field.field]: event.target.value,
                    }))
                  }
                  placeholder={field.label}
                  className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
                />
              )}
            </div>
          ))}
        </div>
        {giftFieldError && (
          <p role="alert" className="text-xs text-destructive">
            {giftFieldError}
          </p>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            const missing = pendingProduct.line.requirements.some(
              (field) =>
                field.required &&
                !String(giftFields[field.field] ?? "").trim(),
            );
            if (missing) {
              setGiftFieldError("Complete all required fields.");
              return;
            }
            const label = `${selectedBrand.name} · ${pendingProduct.line.name} · ${pendingProduct.product.name}`;
            onReady({
              category: "gift_cards",
              summaryLabel: label,
              cataloguePrice: pendingProduct.product.price,
              body: {
                brandID: selectedBrand.brandID,
                productID: pendingProduct.product.productID,
                customer_input: giftFields,
              },
            });
          }}
          className="w-full rounded-xl bg-primary p-3 font-bold text-primary-foreground disabled:opacity-50"
        >
          Continue to secure payment
        </button>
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
  const [selectedCountry, setSelectedCountry] = useState<EsimCountry | null>(
    null,
  );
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
    return () => {
      cancelled = true;
    };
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
    return () => {
      cancelled = true;
    };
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
              <div
                key={i}
                className="h-14 animate-pulse rounded-xl bg-secondary/70"
              />
            ))}
          </div>
        ) : filteredCountries.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-secondary/40 p-8 text-center">
            <p className="font-semibold text-foreground">
              No countries available
            </p>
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
                  <p className="text-sm font-bold text-foreground">
                    {c.country}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {c.locationCodes}
                  </p>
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
          <p className="text-sm font-bold text-foreground">
            {selectedCountry.country}
          </p>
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
              <div
                key={i}
                className="h-20 animate-pulse rounded-xl bg-secondary/70"
              />
            ))}
          </div>
        ) : packages.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-secondary/40 p-8 text-center">
            <p className="font-semibold text-foreground">
              No packages available
            </p>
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
                  <p className="truncate text-sm font-bold text-foreground">
                    {pkg.name}
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {pkg.dataGB}GB · {pkg.duration}{" "}
                    {pkg.durationUnit.toLowerCase()}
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
  const [selectedService, setSelectedService] = useState<ExamService | null>(
    null,
  );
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
    return () => {
      cancelled = true;
    };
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
      <div className="space-y-3">
        <div className="rounded-2xl border border-border bg-secondary/30 p-4">
          <p className="text-sm font-bold text-foreground">
            Choose an examination body
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Select an exam to view its currently available PIN plans.
          </p>
        </div>
        {loadingServices ? (
          <div className="space-y-2">
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-[76px] animate-pulse rounded-2xl bg-secondary/70"
              />
            ))}
          </div>
        ) : services.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-secondary/40 p-8 text-center">
            <p className="font-semibold text-foreground">
              No exam services returned
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Please try again later.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {services.map((svc) => {
              const hasPlans = svc.plans.length > 0;
              return (
                <button
                  key={svc.serviceID}
                  type="button"
                  disabled={!hasPlans}
                  onClick={() => {
                    if (!hasPlans) return;
                    setSelectedService(svc);
                    setSelectedPlan(
                      svc.plans.length === 1 ? svc.plans[0] : null,
                    );
                    setStep(2);
                  }}
                  className={`flex w-full items-center gap-3 rounded-2xl border p-3.5 text-left transition ${
                    hasPlans
                      ? "border-border bg-card hover:border-primary/50 hover:bg-secondary/50"
                      : "border-border/70 bg-secondary/20 opacity-70"
                  }`}
                >
                  <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-sm font-black text-primary">
                    {svc.displayName.slice(0, 2).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold text-foreground">
                      {svc.displayName}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {hasPlans
                        ? `${svc.plans.length} available plan${svc.plans.length === 1 ? "" : "s"}`
                        : "Plans currently unavailable"}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    {svc.min_price_ngn !== null ? (
                      <p className="text-sm font-extrabold text-primary">
                        ₦{svc.min_price_ngn.toLocaleString()}
                      </p>
                    ) : (
                      <span className="rounded-full bg-secondary px-2 py-1 text-[10px] font-semibold text-muted-foreground">
                        Unavailable
                      </span>
                    )}
                    {hasPlans && (
                      <span className="mt-1 block text-[10px] text-muted-foreground">
                        View plans →
                      </span>
                    )}
                  </div>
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
              Our exam pin provider isn't returning plans for this service right
              now. Please try a different exam or come back later.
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
          <p className="mb-1 text-xs font-bold uppercase tracking-wider text-primary">
            Selected Exam
          </p>
          <p className="text-lg font-extrabold text-foreground">
            {selectedService.displayName}
          </p>
        </div>

        {selectedService.plans.length > 1 && (
          <div className="space-y-2">
            <p className="text-sm font-semibold text-foreground">
              Choose a plan
            </p>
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
                    <p className="text-sm font-bold text-foreground">
                      {plan.displayName}
                    </p>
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
            <p className="text-xs font-semibold uppercase text-muted-foreground">
              Plan
            </p>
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
          <p className="mt-1 text-xs font-bold text-foreground">
            Your PIN will appear in Transactions → Receipt after successful
            delivery.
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
          className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary p-3 font-semibold text-primary-foreground shadow-md hover:bg-primary/90 disabled:opacity-50"
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          Continue to payment
        </button>
      </div>
    );
  }

  return null;
}

// ── Flight Booking Flow ───────────────────────────────────────────────
type FlightAirport = {
  code: string;
  name: string;
  city: string;
  country: string;
};

type FlightJourney = {
  from: string;
  to: string;
  departsAt: string;
  arrivesAt: string;
  duration: string;
  stops: number;
  flightNumber: string;
  baggage?: string;
};

type FlightOffer = {
  token: string;
  airline: string;
  airlineCode: string;
  logo?: string | null;
  amount: number;
  retail_price_ngn?: number;
  refundable?: boolean;
  journeys: FlightJourney[];
};

type FlightPassenger = {
  type: "adult" | "child" | "infant";
  title: "Mr" | "Mrs" | "Ms" | "Miss" | "Master";
  first_name: string;
  last_name: string;
  gender: "male" | "female";
  country_code: string;
  passport_number?: string;
  passport_expiry?: string;
};

function makeFlightPassengers(
  adults: number,
  children: number,
  infants: number,
): FlightPassenger[] {
  return [
    ...Array.from({ length: adults }, () => ({
      type: "adult" as const,
      title: "Mr" as const,
      first_name: "",
      last_name: "",
      gender: "male" as const,
      country_code: "NG",
    })),
    ...Array.from({ length: children }, () => ({
      type: "child" as const,
      title: "Master" as const,
      first_name: "",
      last_name: "",
      gender: "male" as const,
      country_code: "NG",
    })),
    ...Array.from({ length: infants }, () => ({
      type: "infant" as const,
      title: "Master" as const,
      first_name: "",
      last_name: "",
      gender: "male" as const,
      country_code: "NG",
    })),
  ];
}

function FlightsFlow({
  onReady,
  busy,
}: {
  onReady: (payload: ConfirmPayload) => void;
  busy: boolean;
}) {
  const [airports, setAirports] = useState<FlightAirport[]>([]);
  const [loadingAirports, setLoadingAirports] = useState(true);
  const [origin, setOrigin] = useState("");
  const [destination, setDestination] = useState("");
  const [departureDate, setDepartureDate] = useState(
    new Date().toISOString().slice(0, 10),
  );
  const [returnDate, setReturnDate] = useState("");
  const [tripType, setTripType] = useState<"oneway" | "return">("oneway");
  const [adults, setAdults] = useState(1);
  const [children, setChildren] = useState(0);
  const [infants, setInfants] = useState(0);
  const [cabin, setCabin] = useState("economy");
  const [searching, setSearching] = useState(false);
  const [searchID, setSearchID] = useState("");
  const [offers, setOffers] = useState<FlightOffer[]>([]);
  const [selectedOffer, setSelectedOffer] = useState<FlightOffer | null>(null);
  const [passengers, setPassengers] = useState<FlightPassenger[]>(
    makeFlightPassengers(1, 0, 0),
  );
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [passengerError, setPassengerError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await callCatalogue({
          domain: "flights",
          action: "airports",
          all: "true",
        });
        if (!cancelled) {
          const list = Array.isArray(data?.airports) ? data.airports : [];
          setAirports(list);
          if (list.length > 0) {
            setOrigin(
              list.find((airport: FlightAirport) => airport.code === "LOS")
                ?.code ?? list[0].code,
            );
            setDestination(
              list.find((airport: FlightAirport) => airport.code === "ABV")
                ?.code ?? list[Math.min(1, list.length - 1)].code,
            );
          }
        }
      } catch (error: any) {
        if (!cancelled) toast.error(getCleanErrorMessage(error));
      } finally {
        if (!cancelled) setLoadingAirports(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    setPassengers(makeFlightPassengers(adults, children, infants));
  }, [adults, children, infants]);

  const originAirport = airports.find((airport) => airport.code === origin);
  const destinationAirport = airports.find(
    (airport) => airport.code === destination,
  );
  const international = Boolean(
    originAirport &&
      destinationAirport &&
      originAirport.country !== destinationAirport.country,
  );
  const passengerCount = adults + children + infants;

  const searchFlights = async () => {
    if (!origin || !destination || origin === destination) {
      toast.error("Choose two different airports.");
      return;
    }
    if (
      !departureDate ||
      (tripType === "return" && (!returnDate || returnDate < departureDate))
    ) {
      toast.error("Choose valid travel dates.");
      return;
    }
    if (infants > adults) {
      toast.error("Each infant must travel with an adult.");
      return;
    }
    setSearching(true);
    setOffers([]);
    setSelectedOffer(null);
    try {
      const data = await callCataloguePost({
        action: "search_flights",
        origin,
        destination,
        departure_date: departureDate,
        return_date: tripType === "return" ? returnDate : undefined,
        adults,
        children,
        infants,
        cabin,
      });
      if (data?.status === "failed") {
        throw new Error(
          data?.api_response || data?.description || "Flight search failed.",
        );
      }
      setSearchID(String(data.searchID ?? ""));
      setOffers(Array.isArray(data.offers) ? data.offers : []);
      if (!Array.isArray(data.offers) || data.offers.length === 0) {
        toast.info("No flights were found for those dates.");
      }
    } catch (error: any) {
      toast.error(getCleanErrorMessage(error));
    } finally {
      setSearching(false);
    }
  };

  const updatePassenger = (
    index: number,
    patch: Partial<FlightPassenger>,
  ) => {
    setPassengers((current) =>
      current.map((passenger, itemIndex) =>
        itemIndex === index ? { ...passenger, ...patch } : passenger,
      ),
    );
  };

  const continueToPayment = () => {
    if (!selectedOffer || !searchID) return;
    const lastTravelDate = tripType === "return" ? returnDate : departureDate;
    const incomplete = passengers.some((passenger) => {
      const validName =
        /^[A-Za-z]+$/.test(passenger.first_name.trim()) &&
        /^[A-Za-z]+$/.test(passenger.last_name.trim());
      const validPassport =
        !international ||
        (Boolean(passenger.passport_number?.trim()) &&
          Boolean(passenger.passport_expiry) &&
          new Date(passenger.passport_expiry as string).getTime() >
            new Date(`${lastTravelDate}T00:00:00`).getTime());
      return !validName || !validPassport;
    });
    if (incomplete || !email.trim() || !phone.trim()) {
      setPassengerError(
        "Complete every passenger's name, contact details and any required passport information.",
      );
      return;
    }
    setPassengerError("");
    onReady({
      category: "flights",
      summaryLabel: `${originAirport?.city ?? origin} → ${destinationAirport?.city ?? destination} · ${selectedOffer.airline}`,
      cataloguePrice: Number(
        selectedOffer.retail_price_ngn ?? selectedOffer.amount,
      ),
      body: {
        searchID,
        token: selectedOffer.token,
        passengers,
        contact: { email: email.trim(), phone: phone.trim() },
        origin,
        destination,
        departure_date: departureDate,
        return_date: tripType === "return" ? returnDate : "",
      },
    });
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-border bg-secondary/30 p-4">
        <div className="mb-3 flex items-center gap-2">
          <Plane className="h-5 w-5 text-primary" />
          <p className="text-sm font-bold text-foreground">Find your flight</p>
        </div>
        <div className="mb-3 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setTripType("oneway")}
            className={`rounded-xl border px-3 py-2 text-xs font-semibold ${
              tripType === "oneway"
                ? "border-primary bg-primary/10 text-primary"
                : "border-border bg-card text-muted-foreground"
            }`}
          >
            One way
          </button>
          <button
            type="button"
            onClick={() => setTripType("return")}
            className={`rounded-xl border px-3 py-2 text-xs font-semibold ${
              tripType === "return"
                ? "border-primary bg-primary/10 text-primary"
                : "border-border bg-card text-muted-foreground"
            }`}
          >
            Return
          </button>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-muted-foreground">
              From
            </label>
            <select
              value={origin}
              onChange={(event) => setOrigin(event.target.value)}
              disabled={loadingAirports}
              className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
            >
              {airports.map((airport) => (
                <option key={airport.code} value={airport.code}>
                  {airport.city || airport.name} ({airport.code})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-muted-foreground">
              To
            </label>
            <select
              value={destination}
              onChange={(event) => setDestination(event.target.value)}
              disabled={loadingAirports}
              className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
            >
              {airports.map((airport) => (
                <option key={airport.code} value={airport.code}>
                  {airport.city || airport.name} ({airport.code})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-muted-foreground">
              Departure
            </label>
            <input
              type="date"
              min={new Date().toISOString().slice(0, 10)}
              value={departureDate}
              onChange={(event) => setDepartureDate(event.target.value)}
              className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
            />
          </div>
          {tripType === "return" && (
            <div>
              <label className="mb-1 block text-xs font-semibold text-muted-foreground">
                Return
              </label>
              <input
                type="date"
                min={departureDate}
                value={returnDate}
                onChange={(event) => setReturnDate(event.target.value)}
                className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
              />
            </div>
          )}
          <div>
            <label className="mb-1 block text-xs font-semibold text-muted-foreground">
              Adults
            </label>
            <select
              value={adults}
              onChange={(event) => setAdults(Number(event.target.value))}
              className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
            >
              {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-muted-foreground">
              Children
            </label>
            <select
              value={children}
              onChange={(event) => setChildren(Number(event.target.value))}
              className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
            >
              {[0, 1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-muted-foreground">
              Infants
            </label>
            <select
              value={infants}
              onChange={(event) => setInfants(Number(event.target.value))}
              className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
            >
              {[0, 1, 2, 3].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-muted-foreground">
              Cabin
            </label>
            <select
              value={cabin}
              onChange={(event) => setCabin(event.target.value)}
              className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
            >
              <option value="economy">Economy</option>
              <option value="premium_economy">Premium Economy</option>
              <option value="business">Business</option>
              <option value="first">First</option>
            </select>
          </div>
        </div>
        <button
          type="button"
          onClick={searchFlights}
          disabled={loadingAirports || searching || passengerCount < 1}
          className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-primary p-3 font-bold text-primary-foreground disabled:opacity-50"
        >
          {searching ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Search className="h-4 w-4" />
          )}
          {searching ? "Searching flights…" : "Search flights"}
        </button>
      </div>

      {offers.length > 0 && !selectedOffer && (
        <div className="space-y-2">
          <p className="text-sm font-bold text-foreground">
            Available flights ({offers.length})
          </p>
          {offers.map((offer, index) => {
            const firstJourney = offer.journeys?.[0];
            const lastJourney = offer.journeys?.[offer.journeys.length - 1];
            return (
              <button
                key={`${offer.token}-${index}`}
                type="button"
                onClick={() => setSelectedOffer(offer)}
                className="w-full rounded-2xl border border-border bg-card p-4 text-left transition hover:border-primary/50"
              >
                <div className="flex items-center gap-3">
                  {offer.logo ? (
                    <img
                      src={offer.logo}
                      alt=""
                      className="h-10 w-10 rounded-lg object-contain"
                    />
                  ) : (
                    <div className="grid h-10 w-10 place-items-center rounded-lg bg-primary/10 text-xs font-black text-primary">
                      {offer.airlineCode || "AIR"}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold text-foreground">
                      {offer.airline}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {firstJourney?.flightNumber || "Flight option"} ·{" "}
                      {firstJourney?.duration || "Duration varies"}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-extrabold text-primary">
                      ₦
                      {Number(
                        offer.retail_price_ngn ?? offer.amount,
                      ).toLocaleString()}
                    </p>
                    <p className="text-[10px] text-muted-foreground">
                      per booking
                    </p>
                  </div>
                </div>
                <div className="mt-3 flex items-center justify-between gap-2 border-t border-border pt-3 text-xs">
                  <span className="font-semibold text-foreground">
                    {firstJourney?.departsAt
                      ? new Date(firstJourney.departsAt).toLocaleString()
                      : "Departure time"}
                  </span>
                  <span className="text-muted-foreground">→</span>
                  <span className="font-semibold text-foreground">
                    {lastJourney?.arrivesAt
                      ? new Date(lastJourney.arrivesAt).toLocaleString()
                      : "Arrival time"}
                  </span>
                </div>
                <p className="mt-2 text-[11px] text-muted-foreground">
                  {offer.refundable ? "Refundable fare" : "Non-refundable fare"}{" "}
                  · Select to enter passenger details
                </p>
              </button>
            );
          })}
        </div>
      )}

      {selectedOffer && (
        <div className="space-y-4">
          <button
            type="button"
            onClick={() => {
              setSelectedOffer(null);
              setPassengerError("");
            }}
            className="inline-flex items-center gap-1 text-sm font-semibold text-primary"
          >
            <ArrowLeft className="h-4 w-4" /> Back to flights
          </button>
          <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4">
            <p className="text-xs font-bold uppercase tracking-wide text-primary">
              Selected flight
            </p>
            <p className="mt-1 text-sm font-bold text-foreground">
              {selectedOffer.airline} · {origin} → {destination}
            </p>
            <p className="mt-1 text-xl font-extrabold text-primary">
              ₦
              {Number(
                selectedOffer.retail_price_ngn ?? selectedOffer.amount,
              ).toLocaleString()}
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              The final fare will be checked again before payment.
            </p>
          </div>
          <div className="space-y-3">
            <p className="text-sm font-bold text-foreground">
              Passenger details ({passengers.length})
            </p>
            {passengers.map((passenger, index) => (
              <div
                key={index}
                className="space-y-3 rounded-2xl border border-border bg-secondary/30 p-3"
              >
                <p className="text-xs font-bold uppercase tracking-wide text-primary">
                  Passenger {index + 1} · {passenger.type}
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={passenger.title}
                    onChange={(event) =>
                      updatePassenger(index, {
                        title: event.target.value as FlightPassenger["title"],
                      })
                    }
                    className="rounded-xl border border-border bg-background p-2.5 text-sm text-foreground"
                  >
                    <option>Mr</option>
                    <option>Mrs</option>
                    <option>Ms</option>
                    <option>Miss</option>
                    <option>Master</option>
                  </select>
                  <select
                    value={passenger.gender}
                    onChange={(event) =>
                      updatePassenger(index, {
                        gender: event.target.value as FlightPassenger["gender"],
                      })
                    }
                    className="rounded-xl border border-border bg-background p-2.5 text-sm text-foreground"
                  >
                    <option value="male">Male</option>
                    <option value="female">Female</option>
                  </select>
                  <input
                    value={passenger.first_name}
                    onChange={(event) =>
                      updatePassenger(index, { first_name: event.target.value })
                    }
                    placeholder="First name"
                    className="rounded-xl border border-border bg-background p-2.5 text-sm text-foreground"
                  />
                  <input
                    value={passenger.last_name}
                    onChange={(event) =>
                      updatePassenger(index, { last_name: event.target.value })
                    }
                    placeholder="Last name"
                    className="rounded-xl border border-border bg-background p-2.5 text-sm text-foreground"
                  />
                </div>
                {international && (
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      value={passenger.passport_number ?? ""}
                      onChange={(event) =>
                        updatePassenger(index, {
                          passport_number: event.target.value,
                        })
                      }
                      placeholder="Passport number"
                      className="rounded-xl border border-border bg-background p-2.5 text-sm text-foreground"
                    />
                    <input
                      type="date"
                      value={passenger.passport_expiry ?? ""}
                      onChange={(event) =>
                        updatePassenger(index, {
                          passport_expiry: event.target.value,
                        })
                      }
                      className="rounded-xl border border-border bg-background p-2.5 text-sm text-foreground"
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
          <div className="space-y-2 rounded-2xl border border-border bg-secondary/30 p-3">
            <p className="text-sm font-bold text-foreground">Contact details</p>
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="Email address"
              className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
            />
            <input
              type="tel"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              placeholder="Phone number"
              className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
            />
          </div>
          {passengerError && (
            <p role="alert" className="text-xs text-destructive">
              {passengerError}
            </p>
          )}
          <button
            type="button"
            onClick={continueToPayment}
            disabled={busy}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary p-3 font-bold text-primary-foreground disabled:opacity-50"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}Continue to
            secure payment
          </button>
        </div>
      )}
    </div>
  );
}

// ── Bus Ticket Booking Flow ──────────────────────────────────────────
type BusCompany = { companyID: string; name: string; logo?: string | null };
type BusTerminal = { terminalID: string; name: string; address?: string | null };
type BusTrip = {
  token: string;
  company: string;
  bus: string;
  departureDate: string;
  departureTime: string;
  pricePerSeat: number;
  availableSeats: number[];
  seatsAvailable: number;
};
type BusPassenger = {
  first_name: string;
  last_name: string;
  gender: "male" | "female";
};

function BusFlow({
  onReady,
  busy,
}: {
  onReady: (payload: ConfirmPayload) => void;
  busy: boolean;
}) {
  const [companies, setCompanies] = useState<BusCompany[]>([]);
  const [companyID, setCompanyID] = useState("");
  const [fromTerminals, setFromTerminals] = useState<BusTerminal[]>([]);
  const [toTerminals, setToTerminals] = useState<BusTerminal[]>([]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [passengerCount, setPassengerCount] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadingTerminals, setLoadingTerminals] = useState(false);
  const [terminalsError, setTerminalsError] = useState<string | null>(null);
  const [terminalsRetryTick, setTerminalsRetryTick] = useState(0);
  const [searching, setSearching] = useState(false);
  const [trips, setTrips] = useState<BusTrip[]>([]);
  const [selectedTrip, setSelectedTrip] = useState<BusTrip | null>(null);
  const [selectedSeats, setSelectedSeats] = useState<number[]>([]);
  const [passengers, setPassengers] = useState<BusPassenger[]>([
    { first_name: "", last_name: "", gender: "male" },
  ]);
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [nextOfKinName, setNextOfKinName] = useState("");
  const [nextOfKinPhone, setNextOfKinPhone] = useState("");
  const [formError, setFormError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await callCatalogue({
          domain: "bus",
          action: "companies",
        });
        if (!cancelled) {
          const list = Array.isArray(data?.companies) ? data.companies : [];
          setCompanies(list);
          if (list.length) setCompanyID(String(list[0].companyID));
        }
      } catch (error: any) {
        if (!cancelled) toast.error(getCleanErrorMessage(error));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!companyID) return;
    let cancelled = false;
    setLoadingTerminals(true);
    setTerminalsError(null);
    setFrom("");
    setTo("");
    setFromTerminals([]);
    setToTerminals([]);
    setTrips([]);
    setSelectedTrip(null);
    (async () => {
      try {
        const data = await callCatalogue({
          domain: "bus",
          action: "terminals",
          companyID,
        });
        if (!cancelled) {
          setFromTerminals(
            Array.isArray(data?.terminals) ? data.terminals : [],
          );
          setTerminalsError(null);
        }
      } catch (error: any) {
        if (!cancelled) {
          const msg = getCleanErrorMessage(error);
          setTerminalsError(msg);
          toast.error(msg);
        }
      } finally {
        if (!cancelled) setLoadingTerminals(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [companyID, terminalsRetryTick]);

  useEffect(() => {
    if (!companyID || !from) {
      setToTerminals([]);
      setTo("");
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const data = await callCatalogue({
          domain: "bus",
          action: "terminals",
          companyID,
          from,
        });
        if (!cancelled) {
          const list = Array.isArray(data?.terminals) ? data.terminals : [];
          setToTerminals(list);
          setTo("");
          setTerminalsError(null);
        }
      } catch (error: any) {
        if (!cancelled) {
          const msg = getCleanErrorMessage(error);
          setTerminalsError(msg);
          toast.error(msg);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [companyID, from, terminalsRetryTick]);

  useEffect(() => {
    setPassengers(
      Array.from({ length: passengerCount }, () => ({
        first_name: "",
        last_name: "",
        gender: "male" as const,
      })),
    );
    setSelectedSeats([]);
  }, [passengerCount]);

  const searchTrips = async () => {
    if (!companyID || !from || !to || from === to || !date) {
      toast.error("Complete the company, route and travel date.");
      return;
    }
    setSearching(true);
    setTrips([]);
    setSelectedTrip(null);
    setSelectedSeats([]);
    try {
      const data = await callCatalogue({
        domain: "bus",
        action: "trips",
        companyID,
        from,
        to,
        date,
        passengers: String(passengerCount),
      });
      if (data?.status === "failed") {
        throw new Error(
          data?.api_response || data?.description || "Bus search failed.",
        );
      }
      const list = Array.isArray(data?.trips) ? data.trips : [];
      setTrips(list);
      if (!list.length) toast.info("No bus trips were found for that date.");
    } catch (error: any) {
      toast.error(getCleanErrorMessage(error));
    } finally {
      setSearching(false);
    }
  };

  const toggleSeat = (seat: number) => {
    setSelectedSeats((current) =>
      current.includes(seat)
        ? current.filter((value) => value !== seat)
        : current.length >= passengerCount
        ? current
        : [...current, seat].sort((a, b) => a - b),
    );
  };

  const continueToPayment = () => {
    if (!selectedTrip || selectedSeats.length !== passengerCount) {
      setFormError(
        `Select exactly ${passengerCount} available seat${passengerCount === 1 ? "" : "s"}.`,
      );
      return;
    }
    if (
      passengers.some(
        (passenger) =>
          !passenger.first_name.trim() || !passenger.last_name.trim(),
      ) ||
      !email.trim() ||
      !phone.trim() ||
      !nextOfKinName.trim() ||
      !nextOfKinPhone.trim()
    ) {
      setFormError("Complete every passenger and contact field.");
      return;
    }
    setFormError("");
    const company = companies.find((item) => item.companyID === companyID);
    const fromName =
      fromTerminals.find((item) => item.terminalID === from)?.name ?? from;
    const toName =
      toTerminals.find((item) => item.terminalID === to)?.name ?? to;
    onReady({
      category: "bus",
      summaryLabel: `${company?.name ?? "Bus"} · ${fromName} → ${toName} · ${passengerCount} seat${passengerCount === 1 ? "" : "s"}`,
      cataloguePrice: Number(selectedTrip.pricePerSeat) * passengerCount,
      body: {
        token: selectedTrip.token,
        seats: selectedSeats,
        passengers,
        contact: {
          email: email.trim(),
          phone: phone.trim(),
          next_of_kin_name: nextOfKinName.trim(),
          next_of_kin_phone: nextOfKinPhone.trim(),
        },
        companyID,
        from,
        to,
        date,
        passengerCount,
      },
    });
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-border bg-secondary/30 p-4">
        <div className="mb-3 flex items-center gap-2">
          <BusFront className="h-5 w-5 text-primary" />
          <p className="text-sm font-bold text-foreground">
            Find an intercity bus
          </p>
        </div>
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-muted-foreground">
              Bus company
            </label>
            <select
              value={companyID}
              onChange={(event) => setCompanyID(event.target.value)}
              disabled={loading || !companies.length}
              className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
            >
              {companies.map((company) => (
                <option key={company.companyID} value={company.companyID}>
                  {company.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-muted-foreground">
                Departure terminal
              </label>
              <select
                value={from}
                onChange={(event) => setFrom(event.target.value)}
                disabled={loadingTerminals || !fromTerminals.length}
                className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
              >
                <option value="">Choose departure</option>
                {fromTerminals.map((terminal) => (
                  <option
                    key={terminal.terminalID}
                    value={terminal.terminalID}
                  >
                    {terminal.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-muted-foreground">
                Destination
              </label>
              <select
                value={to}
                onChange={(event) => setTo(event.target.value)}
                disabled={!from || !toTerminals.length}
                className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
              >
                <option value="">Choose destination</option>
                {toTerminals.map((terminal) => (
                  <option
                    key={terminal.terminalID}
                    value={terminal.terminalID}
                  >
                    {terminal.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {terminalsError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive"
            >
              <span>{terminalsError}</span>
              <button
                type="button"
                onClick={() => setTerminalsRetryTick((tick) => tick + 1)}
                className="shrink-0 rounded-lg border border-destructive/40 px-2.5 py-1 font-semibold hover:bg-destructive/10"
              >
                Retry
              </button>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-muted-foreground">
                Travel date
              </label>
              <input
                type="date"
                min={new Date().toISOString().slice(0, 10)}
                value={date}
                onChange={(event) => setDate(event.target.value)}
                className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-muted-foreground">
                Passengers
              </label>
              <select
                value={passengerCount}
                onChange={(event) =>
                  setPassengerCount(Number(event.target.value))
                }
                className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
              >
                {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={searchTrips}
          disabled={
            loading || loadingTerminals || searching || !companyID || !from || !to
          }
          className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-primary p-3 font-bold text-primary-foreground disabled:opacity-50"
        >
          {searching ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Search className="h-4 w-4" />
          )}
          {searching ? "Searching buses…" : "Search buses"}
        </button>
      </div>

      {trips.length > 0 && !selectedTrip && (
        <div className="space-y-2">
          <p className="text-sm font-bold text-foreground">
            Available trips ({trips.length})
          </p>
          {trips.map((trip, index) => (
            <button
              key={`${trip.token}-${index}`}
              type="button"
              onClick={() => setSelectedTrip(trip)}
              className="w-full rounded-2xl border border-border bg-card p-4 text-left hover:border-primary/50"
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-bold text-foreground">
                    {trip.company ||
                      companies.find((item) => item.companyID === companyID)
                        ?.name}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {trip.bus} · {trip.departureTime}
                  </p>
                </div>
                <p className="text-sm font-extrabold text-primary">
                  ₦{Number(trip.pricePerSeat).toLocaleString()} / seat
                </p>
              </div>
              <div className="mt-3 flex items-center justify-between border-t border-border pt-3 text-xs">
                <span className="text-muted-foreground">
                  {trip.seatsAvailable} seats available
                </span>
                <span className="font-semibold text-primary">
                  Choose trip →
                </span>
              </div>
            </button>
          ))}
        </div>
      )}

      {selectedTrip && (
        <div className="space-y-4">
          <button
            type="button"
            onClick={() => {
              setSelectedTrip(null);
              setSelectedSeats([]);
            }}
            className="inline-flex items-center gap-1 text-sm font-semibold text-primary"
          >
            <ArrowLeft className="h-4 w-4" /> Back to trips
          </button>
          <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4">
            <p className="text-xs font-bold uppercase text-primary">
              Selected trip
            </p>
            <p className="mt-1 text-sm font-bold text-foreground">
              {selectedTrip.company} · {selectedTrip.bus}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {selectedTrip.departureDate} at {selectedTrip.departureTime}
            </p>
            <p className="mt-2 text-xl font-extrabold text-primary">
              ₦
              {(
                Number(selectedTrip.pricePerSeat) * passengerCount
              ).toLocaleString()}
            </p>
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-sm font-bold text-foreground">
                Choose {passengerCount} seat{passengerCount === 1 ? "" : "s"}
              </p>
              <p className="text-xs text-muted-foreground">
                {selectedSeats.length}/{passengerCount} selected
              </p>
            </div>
            <div className="grid grid-cols-4 gap-2">
              {(selectedTrip.availableSeats || []).map((seat) => (
                <button
                  key={seat}
                  type="button"
                  onClick={() => toggleSeat(Number(seat))}
                  className={`rounded-xl border p-3 text-sm font-bold ${
                    selectedSeats.includes(Number(seat))
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-card text-foreground"
                  }`}
                >
                  Seat {seat}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-3">
            <p className="text-sm font-bold text-foreground">
              Passenger details
            </p>
            {passengers.map((passenger, index) => (
              <div
                key={index}
                className="grid grid-cols-2 gap-2 rounded-xl border border-border bg-secondary/30 p-3"
              >
                <p className="col-span-2 text-xs font-bold text-primary">
                  Passenger {index + 1} · Seat {selectedSeats[index] ?? "—"}
                </p>
                <input
                  value={passenger.first_name}
                  onChange={(event) =>
                    setPassengers((current) =>
                      current.map((item, i) =>
                        i === index
                          ? { ...item, first_name: event.target.value }
                          : item,
                      ),
                    )
                  }
                  placeholder="First name"
                  className="rounded-xl border border-border bg-background p-2.5 text-sm text-foreground"
                />
                <input
                  value={passenger.last_name}
                  onChange={(event) =>
                    setPassengers((current) =>
                      current.map((item, i) =>
                        i === index
                          ? { ...item, last_name: event.target.value }
                          : item,
                      ),
                    )
                  }
                  placeholder="Last name"
                  className="rounded-xl border border-border bg-background p-2.5 text-sm text-foreground"
                />
                <select
                  value={passenger.gender}
                  onChange={(event) =>
                    setPassengers((current) =>
                      current.map((item, i) =>
                        i === index
                          ? {
                              ...item,
                              gender: event.target
                                .value as BusPassenger["gender"],
                            }
                          : item,
                      ),
                    )
                  }
                  className="col-span-2 rounded-xl border border-border bg-background p-2.5 text-sm text-foreground"
                >
                  <option value="male">Male</option>
                  <option value="female">Female</option>
                </select>
              </div>
            ))}
          </div>
          <div className="space-y-2 rounded-2xl border border-border bg-secondary/30 p-3">
            <p className="text-sm font-bold text-foreground">
              Contact and next of kin
            </p>
            <input
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="Email address"
              className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
            />
            <input
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              placeholder="Phone number"
              className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
            />
            <input
              value={nextOfKinName}
              onChange={(event) => setNextOfKinName(event.target.value)}
              placeholder="Next of kin full name"
              className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
            />
            <input
              value={nextOfKinPhone}
              onChange={(event) => setNextOfKinPhone(event.target.value)}
              placeholder="Next of kin phone"
              className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
            />
          </div>
          {formError && (
            <p role="alert" className="text-xs text-destructive">
              {formError}
            </p>
          )}
          <button
            type="button"
            onClick={continueToPayment}
            disabled={busy}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-primary p-3 font-bold text-primary-foreground disabled:opacity-50"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}Continue to
            secure payment
          </button>
        </div>
      )}
    </div>
  );
}

// ── Virtual Number Flow ──────────────────────────────────────────────
type NumberCountry = {
  countryID: string;
  name: string;
  iso: string;
  services: number;
  fromPrice: number;
  hours?: number[];
};
type NumberService = {
  serviceCode: string;
  name: string;
  price: number;
  stock: number | null;
  popular?: boolean;
  allApps?: boolean;
};

function VirtualNumbersFlow({
  onReady,
  busy,
}: {
  onReady: (payload: ConfirmPayload) => void;
  busy: boolean;
}) {
  const [type, setType] = useState<"otp" | "rental">("otp");
  const [countries, setCountries] = useState<NumberCountry[]>([]);
  const [countryID, setCountryID] = useState("");
  const [hours, setHours] = useState(24);
  const [services, setServices] = useState<NumberService[]>([]);
  const [search, setSearch] = useState("");
  const [loadingCountries, setLoadingCountries] = useState(true);
  const [loadingServices, setLoadingServices] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoadingCountries(true);
    setCountryID("");
    setServices([]);
    (async () => {
      try {
        const data = await callCatalogue({
          domain: "virtual_numbers",
          type,
        });
        if (!cancelled) {
          const list = Array.isArray(data?.countries) ? data.countries : [];
          setCountries(list);
          if (list.length) {
            setCountryID(String(list[0].countryID));
            if (
              type === "rental" &&
              Array.isArray(list[0].hours) &&
              list[0].hours.length
            ) {
              setHours(Number(list[0].hours[0]));
            }
          }
        }
      } catch (error: any) {
        if (!cancelled) toast.error(getCleanErrorMessage(error));
      } finally {
        if (!cancelled) setLoadingCountries(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [type]);

  const selectedCountry = countries.find(
    (country) => String(country.countryID) === countryID,
  );
  useEffect(() => {
    if (!countryID) {
      setServices([]);
      return;
    }
    let cancelled = false;
    setLoadingServices(true);
    (async () => {
      try {
        const data = await callCatalogue({
          domain: "virtual_numbers",
          action: "services",
          countryID,
          type,
          ...(type === "rental" ? { hours: String(hours) } : {}),
        });
        if (!cancelled) {
          setServices(Array.isArray(data?.services) ? data.services : []);
        }
      } catch (error: any) {
        if (!cancelled) {
          setServices([]);
          toast.error(getCleanErrorMessage(error));
        }
      } finally {
        if (!cancelled) setLoadingServices(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [countryID, type, hours]);

  const filteredServices = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q
      ? services.filter((service) => service.name.toLowerCase().includes(q))
      : services;
  }, [services, search]);

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-border bg-secondary/30 p-4">
        <div className="mb-2 flex items-center gap-2">
          <Phone className="h-5 w-5 text-primary" />
          <p className="text-sm font-bold text-foreground">
            Choose a virtual number
          </p>
        </div>
        <p className="mb-3 text-xs text-muted-foreground">
          Numbers receive SMS only. One-time numbers are for a single
          verification; rentals receive messages during the rental period.
        </p>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setType("otp")}
            className={`rounded-xl border p-3 text-sm font-semibold ${
              type === "otp"
                ? "border-primary bg-primary/10 text-primary"
                : "border-border bg-card text-muted-foreground"
            }`}
          >
            One-time OTP
          </button>
          <button
            type="button"
            onClick={() => setType("rental")}
            className={`rounded-xl border p-3 text-sm font-semibold ${
              type === "rental"
                ? "border-primary bg-primary/10 text-primary"
                : "border-border bg-card text-muted-foreground"
            }`}
          >
            Rental
          </button>
        </div>
        <div className="mt-3 space-y-3">
          <div>
            <label className="mb-1 block text-xs font-semibold text-muted-foreground">
              Country
            </label>
            <select
              value={countryID}
              onChange={(event) => {
                setCountryID(event.target.value);
                setSearch("");
              }}
              disabled={loadingCountries || !countries.length}
              className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
            >
              {countries.map((country) => (
                <option key={country.countryID} value={country.countryID}>
                  {country.name} · from ₦
                  {Number(country.fromPrice).toLocaleString()}
                </option>
              ))}
            </select>
          </div>
          {type === "rental" && (
            <div>
              <label className="mb-1 block text-xs font-semibold text-muted-foreground">
                Rental duration
              </label>
              <select
                value={hours}
                onChange={(event) => setHours(Number(event.target.value))}
                className="w-full rounded-xl border border-border bg-background p-3 text-sm text-foreground"
              >
                {(selectedCountry?.hours ?? [24, 72, 168, 336]).map((value) => (
                  <option key={value} value={value}>
                    {value >= 24
                      ? `${Math.round(value / 24)} day${value === 24 ? "" : "s"}`
                      : `${value} hours`}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search app or service…"
          className="w-full rounded-xl border border-border bg-background p-3 pl-10 text-sm text-foreground"
        />
      </div>
      {loadingCountries || loadingServices ? (
        <div className="space-y-2">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-[68px] animate-pulse rounded-xl bg-secondary/70"
            />
          ))}
        </div>
      ) : filteredServices.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border bg-secondary/40 p-8 text-center">
          <p className="font-semibold text-foreground">No numbers available</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Try another country, app or rental duration.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {filteredServices.map((service) => {
            const soldOut = service.stock === 0;
            return (
              <button
                key={service.serviceCode}
                type="button"
                disabled={busy || soldOut}
                onClick={() =>
                  onReady({
                    category: "virtual_numbers",
                    summaryLabel: `${service.name} · ${selectedCountry?.name ?? "Virtual number"} · ${type === "otp" ? "One-time" : `${hours}h rental`}`,
                    cataloguePrice: service.price,
                    body: {
                      countryID,
                      serviceCode: service.serviceCode,
                      type,
                      hours: type === "rental" ? hours : undefined,
                      autoRenew: false,
                    },
                  })
                }
                className="flex w-full items-center gap-3 rounded-2xl border border-border bg-card p-3 text-left transition hover:border-primary/50 disabled:opacity-50"
              >
                <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                  <Phone className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold text-foreground">
                    {service.name}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {service.allApps
                      ? "Works with multiple apps"
                      : service.popular
                      ? "Popular service"
                      : `${service.stock ?? "Stock varies"} available`}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-sm font-extrabold text-primary">
                    ₦{Number(service.price).toLocaleString()}
                  </p>
                  <p className="text-[10px] text-muted-foreground">
                    {soldOut ? "Out of stock" : "Select →"}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      )}
      <div className="rounded-xl border border-border bg-secondary/30 p-3 text-[11px] leading-relaxed text-muted-foreground">
        One-time numbers that receive no code within 20 minutes are
        automatically cancelled and refunded by GSUBZ. Rental auto-renew is
        disabled; any future renewal will go through VevuPay's normal
        confirmation process.
      </div>
    </div>
  );
}

// ── PIN + Biometric Auth Modal ───────────────────────────────────────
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
      className="fixed inset-0 z-[100] flex items-end justify-center bg-black/70 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={() => !locked && onCancel()}
    >
      <div
        className="flex w-full max-w-sm flex-col overflow-hidden rounded-t-3xl bg-card shadow-2xl sm:rounded-3xl"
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

        <div className="border-b border-border/50 p-6 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-primary/10">
            <ShieldAlert className="h-6 w-6 text-primary" />
          </div>
          <h3 className="text-xl font-bold text-foreground">Confirm Payment</h3>
          <p className="mt-1 text-sm text-muted-foreground">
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
              {biometricBusy
                ? "Verifying biometrics…"
                : "Authorize with Biometrics"}
            </button>
          )}

          <div
            className="relative flex cursor-text justify-center gap-2 sm:gap-3"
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
              className="absolute inset-0 cursor-pointer opacity-0"
              autoFocus={!biometricEligible}
              aria-label="Transaction PIN"
              autoComplete="off"
              disabled={locked}
            />
            {[...Array(6)].map((_, i) => (
              <div
                key={i}
                className={`flex h-12 w-10 items-center justify-center rounded-xl border-2 text-xl font-bold transition-all duration-200 sm:h-14 sm:w-12 ${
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
              className="mt-4 flex items-center justify-center gap-2 rounded-lg bg-destructive/10 p-3 text-center text-sm text-destructive"
            >
              <AlertCircle className="h-4 w-4 shrink-0" /> {pinError}
            </div>
          )}

          <div className="mt-8 flex gap-3">
            <button
              type="button"
              disabled={locked}
              onClick={onCancel}
              className="flex-1 rounded-xl bg-secondary py-3 font-semibold text-foreground hover:bg-secondary/80 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onPinConfirm}
              disabled={locked || pin.length !== 6}
              className="flex flex-[2] items-center justify-center gap-2 rounded-xl bg-primary py-3 font-bold text-primary-foreground shadow-md disabled:opacity-50"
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
