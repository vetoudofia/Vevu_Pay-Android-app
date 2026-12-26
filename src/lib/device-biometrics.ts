import { Capacitor } from "@capacitor/core";
import { NativeBiometric } from "capacitor-native-biometric";
import { callEdgeFunction } from "@/lib/supabase";

const ECDSA_SERVER = "vevupay.ecdsa.purchase";
const DEVICE_ID_KEY = "vevupay_device_id";

export type TransactionBiometricStatus = {
  enabled: boolean;
  reason?: string;
};

export function getDeviceId(): string {
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
}

function bufferToBase64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBuffer(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function rawToDer(raw: Uint8Array): Uint8Array {
  if (raw.length !== 64) throw new Error("Invalid ECDSA raw signature length");

  const r = raw.slice(0, 32);
  const s = raw.slice(32, 64);

  function trimPad(int: Uint8Array): Uint8Array {
    let i = 0;
    while (i < int.length && int[i] === 0) i++;
    const trimmed = i === int.length ? new Uint8Array([0]) : int.slice(i);
    if (trimmed[0] & 0x80) {
      const padded = new Uint8Array(trimmed.length + 1);
      padded[0] = 0;
      padded.set(trimmed, 1);
      return padded;
    }
    return trimmed;
  }

  const rP = trimPad(r);
  const sP = trimPad(s);
  const totalLen = 2 + rP.length + 2 + sP.length;
  const der = new Uint8Array(2 + totalLen);
  let i = 0;
  der[i++] = 0x30;
  der[i++] = totalLen;
  der[i++] = 0x02;
  der[i++] = rP.length;
  der.set(rP, i);
  i += rP.length;
  der[i++] = 0x02;
  der[i++] = sP.length;
  der.set(sP, i);
  return der;
}

export async function hasTransactionBiometricKey(): Promise<boolean> {
  try {
    if (!Capacitor.isNativePlatform()) return false;
    const creds = await NativeBiometric.getCredentials({ server: ECDSA_SERVER });
    return !!creds?.password;
  } catch {
    return false;
  }
}

export async function getTransactionBiometricStatus(): Promise<TransactionBiometricStatus> {
  if (!Capacitor.isNativePlatform()) {
    return { enabled: false, reason: "Not running inside Capacitor native app." };
  }

  const deviceId = getDeviceId();

  try {
    const res = await callEdgeFunction<any>("device-management", {
      action: "get_biometric_settings",
      device_id: deviceId,
    });
    const s = res?.settings;

    if (!s) {
      return { enabled: false, reason: "No biometric settings returned." };
    }
    if (s.transaction_biometrics_enabled !== true) {
      return { enabled: false, reason: "Transaction biometrics disabled on server." };
    }
    if (s.biometric_device_id !== deviceId) {
      return { enabled: false, reason: "Device ID mismatch with biometric settings." };
    }
    if (s.device_registered !== true || s.device_has_key !== true) {
      return { enabled: false, reason: "Device not registered or missing public key." };
    }

    const hasKey = await hasTransactionBiometricKey();
    if (!hasKey) {
      return { enabled: false, reason: "No biometric key in native keychain." };
    }

    return { enabled: true };
  } catch (err: any) {
    console.warn("[BIOMETRIC] Settings check failed:", err);
    return {
      enabled: false,
      reason: err?.message || "Failed to check biometric settings.",
    };
  }
}

export async function isTransactionBiometricEnabled(): Promise<boolean> {
  const status = await getTransactionBiometricStatus();
  return status.enabled;
}

export async function enrollTransactionBiometricKey(currentPassword: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) {
    throw new Error("Biometric purchase requires the mobile app.");
  }
  if (!currentPassword) {
    throw new Error("Password is required.");
  }

  const deviceId = getDeviceId();
  const platform = Capacitor.getPlatform();

  await callEdgeFunction("device-management", {
    action: "register_device",
    device_id: deviceId,
    device_name: platform === "android" ? "Android device" : "iOS device",
    platform,
  });

  const keyPair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );

  const publicKeySpki = await crypto.subtle.exportKey("spki", keyPair.publicKey);
  const privateKeyPkcs8 = await crypto.subtle.exportKey("pkcs8", keyPair.privateKey);

  const publicKeyB64 = bufferToBase64(publicKeySpki);
  const privateKeyB64 = bufferToBase64(privateKeyPkcs8);

  // This call will throw if the password is incorrect
  const challengeRes = await callEdgeFunction<any>("device-management", {
    action: "issue_key_challenge",
    device_id: deviceId,
    current_password: currentPassword,
  });

  if (!challengeRes?.challenge_id || !challengeRes?.signed_message) {
    throw new Error("Could not obtain enrollment challenge.");
  }

  const sigRaw = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    keyPair.privateKey,
    new TextEncoder().encode(challengeRes.signed_message),
  );
  const sigB64 = bufferToBase64(rawToDer(new Uint8Array(sigRaw)));

  await callEdgeFunction("device-management", {
    action: "enroll_public_key",
    device_id: deviceId,
    challenge_id: challengeRes.challenge_id,
    challenge: challengeRes.challenge,
    public_key_spki: publicKeyB64,
    signature: sigB64,
  });

  await NativeBiometric.setCredentials({
    username: deviceId,
    password: privateKeyB64,
    server: ECDSA_SERVER,
  });
}

export async function signTransactionMessage(signedMessage: string): Promise<string> {
  if (!Capacitor.isNativePlatform()) {
    throw new Error("Biometric signing requires the mobile app.");
  }

  await NativeBiometric.verifyIdentity({
    reason: "Authorize this purchase",
    title: "VevuPay",
    subtitle: "Confirm your identity",
    description: "Authorize this purchase",
  });

  const creds = await NativeBiometric.getCredentials({ server: ECDSA_SERVER });
  if (!creds?.password) {
    throw new Error("No biometric key found on this device. Please re-enable biometrics in Security settings.");
  }

  const pkcs8 = base64ToBuffer(creds.password);
  const privateKey = await crypto.subtle.importKey(
    "pkcs8",
    pkcs8,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );

  const rawSig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    new TextEncoder().encode(signedMessage),
  );

  return bufferToBase64(rawToDer(new Uint8Array(rawSig)));
}

export async function createTransactionChallenge(params: {
  reference: string;
  payloadHash: string;
}): Promise<{ challenge_id: string; nonce: string; signed_message: string }> {
  const res = await callEdgeFunction<any>("device-management", {
    action: "create_transaction_challenge",
    device_id: getDeviceId(),
    transaction_type: "purchase",
    transaction_reference: params.reference,
    transaction_payload_hash: params.payloadHash,
  });
  if (!res?.challenge_id || !res?.nonce || !res?.signed_message) {
    throw new Error("Challenge creation failed.");
  }
  return res;
}

export function buildCanonicalPurchasePayload(params: {
  userId: string;
  service: string;
  reference: string;
  grossAmount: number;
  details: Record<string, unknown>;
}): string {
  return JSON.stringify([
    "VEVUPAY-PURCHASE-AUTH-V1",
    params.userId,
    params.service,
    params.reference,
    Math.round(params.grossAmount * 100),
    params.details,
  ]);
}

export async function hashCanonicalPayload(canonical: string): Promise<string> {
  return sha256Hex(canonical);
}
