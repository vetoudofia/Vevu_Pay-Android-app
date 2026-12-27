// --- STATE (replaces Transaction Biometrics + Sign-In Biometrics states) ---
const [bioFetching, setBioFetching] = useState(true);
const [bioEnabled, setBioEnabled] = useState(false); // true only when both sign-in & transaction biometrics are active
const [bioDeviceHasKey, setBioDeviceHasKey] = useState(false);
const [bioAttestationVerified, setBioAttestationVerified] = useState(false);
const [bioBusy, setBioBusy] = useState(false);
const [bioModal, setBioModal] = useState<"none" | "password" | "signing">("none");
const [bioPassword, setBioPassword] = useState("");
const [bioPendingAction, setBioPendingAction] = useState<"enable" | "disable" | null>(null);
const [bioError, setBioError] = useState<string | null>(null);

// --- LOAD STATUS (replaces both biometric useEffects) ---
useEffect(() => {
  if (!user) {
    setBioFetching(false);
    return;
  }

  let cancelled = false;

  (async () => {
    setBioFetching(true);
    try {
      const deviceId = getDeviceId();
      const [loginStored, keyExists, res] = await Promise.all([
        hasStoredBiometricCredential(),
        hasTransactionBiometricKey(),
        callEdgeFunction("device-management", {
          action: "get_biometric_settings",
          device_id: deviceId,
        }),
      ]);

      if (cancelled) return;

      const s = res?.settings;
      const serverTxEnabled = s?.transaction_biometrics_enabled === true;
      setBioDeviceHasKey(s?.device_has_key === true);
      setBioAttestationVerified(s?.device_attestation_verified === true);

      if (serverTxEnabled && !keyExists) {
        await callEdgeFunction("device-management", {
          action: "revoke_device",
          device_id: deviceId,
        }).catch(() => {});
        setBioDeviceHasKey(false);
        setBioEnabled(false);
        toast.info("Device biometric key was reset. Please enable biometrics again.");
      } else {
        setBioEnabled(loginStored && serverTxEnabled && keyExists);
      }
    } catch (err) {
      console.warn("[BIOMETRIC] Could not fetch settings:", err);
    } finally {
      if (!cancelled) setBioFetching(false);
    }
  })();

  return () => {
    cancelled = true;
  };
}, [user?.id]);

// --- MERGED ENABLE / DISABLE HANDLER (PASSWORD ONLY, NO OTP) ---
const startBioFlow = (action: "enable" | "disable") => {
  setBioPendingAction(action);
  setBioModal("password");
  setBioPassword("");
  setBioError(null);
};

const closeBioModal = () => {
  if (bioBusy) return;
  setBioModal("none");
  setBioPassword("");
  setBioPendingAction(null);
  setBioError(null);
};

const handleBioSubmit = async (e: React.FormEvent) => {
  e.preventDefault();
  if (!bioPendingAction || !bioPassword || bioBusy || !user?.email) return;

  setBioError(null);
  setBioBusy(true);

  try {
    // 1. Re-authenticate with password (same gate as Sign-In Biometrics)
    const { error: reauthErr } = await supabase.auth.signInWithPassword({
      email: user.email,
      password: bioPassword,
    });
    if (reauthErr) {
      throw new Error("Incorrect password. Please try again.");
    }

    const deviceId = getDeviceId();
    const deviceName = getDeviceName();

    if (bioPendingAction === "enable") {
      // 2. Native biometric prompt + Sign-In Biometrics registration
      await authenticateWithBiometrics("Enable biometrics for sign-in and purchases");

      const { data: loginData, error: loginErr } = await supabase.functions.invoke(
        "register-biometric-login",
        {
          body: {
            action: "register",
            device_id: deviceId,
            device_name: deviceName,
          },
        },
      );
      if (loginErr || !loginData?.success || !loginData?.credential_token) {
        throw new Error(loginData?.error || "Could not register biometric sign-in.");
      }
      await storeBiometricCredential(deviceId, loginData.credential_token);

      // 3. Ensure device is registered & transaction key is enrolled
      await callEdgeFunction("device-management", {
        action: "register_device",
        device_id: deviceId,
        device_name: deviceName,
        platform: "android",
      });

      const keyExists = await hasTransactionBiometricKey();
      if (!bioDeviceHasKey || !keyExists) {
        await enrollTransactionBiometricKey(bioPassword);
        setBioDeviceHasKey(true);
        setBioAttestationVerified(true);
      }

      // 4. Enable transaction biometrics via password-authorized action (no OTP)
      setBioModal("signing");
      const txRes = await callEdgeFunction("device-management", {
        action: "set_transaction_biometrics_password",
        device_id: deviceId,
        enabled: true,
        current_password: bioPassword,
      });
      if (txRes?.success !== true) {
        throw new Error(txRes?.error || "Could not enable transaction biometrics.");
      }

      setBioEnabled(true);
      toast.success("Biometrics enabled for sign-in and purchases.");
    } else {
      // Disable both Sign-In Biometrics and Transaction Biometrics
      await supabase.functions.invoke("register-biometric-login", {
        body: { action: "disable", device_id: deviceId },
      });
      await clearBiometricCredential();

      try {
        await callEdgeFunction("device-management", {
          action: "set_transaction_biometrics_password",
          device_id: deviceId,
          enabled: false,
          current_password: bioPassword,
        });
      } catch {
        await callEdgeFunction("device-management", {
          action: "revoke_device",
          device_id: deviceId,
        });
        setBioDeviceHasKey(false);
      }

      setBioEnabled(false);
      toast.success("Biometrics disabled for this device.");
    }

    setBioModal("none");
    setBioPassword("");
    setBioPendingAction(null);
  } catch (err: any) {
    setBioError(err?.message || "Could not update biometric settings.");
    setBioModal("password");
  } finally {
    setBioBusy(false);
  }
};
