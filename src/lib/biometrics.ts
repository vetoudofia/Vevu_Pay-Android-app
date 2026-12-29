import { Capacitor } from "@capacitor/core";
import { NativeBiometric } from "capacitor-native-biometric";

// Separate server/keychain namespace from ECDSA transaction-signing keys
const SECURE_SERVER = "vevupay.biometric.login";
const ENABLED_HINT_KEY = "bio_login_hint_v1";
const DEVICE_ID_KEY = "vevupay_device_id";

export interface BiometricCredential {
  deviceId: string;
  credentialToken: string;
}

export interface PurchaseBiometricAuthPayload {
  device_id: string;
  credential_token: string;
  purchase_nonce: string;
  purchase_binding_hash?: string;
}

export function getDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing && existing.trim().length >= 16) {
      return existing.trim();
    }
    const created =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `dev_${Date.now()}_${Math.random().toString(36).slice(2, 14)}`;
    localStorage.setItem(DEVICE_ID_KEY, created);
    return created;
  } catch {
    return crypto.randomUUID();
  }
}

export function getDeviceName(): string {
  try {
    const platform = Capacitor.getPlatform();
    if (platform === "ios") return "iPhone/iPad";
    if (platform === "android") return "Android device";
    return "Web device";
  } catch {
    return "Unknown device";
  }
}

export async function isBiometricAvailable(): Promise<boolean> {
  try {
    if (!Capacitor.isNativePlatform()) return false;
    const res = await NativeBiometric.isAvailable();
    return res?.isAvailable === true;
  } catch {
    return false;
  }
}

export async function authenticateWithBiometrics(
  reason = "Confirm it's you to continue",
): Promise<void> {
  if (!Capacitor.isNativePlatform()) {
    throw new Error("Biometric authentication is not available on this device.");
  }
  const avail = await NativeBiometric.isAvailable();
  if (!avail?.isAvailable) {
    throw new Error("Biometrics are not set up on this device.");
  }
  await NativeBiometric.verifyIdentity({
    reason,
    title: "VevuPay",
    subtitle: "Confirm your identity",
    description: reason,
  });
}

export async function storeBiometricCredential(
  deviceId: string,
  credentialToken: string,
): Promise<void> {
  const cleanDeviceId = deviceId.trim();
  const cleanToken = credentialToken.trim();
  if (!cleanDeviceId || !cleanToken) {
    throw new Error("Invalid biometric credentials.");
  }

  if (!Capacitor.isNativePlatform()) {
    // Web fallback is intentionally avoided for raw bearer tokens; keep hint only.
    localStorage.setItem(ENABLED_HINT_KEY, "true");
    return;
  }

  await NativeBiometric.setCredentials({
    username: cleanDeviceId,
    password: cleanToken,
    server: SECURE_SERVER,
  });
  localStorage.setItem(ENABLED_HINT_KEY, "true");
}

export async function retrieveBiometricCredential(): Promise<BiometricCredential | null> {
  try {
    if (!Capacitor.isNativePlatform()) {
      return null;
    }
    const creds = await NativeBiometric.getCredentials({ server: SECURE_SERVER });
    if (!creds?.username || !creds?.password) return null;
    return {
      deviceId: String(creds.username).trim(),
      credentialToken: String(creds.password).trim(),
    };
  } catch {
    return null;
  }
}

export async function clearBiometricCredential(): Promise<void> {
  try {
    if (Capacitor.isNativePlatform()) {
      await NativeBiometric.deleteCredentials({ server: SECURE_SERVER });
    }
  } catch {
    // Ignore cleanup failures on missing entries.
  }
  try {
    localStorage.removeItem(ENABLED_HINT_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export function isBiometricLoginHintEnabled(): boolean {
  try {
    return localStorage.getItem(ENABLED_HINT_KEY) === "true";
  } catch {
    return false;
  }
}

export async function hasStoredBiometricCredential(): Promise<boolean> {
  const creds = await retrieveBiometricCredential();
  return Boolean(creds?.deviceId && creds?.credentialToken);
}

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function computePurchaseBindingHash(params: {
  userId: string;
  service: string;
  reference: string;
  grossAmount: number;
  details: Record<string, unknown>;
}): Promise<string> {
  const canonical = JSON.stringify([
    "VEVUPAY-PURCHASE-BIO-V1",
    params.userId,
    params.service.toLowerCase(),
    params.reference,
    Math.round(params.grossAmount * 100),
    params.details,
  ]);
  return sha256Hex(canonical);
}

/**
 * Carbon-copy biometric gate for purchases:
 * 1) Checks native biometric availability
 * 2) Prompts native biometrics
 * 3) Reads { device_id, credential_token } from Keystore/Keychain
 * 4) Attaches single-use purchase_nonce + optional purchase_binding_hash
 * 5) Clears stored credential if server reports revoked/expired/disabled
 */
export async function buildPurchaseBiometricAuth(params: {
  reason: string;
  userId?: string;
  service?: string;
  reference?: string;
  grossAmount?: number;
  details?: Record<string, unknown>;
}): Promise<PurchaseBiometricAuthPayload> {
  const available = await isBiometricAvailable();
  if (!available) {
    throw new Error("Biometrics are not available on this device.");
  }

  await authenticateWithBiometrics(params.reason);

  const creds = await retrieveBiometricCredential();
  if (!creds) {
    await clearBiometricCredential();
    throw new Error("Biometric credentials are missing. Please enter your 6-digit PIN.");
  }

  const purchaseNonce =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;

  const payload: PurchaseBiometricAuthPayload = {
    device_id: creds.deviceId,
    credential_token: creds.credentialToken,
    purchase_nonce: purchaseNonce,
  };

  if (
    params.userId &&
    params.service &&
    params.reference &&
    typeof params.grossAmount === "number" &&
    Number.isFinite(params.grossAmount)
  ) {
    payload.purchase_binding_hash = await computePurchaseBindingHash({
      userId: params.userId,
      service: params.service,
      reference: params.reference,
      grossAmount: params.grossAmount,
      details: params.details ?? {},
    });
  }

  return payload;
}

export async function handleBiometricRejectionCleanup(errorMessage?: string): Promise<void> {
  if (!errorMessage) return;
  if (/expired|disabled|unrecognized|invalid|revoked|not enabled/i.test(errorMessage)) {
    await clearBiometricCredential();
  }
}
