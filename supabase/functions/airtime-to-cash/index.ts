// supabase/functions/airtime-to-cash/index.ts
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const DEFAULT_BASE_URL = "https://api.vendpower.ng/api/v1";
const MIN_CONVERT_AMOUNT = 500;
const MAX_CONVERT_AMOUNT = 50000;

type ActionType =
  | "billers"
  | "send_otp"
  | "verify_otp"
  | "refresh_balance"
  | "prepare"
  | "convert"
  | "poll_payout";

type PayoutMethod = "wallet" | "bank";

interface RequestBody {
  action: ActionType;
  biller_code?: string;
  phone?: string;
  otp?: string;
  session_id?: string;
  amount?: number | string;
  pin?: string;
  idempotency_key?: string;
  payout_method?: PayoutMethod;
  beneficiary_id?: string;
  reference?: string;
}

// deno-lint-ignore no-explicit-any
type AdminClient = ReturnType<typeof createClient<any>>;

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function handleVendpowerError(
  step: string,
  vpRes: { status: number; data: Record<string, unknown> },
) {
  console.error(
    `[A2C ${step}] VendPower HTTP ${vpRes.status}:`,
    JSON.stringify(vpRes.data),
  );
  const message =
    typeof vpRes.data?.message === "string" && vpRes.data.message.trim()
      ? vpRes.data.message
      : `VendPower rejected request (${vpRes.status})`;
  const code =
    typeof vpRes.data?.code === "string" ? vpRes.data.code : undefined;

  return jsonResponse(
    {
      success: false,
      message,
      ...(code ? { code } : {}),
      provider_status: vpRes.status,
    },
    vpRes.status >= 400 && vpRes.status < 600 ? vpRes.status : 400,
  );
}

function normalizePhone(raw?: string): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("0")) return digits;
  if (digits.length === 13 && digits.startsWith("234")) {
    return `0${digits.slice(3)}`;
  }
  if (digits.length === 10) return `0${digits}`;
  return null;
}

async function vendpowerRequest(
  baseUrl: string,
  apiKey: string,
  path: string,
  method: "GET" | "POST",
  body?: Record<string, unknown>,
) {
  const url = `${baseUrl.replace(/\/+$/, "")}${path}`;
  const res = await fetch(url, {
    method,
    headers: {
      "X-API-Key": apiKey,
      Accept: "application/json",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    parsed = { success: false, message: text || "Invalid JSON from VendPower" };
  }

  return { ok: res.ok, status: res.status, data: parsed };
}

async function pollOrRequeryTransaction(
  baseUrl: string,
  apiKey: string,
  txIdentifier: string | number,
) {
  const encoded = encodeURIComponent(String(txIdentifier));
  let latest = await vendpowerRequest(
    baseUrl,
    apiKey,
    `/transactions/${encoded}`,
    "GET",
  );

  let txData = (latest.data?.data ?? latest.data) as Record<string, unknown>;
  let status = String(txData?.status ?? "").toLowerCase();

  if (status === "processing" || status === "pending") {
    const requeryRes = await vendpowerRequest(
      baseUrl,
      apiKey,
      `/transactions/${encoded}/requery`,
      "POST",
    );
    if (requeryRes.ok) {
      latest = requeryRes;
      txData = (latest.data?.data ?? latest.data) as Record<string, unknown>;
      status = String(txData?.status ?? "").toLowerCase();
    }
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    if (status !== "processing" && status !== "pending") break;
    await new Promise((r) => setTimeout(r, 1500));
    latest = await vendpowerRequest(
      baseUrl,
      apiKey,
      `/transactions/${encoded}`,
      "GET",
    );
    txData = (latest.data?.data ?? latest.data) as Record<string, unknown>;
    status = String(txData?.status ?? "").toLowerCase();
  }

  return { status, txData, raw: latest.data };
}

// ---------------------------------------------------------------------
// Bank payout helpers (Paystack)
// ---------------------------------------------------------------------
type BeneficiaryRow = {
  id: string;
  user_id: string;
  bank_code: string;
  bank_name: string;
  account_number: string;
  account_name: string;
  recipient_code: string | null;
};

type BankPayoutAttempt =
  | {
      ok: true;
      payout: {
        id: string;
        reference: string;
        paystack_transfer_code: string | null;
        status: "pending" | "processing" | "success";
        amount: number;
        bank_name: string;
        account_number: string;
        account_name: string;
        failure_reason: null;
      };
    }
  | { ok: false; reason: string };

async function attemptBankPayout(params: {
  admin: AdminClient;
  userId: string;
  creditAmount: number;
  beneficiaryId: string | undefined;
  conversionId: string;
  conversionReference: string;
  paystackSecretKey: string;
}): Promise<BankPayoutAttempt> {
  const {
    admin,
    userId,
    creditAmount,
    beneficiaryId,
    conversionId,
    conversionReference,
    paystackSecretKey,
  } = params;

  if (!beneficiaryId) {
    return { ok: false, reason: "No bank account selected for payout." };
  }

  const { data: beneficiary, error: benErr } = await admin
    .from("withdrawal_beneficiaries")
    .select(
      "id, user_id, bank_code, bank_name, account_number, account_name, recipient_code",
    )
    .eq("id", beneficiaryId)
    .eq("user_id", userId)
    .maybeSingle();

  if (benErr || !beneficiary) {
    return { ok: false, reason: "Selected bank account not found." };
  }
  const ben = beneficiary as BeneficiaryRow;

  if (!ben.recipient_code) {
    return {
      ok: false,
      reason:
        "Bank account is missing a Paystack recipient code. Remove and re-add it.",
    };
  }

  // Respect the verified withdrawal name lock if it exists
  const { data: profile } = await admin
    .from("profiles")
    .select("verified_withdrawal_account_name")
    .eq("id", userId)
    .maybeSingle();

  if (
    profile?.verified_withdrawal_account_name &&
    profile.verified_withdrawal_account_name.trim().toLowerCase() !==
      ben.account_name.trim().toLowerCase()
  ) {
    return {
      ok: false,
      reason: "Payout account name does not match your verified identity.",
    };
  }

  const payoutRef = `a2c_payout_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;

  let paystackRes: Response;
  // deno-lint-ignore no-explicit-any
  let paystackJson: Record<string, any>;
  try {
    paystackRes = await fetch("https://api.paystack.co/transfer", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${paystackSecretKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        source: "balance",
        amount: Math.round(creditAmount * 100),
        recipient: ben.recipient_code,
        reference: payoutRef,
        reason: `VevuPay Airtime2Cash payout ${conversionReference}`,
      }),
    });
    paystackJson = await paystackRes.json().catch(() => ({}));
  } catch (fetchErr: unknown) {
    const message =
      fetchErr instanceof Error
        ? fetchErr.message
        : "Network error reaching Paystack transfer API.";
    return { ok: false, reason: message };
  }

  if (!paystackRes.ok || !paystackJson?.status) {
    const failureMsg =
      String(paystackJson?.message || "").trim() ||
      `Paystack transfer failed (HTTP ${paystackRes.status}).`;
    return { ok: false, reason: failureMsg };
  }

  const transferStatus = String(paystackJson?.data?.status || "").toLowerCase();
  const nextStatus =
    transferStatus === "success"
      ? "success"
      : transferStatus === "pending"
        ? "pending"
        : "processing";

  const { data: payoutRow, error: insertErr } = await admin
    .from("a2c_payouts")
    .insert({
      conversion_id: conversionId,
      user_id: userId,
      beneficiary_id: ben.id,
      reference: payoutRef,
      paystack_transfer_code: paystackJson?.data?.transfer_code ?? null,
      status: nextStatus,
      amount: creditAmount,
      bank_code: ben.bank_code,
      bank_name: ben.bank_name,
      account_number: ben.account_number,
      account_name: ben.account_name,
      raw_response: paystackJson,
    })
    .select("id")
    .single();

  if (insertErr || !payoutRow) {
    console.error("[A2C] payout row insert failed:", insertErr);
    return {
      ok: false,
      reason:
        "Transfer initiated but could not be recorded. Contact support with reference " +
        payoutRef,
    };
  }

  await admin
    .from("withdrawal_beneficiaries")
    .update({ last_used_at: new Date().toISOString() })
    .eq("id", ben.id)
    .eq("user_id", userId);

  return {
    ok: true,
    payout: {
      id: payoutRow.id,
      reference: payoutRef,
      paystack_transfer_code: paystackJson?.data?.transfer_code ?? null,
      status: nextStatus,
      amount: creditAmount,
      bank_name: ben.bank_name,
      account_number: ben.account_number,
      account_name: ben.account_name,
      failure_reason: null,
    },
  };
}
