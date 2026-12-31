// Quick unlock with the device's screen lock (fingerprint / face / iris).
//
// Two back-ends, chosen at runtime — this is what makes the feature work on
// real Android phones:
//
//  1. NATIVE (the packaged Capacitor app): `@aparajita/capacitor-biometric-auth`
//     raises the real Android BiometricPrompt (androidx.biometric) with the
//     device PIN/pattern/password as fallback. This does *not* depend on
//     WebAuthn, which is unavailable inside a Capacitor WebView.
//  2. WEB (a browser / installed PWA on https): WebAuthn platform authenticator
//     (`navigator.credentials.create/get`).
//
// The PIN stays the primary credential and the fallback everywhere: biometric
// only *unlocks* the profile that was last signed in on this device. A user
// must sign in with the PIN once per device; from then on the app opens with
// the fingerprint (when the device has one enrolled) and the PIN form stays
// right there as the alternative.
//
// A binding record (per device) is stored in localStorage:
//   { userId, username, displayName, kind: "native" | "webauthn", credentialId?, createdAt }
// and a user-facing switch (`lulua_bio_enabled`, default ON) lets the user turn
// the fingerprint unlock off from Settings → التطبيق والأمان.

import { Capacitor } from "@capacitor/core";
import type { BiometryError } from "@aparajita/capacitor-biometric-auth";

const STORAGE_KEY = "lulua_biometric";
const ENABLED_KEY = "lulua_bio_enabled";

export interface BiometricBinding {
  userId: string;
  username: string;
  displayName: string;
  /** Which back-end verified the enrolment. */
  kind: "native" | "webauthn";
  /** WebAuthn credential id (base64url) — absent for native bindings. */
  credentialId?: string;
  createdAt: number;
}

export type BiometricError = "unsupported" | "cancelled" | "failed" | "none" | "mismatch";

export type BiometricResult<T = BiometricBinding> =
  | { ok: true; value: T }
  | { ok: false; error: BiometricError };

const b64u = {
  encode(buf: ArrayBuffer): string {
    const bytes = new Uint8Array(buf);
    let s = "";
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  },
  decode(str: string): Uint8Array {
    const pad = str.length % 4 ? "=".repeat(4 - (str.length % 4)) : "";
    const bin = atob(str.replace(/-/g, "+").replace(/_/g, "/") + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  },
};

function randomBytes(n: number): Uint8Array {
  const a = new Uint8Array(n);
  const c = globalThis.crypto;
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(a);
  else for (let i = 0; i < n; i++) a[i] = (Math.random() * 256) | 0;
  return a;
}

/** True inside the packaged Android/iOS app. */
export function isNative(): boolean {
  try { return Capacitor.isNativePlatform(); } catch { return false; }
}

// ---- user switch ----------------------------------------------------------

/** Is the fingerprint unlock switched on for this device? (default: yes) */
export function enabled(): boolean {
  try { return localStorage.getItem(ENABLED_KEY) !== "0"; } catch { return true; }
}

export function setEnabled(on: boolean): void {
  try { localStorage.setItem(ENABLED_KEY, on ? "1" : "0"); } catch { /* storage unavailable */ }
}

// ---- native (Capacitor) ---------------------------------------------------

interface NativeBiometry {
  available: boolean;
  type: number;
  reason: string;
}

/** Lazily import the native plugin (and pull it out of the boot chunk). */
async function nativeAuth() {
  const m = await import("@aparajita/capacitor-biometric-auth");
  return m.BiometricAuth;
}

/** Ask the OS whether biometrics (or a secure device lock) are enrolled. */
async function nativeCheck(): Promise<NativeBiometry> {
  try {
    const BiometricAuth = await nativeAuth();
    const res = await BiometricAuth.checkBiometry();
    // `isAvailable` covers enrolled face/fingerprint/iris; `deviceIsSecure`
    // means the phone has a PIN/pattern/password — the OS prompt then accepts
    // it as the fallback, so the feature still works when only that is set.
    const available = !!(res?.isAvailable || res?.deviceIsSecure);
    return { available, type: Number(res?.biometryType ?? 0), reason: res?.reason ?? "" };
  } catch {
    return { available: false, type: 0, reason: "" };
  }
}

// While the OS prompt (AuthActivity) is on screen the app is "in background";
// the resume handler in the shell uses these flags to avoid re-locking right
// after a successful authentication.
let promptActive = false;
let promptEndedAt = 0;

/** True while the native biometric prompt is showing. */
export function isPromptActive(): boolean { return promptActive; }

/** Milliseconds since the last native prompt finished (Infinity if never). */
export function sincePromptEnded(): number {
  return promptEndedAt ? Date.now() - promptEndedAt : Infinity;
}

async function nativePrompt(reason: string, cancelTitle: string): Promise<BiometricResult<null>> {
  const status = await nativeCheck();
  if (!status.available) return { ok: false, error: "unsupported" };
  promptActive = true;
  try {
    const BiometricAuth = await nativeAuth();
    await BiometricAuth.authenticate({
      reason,
      cancelTitle,
      allowDeviceCredential: true,
      iosFallbackTitle: cancelTitle,
      androidTitle: reason,
      androidSubtitle: "",
      androidConfirmationRequired: false,
      // weak = present any enrolled biometry (fingerprint/face); the device
      // credential fallback is handled by allowDeviceCredential.
      androidBiometryStrength: 0,
    });
    return { ok: true, value: null };
  } catch (e) {
    const code = (e as BiometryError | undefined)?.code ?? "";
    if (code === "userCancel" || code === "systemCancel" || code === "appCancel" || code === "userFallback") {
      return { ok: false, error: "cancelled" };
    }
    if (code === "biometryNotAvailable" || code === "biometryNotEnrolled" || code === "noDeviceCredential" || code === "passcodeNotSet") {
      return { ok: false, error: "unsupported" };
    }
    return { ok: false, error: "failed" };
  } finally {
    promptActive = false;
    promptEndedAt = Date.now();
  }
}

// ---- web (WebAuthn) -------------------------------------------------------

function webCryptoSupported(): boolean {
  try {
    return (
      typeof window !== "undefined" &&
      typeof navigator !== "undefined" &&
      "credentials" in navigator &&
      typeof window.PublicKeyCredential !== "undefined" &&
      typeof crypto !== "undefined" &&
      typeof crypto.subtle !== "undefined"
    );
  } catch {
    return false;
  }
}

async function webAvailable(): Promise<boolean> {
  if (!webCryptoSupported()) return false;
  try {
    const PKC = window.PublicKeyCredential as typeof PublicKeyCredential & {
      isUserVerifyingPlatformAuthenticatorAvailable?: () => Promise<boolean>;
    };
    if (typeof PKC.isUserVerifyingPlatformAuthenticatorAvailable !== "function") return false;
    return await PKC.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

function rpId(): string | undefined {
  try {
    const host = window.location.hostname;
    if (!host || host === "localhost" || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":")) return undefined;
    return host;
  } catch {
    return undefined;
  }
}

// ---- public API -----------------------------------------------------------

/** Whether any quick-unlock back-end can be used right now. */
export async function available(): Promise<boolean> {
  if (isNative()) return (await nativeCheck()).available;
  return webAvailable();
}

export function loadBinding(): BiometricBinding | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const b = JSON.parse(raw) as BiometricBinding;
    if (!b || !b.userId) return null;
    // Legacy records (written before the native back-end existed) have no
    // `kind`: they were WebAuthn enrolments and always carry a credential id.
    if (!b.kind) b.kind = b.credentialId ? "webauthn" : "native";
    // WebAuthn bindings must carry a credential id; native ones do not.
    if (b.kind !== "native" && !b.credentialId) return null;
    return b;
  } catch {
    return null;
  }
}

export function saveBinding(b: BiometricBinding): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(b)); } catch { /* storage unavailable */ }
}

export function clearBinding(): void {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* storage unavailable */ }
}

/**
 * Remember which user may be unlocked with the device biometry. Called after
 * a successful PIN sign-in inside the Android/iOS app: from the next launch
 * on, the OS fingerprint prompt unlocks that profile (the PIN always stays as
 * the alternative).
 */
export function rememberUser(u: { id: string; username: string; displayName: string }): void {
  if (!isNative()) return;
  saveBinding({
    userId: u.id, username: u.username, displayName: u.displayName,
    kind: "native", createdAt: Date.now(),
  });
}

function classifyWebError(err: unknown): BiometricError {
  const name = (err as { name?: string } | null)?.name ?? "";
  if (name === "NotAllowedError" || name === "AbortError") return "cancelled";
  if (name === "SecurityError" || name === "NotSupportedError") return "unsupported";
  return "failed";
}

export interface PromptTexts {
  reason?: string;
  cancel?: string;
}

/** Register quick unlock for a signed-in user (native prompt or WebAuthn). */
export async function register(
  user: { id: string; username: string; displayName: string },
  texts?: PromptTexts,
): Promise<BiometricResult> {
  if (isNative()) {
    const res = await nativePrompt(texts?.reason ?? "تأكيد الهوية لتفعيل الفتح السريع", texts?.cancel ?? "إلغاء");
    if (!res.ok) return res;
    const binding: BiometricBinding = {
      userId: user.id, username: user.username, displayName: user.displayName,
      kind: "native", createdAt: Date.now(),
    };
    saveBinding(binding);
    return { ok: true, value: binding };
  }

  if (!(await webAvailable())) return { ok: false, error: "unsupported" };
  try {
    const challenge = randomBytes(32);
    const userId = new TextEncoder().encode(user.id.slice(0, 64));
    const cred = (await navigator.credentials.create({
      publicKey: {
        challenge: challenge as unknown as BufferSource,
        rp: { name: "لؤلؤة المهرة", id: rpId() },
        user: { id: userId as unknown as BufferSource, name: user.username, displayName: user.displayName },
        pubKeyCredParams: [
          { type: "public-key", alg: -7 }, // ES256
          { type: "public-key", alg: -257 }, // RS256
        ],
        authenticatorSelection: {
          authenticatorAttachment: "platform",
          userVerification: "required",
          residentKey: "preferred",
        },
        timeout: 60_000,
        attestation: "none",
      },
    })) as PublicKeyCredential | null;
    if (!cred) return { ok: false, error: "failed" };
    const binding: BiometricBinding = {
      userId: user.id, username: user.username, displayName: user.displayName,
      kind: "webauthn", credentialId: b64u.encode(cred.rawId), createdAt: Date.now(),
    };
    saveBinding(binding);
    return { ok: true, value: binding };
  } catch (e) {
    return { ok: false, error: classifyWebError(e) };
  }
}

/**
 * Verify the quick-unlock prompt.
 *
 * On the native app this always asks the OS (fingerprint / face / device PIN)
 * — no prior "enable" step is needed, so the feature works straight after the
 * first PIN sign-in. In a browser a registered WebAuthn credential is required.
 */
export async function verify(userId?: string, texts?: PromptTexts): Promise<BiometricResult> {
  const binding = loadBinding();

  if (isNative()) {
    if (userId && binding && binding.userId !== userId) return { ok: false, error: "mismatch" };
    const res = await nativePrompt(texts?.reason ?? "تأكيد الهوية لفتح التطبيق", texts?.cancel ?? "الرقم السري");
    if (!res.ok) return res;
    const value: BiometricBinding = binding ?? {
      userId: userId ?? "", username: "", displayName: "", kind: "native", createdAt: Date.now(),
    };
    return { ok: true, value };
  }

  if (!binding || binding.kind !== "webauthn" || !binding.credentialId) return { ok: false, error: "none" };
  if (userId && binding.userId !== userId) return { ok: false, error: "mismatch" };
  if (!webCryptoSupported()) return { ok: false, error: "unsupported" };
  try {
    const challenge = randomBytes(32);
    const cred = (await navigator.credentials.get({
      publicKey: {
        challenge: challenge as unknown as BufferSource,
        allowCredentials: [
          { type: "public-key", id: b64u.decode(binding.credentialId) as unknown as BufferSource },
        ],
        userVerification: "required",
        timeout: 60_000,
        rpId: rpId(),
      },
    })) as PublicKeyCredential | null;
    if (!cred) return { ok: false, error: "failed" };
    const response = cred.response as AuthenticatorAssertionResponse | undefined;
    if (!response) return { ok: false, error: "failed" };
    if (b64u.encode(cred.rawId) !== binding.credentialId) return { ok: false, error: "mismatch" };
    // clientDataJSON carries the challenge we just minted — reject replays.
    const clientData = JSON.parse(new TextDecoder().decode(response.clientDataJSON)) as { challenge?: string };
    if (clientData.challenge !== b64u.encode(challenge.buffer as ArrayBuffer)) {
      return { ok: false, error: "mismatch" };
    }
    return { ok: true, value: binding };
  } catch (e) {
    return { ok: false, error: classifyWebError(e) };
  }
}
