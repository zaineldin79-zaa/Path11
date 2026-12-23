import crypto from "node:crypto";

export const USERNAME_REGEX = /^[a-zA-Z0-9]{3,24}$/;
export const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;
export const RESET_TOKEN_DURATION_MS = 30 * 60 * 1000; // 30 minutes

const SCRYPT_KEYLEN = 64;
const DUMMY_SALT = crypto.randomBytes(16).toString("hex");

export interface ValidationResult<T> {
  ok: boolean;
  value?: T;
  error?: string;
}

export function validateUsername(
  raw: unknown,
): ValidationResult<{ username: string; lower: string }> {
  if (typeof raw !== "string") {
    return { ok: false, error: "Please enter a username." };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "Please enter a username." };
  }
  if (trimmed.length < 3) {
    return { ok: false, error: "Username must be at least 3 characters." };
  }
  if (trimmed.length > 24) {
    return { ok: false, error: "Username must be 24 characters or fewer." };
  }
  if (!USERNAME_REGEX.test(trimmed)) {
    return { ok: false, error: "Use letters and numbers only — no spaces or symbols." };
  }
  return { ok: true, value: { username: trimmed, lower: trimmed.toLowerCase() } };
}

export function validatePassword(raw: unknown): ValidationResult<string> {
  if (typeof raw !== "string" || raw.length === 0) {
    return { ok: false, error: "Please enter a password." };
  }
  if (raw.length < PASSWORD_MIN_LENGTH) {
    return { ok: false, error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters.` };
  }
  if (raw.length > PASSWORD_MAX_LENGTH) {
    return { ok: false, error: `Password must be ${PASSWORD_MAX_LENGTH} characters or fewer.` };
  }
  return { ok: true, value: raw };
}

export function validateOptionalEmail(
  raw: unknown,
): ValidationResult<{ email: string | null; lower: string | null }> {
  if (raw === undefined || raw === null) {
    return { ok: true, value: { email: null, lower: null } };
  }
  if (typeof raw !== "string") {
    return { ok: false, error: "Please enter a valid email address or leave it blank." };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: { email: null, lower: null } };
  }
  if (trimmed.length > 254 || !EMAIL_REGEX.test(trimmed)) {
    return { ok: false, error: "Please enter a valid recovery email address." };
  }
  return { ok: true, value: { email: trimmed, lower: trimmed.toLowerCase() } };
}

export function validateFullName(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim().slice(0, 100);
  return trimmed.length > 0 ? trimmed : fallback;
}

function scryptAsync(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, SCRYPT_KEYLEN, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

export async function hashPassword(password: string): Promise<{ hash: string; salt: string }> {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = await scryptAsync(password, salt);
  return { hash: derived.toString("hex"), salt };
}

export async function verifyPassword(
  password: string,
  salt: string,
  expectedHashHex: string,
): Promise<boolean> {
  const derived = await scryptAsync(password, salt);
  const expected = Buffer.from(expectedHashHex, "hex");
  if (derived.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, expected);
}

export async function burnDummyPasswordCheck(password: string): Promise<void> {
  await scryptAsync(password, DUMMY_SALT);
}

export function generateOpaqueToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function hashRecoveryEmail(emailLower: string): string {
  return crypto.createHash("sha256").update(`path-email:${emailLower}`).digest("hex");
}
