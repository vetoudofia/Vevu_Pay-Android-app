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
  admin: ReturnType<typeof createClient>;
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
      reason: "Bank account is missing a Paystack recipient code. Remove and re-add it.",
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
  } catch (fetchErr: any) {
    return {
      ok: false,
      reason: fetchErr?.message || "Network error reaching Paystack transfer API.",
    };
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
      reason: "Transfer initiated but could not be recorded. Contact support with reference " + payoutRef,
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

async function creditWalletForA2C(
  admin: ReturnType<typeof createClient>,
  userId: string,
  amount: number,
  reference: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { error } = await admin.rpc("process_wallet_transaction", {
    p_user_id: userId,
    p_amount: amount,
    p_reference: reference,
    p_type: "add",
  });
  if (error) {
    console.error("[A2C] wallet credit RPC failed:", error);
    return { ok: false, error: error.message };
  }
  return { ok: true };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ success: false, message: "Method not allowed" }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const vendpowerApiKey = Deno.env.get("VENDPOWER_API_KEY");
    const vendpowerBaseUrl =
      Deno.env.get("VENDPOWER_BASE_URL") || DEFAULT_BASE_URL;
    const paystackSecretKey = Deno.env.get("PAYSTACK_SECRET_KEY");

    if (!vendpowerApiKey) {
      return jsonResponse(
        { success: false, message: "VendPower API key is not configured" },
        500,
      );
    }

    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return jsonResponse(
        { success: false, message: "Missing authorization" },
        401,
      );
    }

    const authClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const {
      data: { user },
      error: authError,
    } = await authClient.auth.getUser();

    if (authError || !user) {
      return jsonResponse({ success: false, message: "Unauthorized" }, 401);
    }

    const admin = createClient(supabaseUrl, serviceRoleKey);
    const body = (await req.json()) as RequestBody;
    const action = body.action;

    // ─── 1. BILLERS ────────────────────────────────────────────────
    if (action === "billers") {
      const vpRes = await vendpowerRequest(
        vendpowerBaseUrl,
        vendpowerApiKey,
        "/airtime-to-cash/billers",
        "GET",
      );
      if (!vpRes.ok) return handleVendpowerError("billers", vpRes);
      return jsonResponse(vpRes.data, 200);
    }

    // ─── 2. MTN: SEND OTP ──────────────────────────────────────────
    if (action === "send_otp") {
      const billerCode = String(body.biller_code || "").toUpperCase();
      const phone = normalizePhone(body.phone);
      if (billerCode !== "MTN" || !phone) {
        return jsonResponse(
          { success: false, message: "Valid MTN phone number is required" },
          422,
        );
      }
      const vpRes = await vendpowerRequest(
        vendpowerBaseUrl,
        vendpowerApiKey,
        "/airtime-to-cash/otp/send",
        "POST",
        { biller_code: "MTN", phone },
      );
      if (!vpRes.ok) return handleVendpowerError("send_otp", vpRes);
      return jsonResponse(vpRes.data, 200);
    }

    // ─── 3. MTN: VERIFY OTP ────────────────────────────────────────
    if (action === "verify_otp") {
      const billerCode = String(body.biller_code || "").toUpperCase();
      const phone = normalizePhone(body.phone);
      const otp = String(body.otp || "").trim();
      if (billerCode !== "MTN" || !phone || !otp) {
        return jsonResponse(
          { success: false, message: "Phone and OTP are required" },
          422,
        );
      }
      const vpRes = await vendpowerRequest(
        vendpowerBaseUrl,
        vendpowerApiKey,
        "/airtime-to-cash/otp/verify",
        "POST",
        { biller_code: "MTN", phone, otp },
      );
      if (!vpRes.ok) return handleVendpowerError("verify_otp", vpRes);

      const vpData = (vpRes.data?.data ?? {}) as Record<string, unknown>;
      const providerSessionId = String(vpData.session_id || "");
      const convertPercent = Number(vpData.convert_percent ?? 0);
      const expiresIn = Math.max(60, Number(vpData.expires_in ?? 900));
      const airtimeBalance =
        vpData.airtime_balance !== undefined && vpData.airtime_balance !== null
          ? Number(vpData.airtime_balance)
          : null;
      const airtimeValue =
        typeof vpData.airtime_value === "string" ? vpData.airtime_value : null;

      if (!providerSessionId) {
        return jsonResponse(
          { success: false, message: "No session returned by provider" },
          502,
        );
      }

      const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
      const { data: sessionRow, error: insertError } = await admin
        .from("airtime_to_cash_sessions")
        .insert({
          user_id: user.id,
          biller_code: "MTN",
          phone,
          provider_session_id: providerSessionId,
          convert_percent: convertPercent,
          airtime_balance: airtimeBalance,
          airtime_value: airtimeValue,
          status: "active",
          expires_at: expiresAt,
        })
        .select(
          "id, biller_code, phone, convert_percent, airtime_balance, airtime_value, expires_at",
        )
        .single();

      if (insertError) {
        console.error("[A2C verify_otp] DB session insert failed:", insertError);
        return jsonResponse(
          { success: false, message: "Could not save conversion session" },
          500,
        );
      }

      return jsonResponse(
        {
          success: true,
          message: String(vpRes.data?.message ?? "OTP verified."),
          data: {
            session_id: sessionRow.id,
            phone: sessionRow.phone,
            convert_percent: sessionRow.convert_percent,
            airtime_balance: sessionRow.airtime_balance,
            airtime_value: sessionRow.airtime_value,
            expires_at: sessionRow.expires_at,
          },
        },
        200,
      );
    }

    // ─── 4. MTN: REFRESH AIRTIME BALANCE ───────────────────────────
    if (action === "refresh_balance") {
      if (!body.session_id) {
        return jsonResponse(
          { success: false, message: "Missing session_id" },
          422,
        );
      }

      const { data: sessionRow } = await admin
        .from("airtime_to_cash_sessions")
        .select("*")
        .eq("id", body.session_id)
        .eq("user_id", user.id)
        .eq("status", "active")
        .maybeSingle();

      if (!sessionRow || new Date(sessionRow.expires_at) <= new Date()) {
        return jsonResponse(
          { success: false, message: "Session expired. Please verify OTP again." },
          422,
        );
      }

      const vpRes = await vendpowerRequest(
        vendpowerBaseUrl,
        vendpowerApiKey,
        "/airtime-to-cash/balance",
        "POST",
        { session_id: sessionRow.provider_session_id },
      );
      if (!vpRes.ok) return handleVendpowerError("refresh_balance", vpRes);

      const vpData = (vpRes.data?.data ?? {}) as Record<string, unknown>;
      const airtimeBalance =
        vpData.airtime_balance !== undefined && vpData.airtime_balance !== null
          ? Number(vpData.airtime_balance)
          : sessionRow.airtime_balance;
      const airtimeValue =
        typeof vpData.airtime_value === "string"
          ? vpData.airtime_value
          : sessionRow.airtime_value;

      await admin
        .from("airtime_to_cash_sessions")
        .update({
          airtime_balance: airtimeBalance,
          airtime_value: airtimeValue,
          updated_at: new Date().toISOString(),
        })
        .eq("id", sessionRow.id);

      return jsonResponse(
        {
          success: true,
          data: {
            session_id: sessionRow.id,
            airtime_balance: airtimeBalance,
            airtime_value: airtimeValue,
          },
        },
        200,
      );
    }

    // ─── 5. AIRTEL: PREPARE ────────────────────────────────────────
    if (action === "prepare") {
      const billerCode = String(body.biller_code || "").toUpperCase();
      const phone = normalizePhone(body.phone);
      if (billerCode !== "AIRTEL" || !phone) {
        return jsonResponse(
          { success: false, message: "Valid Airtel phone number is required" },
          422,
        );
      }
      const vpRes = await vendpowerRequest(
        vendpowerBaseUrl,
        vendpowerApiKey,
        "/airtime-to-cash/prepare",
        "POST",
        { biller_code: "AIRTEL", phone },
      );
      if (!vpRes.ok) return handleVendpowerError("prepare", vpRes);

      const vpData = (vpRes.data?.data ?? {}) as Record<string, unknown>;
      const providerSessionId = String(vpData.session_id || "");
      const convertPercent = Number(vpData.convert_percent ?? 0);
      const expiresIn = Math.max(60, Number(vpData.expires_in ?? 900));

      if (!providerSessionId) {
        return jsonResponse(
          { success: false, message: "No session returned by provider" },
          502,
        );
      }

      const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
      const { data: sessionRow, error: insertError } = await admin
        .from("airtime_to_cash_sessions")
        .insert({
          user_id: user.id,
          biller_code: "AIRTEL",
          phone,
          provider_session_id: providerSessionId,
          convert_percent: convertPercent,
          status: "active",
          expires_at: expiresAt,
        })
        .select("id, biller_code, phone, convert_percent, expires_at")
        .single();

      if (insertError) {
        console.error("[A2C prepare] DB session insert failed:", insertError);
        return jsonResponse(
          { success: false, message: "Could not save Airtel session" },
          500,
        );
      }

      return jsonResponse(
        {
          success: true,
          message: String(
            vpRes.data?.message ??
              "Enter amount, the OTP sent to your line, and your Airtel share PIN.",
          ),
          data: {
            session_id: sessionRow.id,
            phone: sessionRow.phone,
            convert_percent: sessionRow.convert_percent,
            expires_at: sessionRow.expires_at,
          },
        },
        200,
      );
    }

    // ─── 6. CONVERT AIRTIME TO CASH ────────────────────────────────
    if (action === "convert") {
      const faceAmount = Number(body.amount);
      const pin = String(body.pin || "").trim();
      const idempotencyKey = String(body.idempotency_key || "").trim();
      const payoutMethod: PayoutMethod =
        body.payout_method === "bank" ? "bank" : "wallet";
      const beneficiaryId =
        payoutMethod === "bank" && typeof body.beneficiary_id === "string"
          ? body.beneficiary_id.trim()
          : undefined;

      if (
        !body.session_id ||
        !Number.isFinite(faceAmount) ||
        faceAmount <= 0 ||
        !pin ||
        !idempotencyKey
      ) {
        return jsonResponse(
          {
            success: false,
            message:
              "Session, valid amount, share PIN, and idempotency key are required",
          },
          422,
        );
      }

      if (payoutMethod === "bank" && !beneficiaryId) {
        return jsonResponse(
          {
            success: false,
            message: "Select a payout bank account to send funds to a bank.",
          },
          422,
        );
      }

      if (payoutMethod === "bank" && !paystackSecretKey) {
        return jsonResponse(
          {
            success: false,
            message:
              "Bank payout is temporarily unavailable. Please choose wallet or try again later.",
          },
          500,
        );
      }

      if (faceAmount < MIN_CONVERT_AMOUNT || faceAmount > MAX_CONVERT_AMOUNT) {
        return jsonResponse(
          {
            success: false,
            message: `Amount must be between NGN ${MIN_CONVERT_AMOUNT.toFixed(2)} and NGN ${MAX_CONVERT_AMOUNT.toFixed(2)}.`,
          },
          422,
        );
      }

      // Idempotency check
      const { data: existingConv } = await admin
        .from("airtime_to_cash_conversions")
        .select("*")
        .eq("idempotency_key", idempotencyKey)
        .maybeSingle();

      if (existingConv) {
        if (existingConv.user_id !== user.id) {
          return jsonResponse({ success: false, message: "Forbidden" }, 403);
        }
        const existingPayoutMethod =
          (existingConv.payout_method as PayoutMethod) || "wallet";
        let payout: Record<string, unknown> | null = null;
        if (existingPayoutMethod === "bank" && existingConv.payout_reference) {
          const { data: payoutRow } = await admin
            .from("a2c_payouts")
            .select(
              "id, reference, status, amount, bank_name, account_number, account_name, failure_reason",
            )
            .eq("reference", existingConv.payout_reference)
            .maybeSingle();
          if (payoutRow) payout = payoutRow as Record<string, unknown>;
        }
        return jsonResponse(
          {
            success: existingConv.provider_status === "success",
            message:
              existingConv.provider_status === "success"
                ? "Conversion already completed."
                : `Conversion status: ${existingConv.provider_status}`,
            data: {
              ...existingConv,
              payout,
            },
          },
          200,
        );
      }

      // Load conversion session
      const { data: sessionRow } = await admin
        .from("airtime_to_cash_sessions")
        .select("*")
        .eq("id", body.session_id)
        .eq("user_id", user.id)
        .eq("status", "active")
        .maybeSingle();

      if (
        !sessionRow ||
        !sessionRow.provider_session_id ||
        new Date(sessionRow.expires_at) <= new Date()
      ) {
        return jsonResponse(
          {
            success: false,
            message: "Conversion session expired. Please restart verification.",
          },
          422,
        );
      }

      const billerCode = sessionRow.biller_code as "MTN" | "AIRTEL";
      const convertPayload: Record<string, unknown> = {
        biller_code: billerCode,
        session_id: sessionRow.provider_session_id,
        amount: faceAmount,
        pin,
        idempotency_key: idempotencyKey,
      };

      if (billerCode === "AIRTEL") {
        const transferOtp = String(body.otp || "").trim();
        if (!transferOtp) {
          return jsonResponse(
            { success: false, message: "Airtel transfer OTP is required" },
            422,
          );
        }
        convertPayload.phone = sessionRow.phone;
        convertPayload.otp = transferOtp;
      }

      // Call VendPower to convert airtime
      const vpRes = await vendpowerRequest(
        vendpowerBaseUrl,
        vendpowerApiKey,
        "/airtime-to-cash/convert",
        "POST",
        convertPayload,
      );

      if (!vpRes.ok && vpRes.status !== 202) {
        return handleVendpowerError("convert", vpRes);
      }

      let vpTx = (vpRes.data?.data ?? {}) as Record<string, unknown>;
      let txStatus = String(
        vpTx.status ?? (vpRes.status === 202 ? "processing" : "success"),
      ).toLowerCase();

      if (txStatus === "processing" || txStatus === "pending") {
        const lookupRef = String(vpTx.id ?? vpTx.reference ?? idempotencyKey);
        const polled = await pollOrRequeryTransaction(
          vendpowerBaseUrl,
          vendpowerApiKey,
          lookupRef,
        );
        txStatus = polled.status || txStatus;
        vpTx = { ...vpTx, ...polled.txData };
      }

      const effectivePercent = Number(
        (vpTx.metadata as Record<string, unknown> | undefined)?.convert_percent ??
          sessionRow.convert_percent ??
          0,
      );
      const computedCredit = Number(
        vpTx.receive_amount ??
          (txStatus === "success" ? vpTx.amount : undefined) ??
          Number(((faceAmount * effectivePercent) / 100).toFixed(2)),
      );

      const conversionReference = String(
        vpTx.reference ?? vpTx.id ?? idempotencyKey,
      );

      // Insert conversion row
      const { data: convRow, error: convInsertErr } = await admin
        .from("airtime_to_cash_conversions")
        .insert({
          user_id: user.id,
          session_id: sessionRow.id,
          idempotency_key: idempotencyKey,
          biller_code: billerCode,
          phone: sessionRow.phone,
          face_amount: faceAmount,
          convert_percent: effectivePercent,
          credit_amount: computedCredit,
          provider_reference: conversionReference,
          provider_status: txStatus,
          wallet_credited: false,
          payout_method: payoutMethod,
          raw_response: vpRes.data,
        })
        .select("*")
        .single();

      if (convInsertErr) {
        console.error("[A2C convert] DB conversion insert failed:", convInsertErr);
        return jsonResponse(
          { success: false, message: "Could not record conversion" },
          500,
        );
      }

      // ─── Payout routing ──────────────────────────────────────────
      let payoutInfo: Record<string, unknown> | null = null;
      let payoutFallbackReason: string | null = null;
      let walletCredited = false;
      let finalTxStatus: "success" | "processing" | "failed" = "processing";

      if (txStatus === "success" && computedCredit > 0) {
        if (payoutMethod === "bank") {
          // Try bank payout first
          const attempt = await attemptBankPayout({
            admin,
            userId: user.id,
            creditAmount: computedCredit,
            beneficiaryId,
            conversionId: convRow.id,
            conversionReference,
            paystackSecretKey: paystackSecretKey!,
          });

          if (attempt.ok) {
            payoutInfo = attempt.payout as unknown as Record<string, unknown>;
            finalTxStatus =
              attempt.payout.status === "success" ? "success" : "processing";
            await admin
              .from("airtime_to_cash_conversions")
              .update({
                payout_reference: attempt.payout.reference,
                payout_status: attempt.payout.status,
                updated_at: new Date().toISOString(),
              })
              .eq("id", convRow.id);
          } else {
            // Fallback to wallet so user never loses money
            payoutFallbackReason = attempt.reason;
            const credit = await creditWalletForA2C(
              admin,
              user.id,
              computedCredit,
              conversionReference,
            );

            if (!credit.ok) {
              console.error(
                "[A2C convert] CRITICAL — bank payout failed and wallet fallback also failed:",
                { userId: user.id, conversionId: convRow.id, reason: attempt.reason, error: credit.error },
              );
              return jsonResponse(
                {
                  success: false,
                  message:
                    "Airtime converted but payout failed and wallet credit encountered an error. Contact support with reference " +
                    conversionReference,
                },
                500,
              );
            }

            walletCredited = true;
            finalTxStatus = "success";
            await admin
              .from("airtime_to_cash_conversions")
              .update({
                wallet_credited: true,
                payout_status: "failed",
                payout_fallback_reason: attempt.reason,
                updated_at: new Date().toISOString(),
              })
              .eq("id", convRow.id);
          }
        } else {
          // Wallet payout — existing flow
          const credit = await creditWalletForA2C(
            admin,
            user.id,
            computedCredit,
            conversionReference,
          );

          if (!credit.ok) {
            console.error("[A2C convert] Wallet RPC error:", credit.error);
            return jsonResponse(
              {
                success: false,
                message:
                  "Airtime converted, but wallet credit encountered a delay. Contact support with reference " +
                  conversionReference,
              },
              500,
            );
          }

          walletCredited = true;
          finalTxStatus = "success";
          await admin
            .from("airtime_to_cash_conversions")
            .update({
              wallet_credited: true,
              updated_at: new Date().toISOString(),
            })
            .eq("id", convRow.id);
        }

        // Update MTN session if applicable
        if (billerCode === "MTN") {
          await admin
            .from("airtime_to_cash_sessions")
            .update({
              status: "completed",
              airtime_balance:
                vpTx.airtime_balance !== undefined && vpTx.airtime_balance !== null
                  ? Number(vpTx.airtime_balance)
                  : sessionRow.airtime_balance,
              airtime_value:
                typeof vpTx.airtime_value === "string"
                  ? vpTx.airtime_value
                  : sessionRow.airtime_value,
              updated_at: new Date().toISOString(),
            })
            .eq("id", sessionRow.id);
        }

        // Transaction record
        await admin.from("transactions").insert({
          user_id: user.id,
          type: "airtime_to_cash",
          service: "airtime_to_cash",
          provider: billerCode,
          amount: computedCredit,
          status: finalTxStatus === "success" ? "success" : "processing",
          reference: conversionReference,
          recipient: sessionRow.phone,
          metadata: {
            face_amount: faceAmount,
            credit_amount: computedCredit,
            convert_percent: effectivePercent,
            biller_code: billerCode,
            phone: sessionRow.phone,
            payout_method: payoutMethod,
            ...(payoutInfo
              ? {
                  payout_reference: payoutInfo.reference,
                  payout_status: payoutInfo.status,
                  payout_bank_name: payoutInfo.bank_name,
                  payout_account_number: payoutInfo.account_number,
                  payout_account_name: payoutInfo.account_name,
                }
              : {}),
            ...(payoutFallbackReason
              ? {
                  payout_fallback_reason: payoutFallbackReason,
                  wallet_credited: true,
                }
              : {}),
            ...(payoutMethod === "wallet" ? { wallet_credited: true } : {}),
          },
        });
      }

      // ─── Response ────────────────────────────────────────────────
      let responseMessage: string;
      if (txStatus !== "success") {
        responseMessage = String(
          vpRes.data?.message ?? `Conversion status: ${txStatus}`,
        );
      } else if (payoutMethod === "bank" && payoutInfo) {
        responseMessage = `₦${computedCredit.toLocaleString("en-NG", { minimumFractionDigits: 2 })} payout initiated to ${payoutInfo.bank_name} ••••${String(payoutInfo.account_number).slice(-4)}.`;
      } else if (payoutMethod === "bank" && payoutFallbackReason) {
        responseMessage = `Bank payout failed (${payoutFallbackReason}). ₦${computedCredit.toLocaleString("en-NG", { minimumFractionDigits: 2 })} credited to your wallet instead.`;
      } else {
        responseMessage = `₦${computedCredit.toLocaleString("en-NG", { minimumFractionDigits: 2 })} credited to your wallet.`;
      }

      return jsonResponse(
        {
          success: txStatus === "success",
          message: responseMessage,
          data: {
            id: convRow.id,
            reference: conversionReference,
            status: txStatus,
            biller_code: billerCode,
            phone: sessionRow.phone,
            face_amount: faceAmount,
            credit_amount: computedCredit,
            convert_percent: effectivePercent,
            wallet_credited: walletCredited,
            payout_method: payoutMethod,
            payout_fallback_reason: payoutFallbackReason,
            payout: payoutInfo,
            airtime_balance: vpTx.airtime_balance ?? null,
            airtime_value: vpTx.airtime_value ?? null,
          },
        },
        200,
      );
    }

    // ─── 7. POLL PAYOUT ────────────────────────────────────────────
    if (action === "poll_payout") {
      const reference = String(body.reference || "").trim();
      if (!reference) {
        return jsonResponse(
          { success: false, message: "Payout reference is required" },
          422,
        );
      }
      if (!paystackSecretKey) {
        return jsonResponse(
          { success: false, message: "Payout verification not configured" },
          500,
        );
      }

      const { data: payoutRow } = await admin
        .from("a2c_payouts")
        .select("*")
        .eq("reference", reference)
        .eq("user_id", user.id)
        .maybeSingle();

      if (!payoutRow) {
        return jsonResponse(
          { success: false, message: "Payout not found" },
          404,
        );
      }

      // Terminal states — return as-is
      if (
        payoutRow.status === "success" ||
        payoutRow.status === "failed" ||
        payoutRow.status === "reversed"
      ) {
        return jsonResponse(
          {
            success: true,
            data: {
              payout: {
                id: payoutRow.id,
                reference: payoutRow.reference,
                status: payoutRow.status,
                amount: payoutRow.amount,
                bank_name: payoutRow.bank_name,
                account_number: payoutRow.account_number,
                account_name: payoutRow.account_name,
                failure_reason: payoutRow.failure_reason,
              },
            },
          },
          200,
        );
      }

      // Verify with Paystack
      const verifyRes = await fetch(
        `https://api.paystack.co/transfer/verify/${encodeURIComponent(reference)}`,
        { headers: { Authorization: `Bearer ${paystackSecretKey}` } },
      );
      const verifyJson = await verifyRes.json().catch(() => ({}));

      if (!verifyRes.ok || !verifyJson?.status) {
        return jsonResponse(
          {
            success: false,
            message: verifyJson?.message || "Could not verify payout status",
          },
          502,
        );
      }

      const remoteStatus = String(verifyJson?.data?.status || "").toLowerCase();
      const nextStatus =
        remoteStatus === "success"
          ? "success"
          : remoteStatus === "failed"
            ? "failed"
            : remoteStatus === "reversed"
              ? "reversed"
              : "pending";

      const failureReason =
        remoteStatus === "failed"
          ? verifyJson?.data?.failures?.message || "Transfer failed"
          : null;

      await admin
        .from("a2c_payouts")
        .update({
          status: nextStatus,
          failure_reason: failureReason,
          updated_at: new Date().toISOString(),
        })
        .eq("id", payoutRow.id);

      // Update conversion + transaction status
      await admin
        .from("airtime_to_cash_conversions")
        .update({
          payout_status: nextStatus,
          updated_at: new Date().toISOString(),
        })
        .eq("id", payoutRow.conversion_id);

      // If failed → fallback to wallet
      if (nextStatus === "failed") {
        const { data: conv } = await admin
          .from("airtime_to_cash_conversions")
          .select("id, credit_amount, provider_reference, wallet_credited")
          .eq("id", payoutRow.conversion_id)
          .maybeSingle();

        if (conv && !conv.wallet_credited) {
          const credit = await creditWalletForA2C(
            admin,
            user.id,
            Number(conv.credit_amount),
            `a2c_fallback_${conv.provider_reference || conv.id}`,
          );
          if (credit.ok) {
            await admin
              .from("airtime_to_cash_conversions")
              .update({
                wallet_credited: true,
                payout_fallback_reason: failureReason || "Payout failed",
                updated_at: new Date().toISOString(),
              })
              .eq("id", conv.id);
          }
        }

        // Update transaction to success (money back in wallet)
        await admin
          .from("transactions")
          .update({
            status: "success",
            updated_at: new Date().toISOString(),
          })
          .eq("reference", payoutRow.conversion_id === conv?.id ? conv?.provider_reference : undefined)
          .neq("type", "refund");
      } else if (nextStatus === "success") {
        await admin
          .from("transactions")
          .update({
            status: "success",
            updated_at: new Date().toISOString(),
          })
          .eq("reference", payoutRow.conversion_id);
      }

      return jsonResponse(
        {
          success: true,
          data: {
            payout: {
              id: payoutRow.id,
              reference: payoutRow.reference,
              status: nextStatus,
              amount: payoutRow.amount,
              bank_name: payoutRow.bank_name,
              account_number: payoutRow.account_number,
              account_name: payoutRow.account_name,
              failure_reason: failureReason,
            },
          },
        },
        200,
      );
    }

    return jsonResponse({ success: false, message: "Unsupported action" }, 400);
  } catch (err) {
    console.error("airtime-to-cash function error:", err);
    return jsonResponse(
      { success: false, message: "Unexpected server error" },
      500,
    );
  }
});
