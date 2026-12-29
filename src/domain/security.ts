// Local PIN security: SHA-256(pin + salt). The hash is what we store; the salt
// is kept alongside it. NOTE (per launch checklist): these checks run locally
// for offline use only — a production server MUST re-verify credentials & tokens.

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function randomSalt(len = 16): string {
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  return toHex(arr.buffer);
}

export async function sha256(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return toHex(digest);
}

export async function hashPin(pin: string, salt: string): Promise<string> {
  return sha256(pin + salt);
}

export async function verifyPin(pin: string, salt: string, expectedHash: string): Promise<boolean> {
  const h = await hashPin(pin, salt);
  // constant-time-ish compare
  if (h.length !== expectedHash.length) return false;
  let diff = 0;
  for (let i = 0; i < h.length; i++) diff |= h.charCodeAt(i) ^ expectedHash.charCodeAt(i);
  return diff === 0;
}

// Lightweight masking for sensitive tokens shown in the UI / stored at rest.
export function maskToken(token?: string): string {
  if (!token) return "";
  if (token.length <= 8) return "••••";
  return token.slice(0, 4) + "••••••••" + token.slice(-4);
}
