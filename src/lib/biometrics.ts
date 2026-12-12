import { Capacitor } from "@capacitor/core";
import { NativeBiometric } from "capacitor-native-biometric";

const SECURE_SERVER = "vevupay.biometric";
// Intentionally NOT prefixed with "vevupay_", so
// clearSupabaseClientStorage({ includeAccountKeys: true }) does not wipe it.
const ENABLED_HINT_KEY = "bio_login_hint_v1";
const DEVICE_ID_KEY = "vevupay_device_id";

export function getDeviceId(): string {
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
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
    return res.isAvailable === true;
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
  if (!avail.isAvailable) {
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
  if (!Capacitor.isNativePlatform()) {
    localStorage.setItem(`vevupay_bio_token_${deviceId}`, credentialToken);
  } else {
    await NativeBiometric.setCredentials({
      username: deviceId,
      password: credentialToken,
      server: SECURE_SERVER,
    });
  }
  localStorage.setItem(ENABLED_HINT_KEY, "true");
}

export async function retrieveBiometricCredential(): Promise<{
  deviceId: string;
  credentialToken: string;
} | null> {
  try {
    if (!Capacitor.isNativePlatform()) {
      const deviceId = getDeviceId();
      const token = localStorage.getItem(`vevupay_bio_token_${deviceId}`);
      return token ? { deviceId, credentialToken: token } : null;
    }
    const creds = await NativeBiometric.getCredentials({ server: SECURE_SERVER });
    if (!creds?.username || !creds?.password) return null;
    return { deviceId: creds.username, credentialToken: creds.password };
  } catch {
    return null;
  }
}

export async function clearBiometricCredential(): Promise<void> {
  try {
    if (Capacitor.isNativePlatform()) {
      await NativeBiometric.deleteCredentials({ server: SECURE_SERVER });
    } else {
      const deviceId = getDeviceId();
      localStorage.removeItem(`vevupay_bio_token_${deviceId}`);
    }
  } catch {
    /* ignore */
  }
  localStorage.removeItem(ENABLED_HINT_KEY);
}

export function isBiometricLoginHintEnabled(): boolean {
  return localStorage.getItem(ENABLED_HINT_KEY) === "true";
}

/**
 * Authoritative check: returns true if a biometric credential is actually
 * retrievable on this device. This is what the UI should use to decide
 * whether to show the biometric sign-in button or the enabled toggle.
 *
 * Unlike isBiometricLoginHintEnabled(), this asks the Keychain directly,
 * so it survives logout, storage clears, and hint-key wipes.
 */
export async function hasStoredBiometricCredential(): Promise<boolean> {
  const creds = await retrieveBiometricCredential();
  return !!creds;
}
