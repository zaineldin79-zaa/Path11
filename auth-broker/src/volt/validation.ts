import {
  VOLT_DAILY_ACTION_LIMIT,
  type AppLanguageCode,
  type VoltChatMode,
  type VoltChatMood,
  type VoltChatPendingAction,
  type VoltRole,
} from "../types.ts";
import { buildValidatedPendingActionWithReason, recordRawDurationToken } from "../voltActions.ts";
import { localizedVoltText } from "./errors.ts";

const VALID_MOODS = new Set<VoltChatMood>([
  "idle",
  "greeting",
  "thinking",
  "responding",
  "excited",
  "celebrating",
]);
const VALID_MODES = new Set<VoltChatMode>(["chat", "tutorial", "action"]);

// Detects model prose that tells the user to confirm an action when no valid action object exists.
const FAKE_CONFIRMATION_PROSE_RE =
  /(?:i['’]?(?:ve| have)\s+prepared\s+(?:this|the|your)\s+action|ready\s+(?:for|to)\s+confirm|tap\s+confirm|press\s+confirm|click\s+confirm|please\s+confirm\s+(?:this|the|below)|confirm\s+below|تم\s+تجهيز\s+(?:هذا\s+)?الإجراء|جاهز\s+للتأكيد|اضغط\s+(?:على\s+)?تأكيد|يرجى\s+التأكيد|pr[êe]t\s+[àa]\s+confirmer|appuyez\s+sur\s+confirmer|veuillez\s+confirmer\s+(?:cette\s+action|ci-dessous))/i;

export type StructuredParseResult =
  | { ok: true; kind: "json"; data: Record<string, unknown> }
  | { ok: true; kind: "recovered_text"; text: string }
  | { ok: true; kind: "plain_text"; text: string }
  | { ok: false; kind: "malformed" };

export interface ValidatedVoltResponse {
  replyText: string;
  mode: VoltChatMode;
  mood: VoltChatMood;
  action: VoltChatPendingAction | null;
  actionValidation:
    | "none"
    | "valid"
    | "quota_reached"
    | "role_forbidden"
    | "unknown_action"
    | "invalid_params"
    | "stripped_fake_confirmation";
}

function stripMarkdownCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fence ? fence[1].trim() : trimmed;
}

export function extractReplyFromMalformedJson(rawText: string): string | null {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith("{")) return null;
  const match = /"reply"\s*:\s*"((?:\\.|[^"\\])*)/.exec(trimmed);
  if (!match) return null;
  const fragment = match[1];
  try {
    return JSON.parse(`"${fragment}"`) as string;
  } catch {
    return (
      fragment
        .replace(/\\n/g, "\n")
        .replace(/\\t/g, "\t")
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\")
        .trim() || null
    );
  }
}

export function parseGeminiStructuredOutput(rawText: string): StructuredParseResult {
  const unfenced = stripMarkdownCodeFence(rawText);
  if (!unfenced) return { ok: false, kind: "malformed" };

  try {
    const reviver = function (this: unknown, key: string, value: unknown, context?: { source?: string }) {
      if (key === "durationMinutes" && this && typeof this === "object") {
        recordRawDurationToken(this, value, context);
      }
      return value;
    };
    const parsed = JSON.parse(unfenced, reviver as (this: unknown, key: string, value: unknown) => unknown);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { ok: true, kind: "json", data: parsed as Record<string, unknown> };
    }
    return { ok: false, kind: "malformed" };
  } catch {
    const recovered = extractReplyFromMalformedJson(unfenced);
    if (recovered) {
      return { ok: true, kind: "recovered_text", text: recovered };
    }
    if (unfenced.startsWith("{") || unfenced.startsWith("[")) {
      return { ok: false, kind: "malformed" };
    }
    return { ok: true, kind: "plain_text", text: unfenced };
  }
}

function clarifyNoPendingAction(
  lang: AppLanguageCode,
  reason: "unknown_action" | "role_forbidden" | "invalid_params" | "stripped_fake_confirmation",
  missingHint?: string,
): string {
  switch (reason) {
    case "role_forbidden":
      return localizedVoltText(
        lang,
        "I can't propose that action because it isn't available for your account role.",
        "لا يمكنني اقتراح هذا الإجراء لأنه غير متاح لنوع حسابك الحالي.",
        "Je ne peux pas proposer cette action car elle n'est pas disponible pour votre rôle.",
      );
    case "unknown_action":
      return localizedVoltText(
        lang,
        "I couldn't map that request to a supported PATH action yet, so no confirmation button was created. Tell me what you'd like to change or I can explain how to do it in PATH.",
        "لم أتمكن من ربط هذا الطلب بإجراء PATH مدعوم بعد، لذلك لم يتم إنشاء زر تأكيد. أخبرني بالتغيير المطلوب وسأساعدك.",
        "Je n'ai pas pu relier cette demande à une action PATH prise en charge, donc aucun bouton de confirmation n'a été créé. Précisez ce que vous souhaitez modifier.",
      );
    case "invalid_params":
      return missingHint
        ? localizedVoltText(
            lang,
            `I need a bit more detail before I can prepare that action (${missingHint}). Nothing has been changed yet.`,
            `أحتاج إلى تفاصيل إضافية قبل تجهيز هذا الإجراء (${missingHint}). لم يتم تغيير أي شيء بعد.`,
            `J'ai besoin d'une précision avant de préparer cette action (${missingHint}). Rien n'a été modifié.`,
          )
        : localizedVoltText(
            lang,
            "I couldn't prepare that action yet because some required details are missing or invalid. Please clarify what you'd like to update — nothing has been changed.",
            "لم أتمكن من تجهيز هذا الإجراء بعد لأن بعض التفاصيل المطلوبة غير مكتملة أو غير صالحة. يرجى التوضيح — لم يتم تغيير أي شيء.",
            "Je n'ai pas pu préparer cette action car certains détails requis manquent ou sont invalides. Précisez votre demande — rien n'a été modifié.",
          );
    case "stripped_fake_confirmation":
      return localizedVoltText(
        lang,
        "No pending action card was created for this request, so nothing is ready to confirm yet. Please tell me the exact PATH change you'd like (for example, the task title or setting).",
        "لم يتم إنشاء بطاقة إجراء معلقة لهذا الطلب، لذا لا يوجد شيء جاهز للتأكيد بعد. أخبرني بالتغيير الدقيق المطلوب في PATH.",
        "Aucune action en attente n'a été créée pour cette demande, rien n'est donc prêt à confirmer. Précisez la modification exacte souhaitée dans PATH.",
      );
  }
}

/**
 * Validates structured Gemini output and strictly enforces the Stage 1 anti-fake-confirmation invariant:
 * - Never tells the user to confirm when `action` is null.
 * - Never claims an action was already executed.
 * - Distinguishes role denial, quota exhaustion, unknown actions, and missing parameters.
 */
export function validateStructuredVoltResponse(params: {
  obj: Record<string, unknown>;
  role: VoltRole;
  remainingActions: number;
  language: AppLanguageCode;
}): ValidatedVoltResponse {
  const { obj, role, remainingActions, language } = params;
  const rawReply = typeof obj.reply === "string" ? obj.reply.trim() : "";
  const rawMode: VoltChatMode =
    typeof obj.mode === "string" && VALID_MODES.has(obj.mode as VoltChatMode)
      ? (obj.mode as VoltChatMode)
      : "chat";
  const rawMood: VoltChatMood =
    typeof obj.mood === "string" && VALID_MOODS.has(obj.mood as VoltChatMood)
      ? (obj.mood as VoltChatMood)
      : "responding";

  const check = buildValidatedPendingActionWithReason({
    parsed: obj,
    role,
    remainingActions,
    language,
  });

  if (check.ok) {
    return {
      replyText:
        rawReply ||
        localizedVoltText(
          language,
          "I've prepared this action for your confirmation.",
          "قمت بتجهيز هذا الإجراء لتأكيدك.",
          "J'ai préparé cette action pour votre confirmation.",
        ),
      mode: "action",
      mood: "excited",
      action: check.action,
      actionValidation: "valid",
    };
  }

  const safeMode: VoltChatMode = rawMode === "tutorial" ? "tutorial" : "chat";

  if (check.reason === "quota_reached") {
    const quotaNotice = localizedVoltText(
      language,
      `You have already used all ${VOLT_DAILY_ACTION_LIMIT} actions for today. Your daily quota resets at midnight UTC. Normal chatting and explanations remain unlimited!`,
      `لقد استخدمت بالفعل جميع الإجراءات (${VOLT_DAILY_ACTION_LIMIT}) لهذا اليوم. يتجدد الرصيد عند منتصف الليل (UTC). المحادثة العادية والشروحات لا تزال بلا حدود!`,
      `Vous avez déjà utilisé vos ${VOLT_DAILY_ACTION_LIMIT} actions pour aujourd'hui. Votre quota se réinitialise à minuit (UTC). Les discussions normales restent illimitées !`,
    );
    const cleaned = rawReply && !FAKE_CONFIRMATION_PROSE_RE.test(rawReply) ? `${rawReply}\n\n${quotaNotice}` : quotaNotice;
    return {
      replyText: cleaned,
      mode: safeMode,
      mood: rawMood,
      action: null,
      actionValidation: "quota_reached",
    };
  }

  if (check.reason === "role_forbidden") {
    const safeReply =
      rawReply && !FAKE_CONFIRMATION_PROSE_RE.test(rawReply)
        ? rawReply
        : clarifyNoPendingAction(language, "role_forbidden");
    return {
      replyText: safeReply,
      mode: safeMode,
      mood: rawMood,
      action: null,
      actionValidation: "role_forbidden",
    };
  }

  if (check.reason === "unknown_action" || check.reason === "invalid_params") {
    const clarification = clarifyNoPendingAction(language, check.reason, check.missingHint);
    const safeReply =
      rawReply && !FAKE_CONFIRMATION_PROSE_RE.test(rawReply)
        ? `${rawReply}\n\n${clarification}`
        : clarification;
    return {
      replyText: safeReply,
      mode: "chat",
      mood: "thinking",
      action: null,
      actionValidation: check.reason,
    };
  }

  // `not_proposed`: ordinary conversation or answer — guard only if model falsely told user to confirm.
  if (rawReply && FAKE_CONFIRMATION_PROSE_RE.test(rawReply)) {
    return {
      replyText: clarifyNoPendingAction(language, "stripped_fake_confirmation"),
      mode: "chat",
      mood: "thinking",
      action: null,
      actionValidation: "stripped_fake_confirmation",
    };
  }

  return {
    replyText:
      rawReply ||
      localizedVoltText(
        language,
        "I didn't generate a clear reply that time. Could you try asking again?",
        "لم أتمكن من صياغة رد واضح هذه المرة. هل يمكنك المحاولة مرة أخرى؟",
        "Je n'ai pas pu formuler une réponse claire cette fois. Pouvez-vous réessayer ?",
      ),
    mode: safeMode,
    mood: rawMood,
    action: null,
    actionValidation: "none",
  };
}
