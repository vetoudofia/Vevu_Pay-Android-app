const [reauthPassword, setReauthPassword] = useState("");
const [reauthModalOpen, setReauthModalOpen] = useState(false);
const [pendingBiometricAction, setPendingBiometricAction] = useState<"enable" | "disable" | null>(null);

const handleEnableBiometricLogin = async () => {
  if (loadingBiometric) return;
  setLoadingBiometric(true);
  try {
    // First prove you're the account owner (locally, fast)
    await authenticateWithBiometrics("Confirm it's you to enable biometric login");
    // Then require password before the server will accept the change
    setPendingBiometricAction("enable");
    setReauthPassword("");
    setReauthModalOpen(true);
  } catch (err: any) {
    const msg = err?.message || "Could not verify your identity.";
    if (!/cancel/i.test(msg)) toast.error(msg);
  } finally {
    setLoadingBiometric(false);
  }
};

const handleDisableBiometricLogin = async () => {
  if (loadingBiometric) return;
  setPendingBiometricAction("disable");
  setReauthPassword("");
  setReauthModalOpen(true);
};

const handleConfirmBiometricChange = async () => {
  if (!pendingBiometricAction || !reauthPassword) return;
  if (loadingBiometric) return;

  setLoadingBiometric(true);

  try {
    // 1. Re-authenticate with Supabase → produces fresh JWT with updated last_sign_in_at
    const { error: reauthErr } = await supabase.auth.signInWithPassword({
      email: user!.email!,
      password: reauthPassword,
    });

    if (reauthErr) {
      throw new Error("Incorrect password.");
    }

    // 2. Now call the edge function with the fresh session
    const deviceId = getDeviceId();
    const deviceName = getDeviceName();

    const { data, error } = await supabase.functions.invoke("register-biometric-login", {
      body: {
        action: pendingBiometricAction === "disable" ? "disable" : "register",
        device_id: deviceId,
        device_name: deviceName,
      },
    });

    if (error || !data?.success) {
      throw new Error(data?.error || "Could not update biometric settings.");
    }

    if (pendingBiometricAction === "enable") {
      await storeBiometricCredential(deviceId, data.credential_token);
      setBiometricEnabled(true);
      toast.success("Biometric login enabled for this device.");
    } else {
      await clearBiometricCredential();
      setBiometricEnabled(false);
      toast.success("Biometric login disabled for this device.");
    }

    setReauthModalOpen(false);
    setReauthPassword("");
    setPendingBiometricAction(null);
  } catch (err: any) {
    toast.error(err?.message || "Could not update biometric settings.");
  } finally {
    setLoadingBiometric(false);
  }
};
