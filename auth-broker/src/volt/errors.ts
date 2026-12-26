import crypto from "node:crypto";
import type { AppLanguageCode } from "../types.ts";

export type VoltErrorCode =
  | "MISSING_API_KEY"
  | "PROVIDER_AUTH_ERROR"
  | "MODEL_NOT_FOUND"
  | "PROVIDER_BAD_REQUEST"
  | "RATE_LIMITED"
  | "REQUEST_IN_FLIGHT"
  | "TIMEOUT"
  | "NETWORK_ERROR"
  | "EMPTY_RESPONSE"
  | "SAFETY_BLOCKED"
  | "MALFORMED_OUTPUT"
  | "PROVIDER_UNAVAILABLE"
  | "ATTACHMENT_FORBIDDEN"
  | "ROLE_REQUIRED"
  | "ROLE_INVALID"
  | "VALIDATION_ERROR";

export interface VoltErrorDescriptor {
  status: 400 | 403 | 429 | 503;
  errorCode: VoltErrorCode;
  error: string;
  retryAfterSeconds?: number;
}

export interface VoltDiagnosticEvent {
  requestId: string;
  stage: "request" | "upstream_error" | "empty_output" | "malformed_output" | "network_error" | "response";
  model: string;
  latencyMs?: number;
  httpStatus?: number;
  errorCode?: VoltErrorCode;
  providerReason?: string;
  finishReason?: string;
  intent?: string;
  contextTier?: string;
  contextChars?: number;
  historyCount?: number;
  actionValidation?: string;
}

export type VoltLogger = (level: "info" | "warn" | "error", event: VoltDiagnosticEvent) => void;

const SECRET_LIKE_RE = /(AIza[0-9A-Za-z_-]{10,}|Bearer\s+[0-9A-Za-z._-]+|ya29\.[0-9A-Za-z._-]+)/gi;

export function generateVoltRequestId(): string {
  return `vreq_${crypto.randomBytes(6).toString("hex")}`;
}

export function localizedVoltText(
  lang: AppLanguageCode,
  en: string,
  ar: string,
  fr: string,
): string {
  if (lang === "ar") return ar;
  if (lang === "fr") return fr;
  return en;
}

export function redactProviderToken(raw: string): string {
  return raw.replace(SECRET_LIKE_RE, "[redacted]").replace(/\s+/g, " ").trim().slice(0, 80);
}

/**
 * Extracts only a safe short status/code string from a Gemini error payload.
 * Never returns raw upstream message prose that could echo user text or credentials.
 */
export function extractSafeUpstreamReason(rawBody: string): string | undefined {
  if (!rawBody) return undefined;
  try {
    const parsed = JSON.parse(rawBody) as Record<string, unknown>;
    const errObj = parsed?.error;
    if (errObj && typeof errObj === "object" && !Array.isArray(errObj)) {
      const obj = errObj as Record<string, unknown>;
      const status = typeof obj.status === "string" ? redactProviderToken(obj.status) : "";
      if (status && /^[A-Z0-9_]{3,40}$/.test(status)) return status;
      const code = typeof obj.code === "number" ? String(obj.code) : "";
      if (code) return `HTTP_${code}`;
    }
  } catch {
    // Non-JSON upstream error body — omit raw content.
  }
  return undefined;
}

export function parseRetryAfterHeader(value: string | null): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    const sec = Number.parseInt(trimmed, 10);
    if (Number.isFinite(sec) && sec > 0) return Math.min(sec, 3600);
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const deltaSec = Math.ceil((parsedDate - Date.now()) / 1000);
    if (deltaSec > 0) return Math.min(deltaSec, 3600);
  }
  return undefined;
}

/**
 * Maps distinct Gemini HTTP failure statuses to clear, actionable, localized responses
 * instead of collapsing every provider error into one generic unavailable message.
 */
export function classifyUpstreamHttpError(params: {
  status: number;
  language: AppLanguageCode;
  retryAfterHeader: string | null;
  providerReason?: string;
}): VoltErrorDescriptor {
  const { status, language, retryAfterHeader } = params;

  if (status === 429) {
    const retryAfterSeconds = parseRetryAfterHeader(retryAfterHeader);
    return {
      status: 429,
      errorCode: "RATE_LIMITED",
      retryAfterSeconds,
      error: localizedVoltText(
        language,
        retryAfterSeconds
          ? `AI VOLT hit a temporary usage limit. Please try again in ${retryAfterSeconds}s.`
          : "AI VOLT hit a temporary usage limit. Please wait a moment and try again.",
        retryAfterSeconds
          ? `وصل AI VOLT إلى حد الاستخدام المؤقت. حاول مجدداً بعد ${retryAfterSeconds} ثانية.`
          : "وصل AI VOLT إلى حد الاستخدام المؤقت. يرجى الانتظار قليلاً ثم المحاولة مرة أخرى.",
        retryAfterSeconds
          ? `AI VOLT a atteint une limite temporaire. Réessayez dans ${retryAfterSeconds}s.`
          : "AI VOLT a atteint une limite d'utilisation temporaire. Veuillez patienter un instant et réessayer.",
      ),
    };
  }

  if (status === 401 || status === 403) {
    return {
      status: 503,
      errorCode: "PROVIDER_AUTH_ERROR",
      error: localizedVoltText(
        language,
        "AI VOLT could not authenticate with the Gemini service on the server. Please check server credentials.",
        "تعذر توثيق خدمة AI VOLT مع خادم Gemini. يرجى مراجعة إعدادات الخادم.",
        "AI VOLT n'a pas pu s'authentifier auprès de Gemini côté serveur. Vérifiez la configuration.",
      ),
    };
  }

  if (status === 404) {
    return {
      status: 503,
      errorCode: "MODEL_NOT_FOUND",
      error: localizedVoltText(
        language,
        "The configured Gemini model for AI VOLT was not found by the provider. Please verify the model ID.",
        "لم يتم العثور على نموذج Gemini المحدد لـ AI VOLT لدى المزود. يرجى التحقق من معرّف النموذج.",
        "Le modèle Gemini configuré pour AI VOLT est introuvable chez le fournisseur. Vérifiez son identifiant.",
      ),
    };
  }

  if (status === 400) {
    return {
      status: 400,
      errorCode: "PROVIDER_BAD_REQUEST",
      error: localizedVoltText(
        language,
        "Gemini could not accept this request format. Please rephrase your message and try again.",
        "تعذر على Gemini قبول صيغة هذا الطلب. يرجى إعادة صياغة رسالتك والمحاولة مرة أخرى.",
        "Gemini n'a pas pu accepter le format de cette requête. Reformulez votre message et réessayez.",
      ),
    };
  }

  return {
    status: 503,
    errorCode: "PROVIDER_UNAVAILABLE",
    error: localizedVoltText(
      language,
      `The Gemini service is temporarily unavailable (HTTP ${status}). Please try again shortly.`,
      `خدمة Gemini غير متاحة مؤقتًا (HTTP ${status}). يرجى المحاولة بعد قليل.`,
      `Le service Gemini est temporairement indisponible (HTTP ${status}). Veuillez réessayer sous peu.`,
    ),
  };
}

export function defaultVoltLogger(
  level: "info" | "warn" | "error",
  event: VoltDiagnosticEvent,
): void {
  const line = JSON.stringify({ scope: "volt", level, ...event });
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.info(line);
  }
}
