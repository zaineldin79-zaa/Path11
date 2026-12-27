import type { AppLanguageCode, VoltChatHistoryItem } from "../types.ts";
import type { VoltContextTier } from "./context.ts";

export type VoltConversationIntent =
  | "casual"
  | "general_knowledge"
  | "path_question"
  | "action_request"
  | "follow_up";

export interface VoltIntentAssessment {
  intent: VoltConversationIntent;
  contextTier: VoltContextTier;
  includeActionCatalog: boolean;
  detectedLanguageHint: AppLanguageCode;
}

const ARABIC_SCRIPT_RE = /[\u0600-\u06FF]/;

// Casual greetings across English, slang, Arabic/Egyptian Arabic, Franco-Arabic, and French.
// Used ONLY for token-budget optimization (never to reject messages or produce canned replies).
const PURE_CASUAL_GREETING_RE =
  /^(?:hi+|hey+|hello+|yo+|sup+|wass+up+|was+ap+|what'?s\s+up|how\s+are\s+you|how\s*r\s*u|hru|good\s+(?:morning|afternoon|evening|night)|gm|gn|bonjour+|salut+|coucou|ça\s+va|ca\s+va|bonsoir|hello\s+volt|hi\s+volt|hey\s+volt|ازيك|إزيك|ازاي+ك|عامل\s+ايه|عاملة\s+ايه|أخبارك|اخبارك|مرحبا|أهلا|اهلا|سلام|صباح\s+الخير|مساء\s+الخير|eza+y?e?k?|eza+i?c+|ez+a+y+a+k|3amel\s+eh|3amla\s+eh|salam|ahlan|marhaba|ya\s+volt|thanks?|thx|thank\s+you|merci|شكرا|شكراً|تسلم|shokran|ok+|okay|cool|nice|تمام|ماشي|tamam|mashi)[!?.،,؟\s]*$/i;

const FRENCH_HINT_RE =
  /\b(bonjour|salut|merci|explique|comment|pourquoi|classe|devoir|examen|thème|theme|langue|paramètre|parametre|tâche|tache|nouvelle|supprimer|modifier|changer|ajouter|créer|creer|aujourd'hui|demain)\b/i;

const LIGHT_PATH_RE =
  /\b(theme|thème|dark|light|white|black|system|mode|sombre|clair|blanc|noir|language|langue|contrast|density|motion|sound|profile|privacy|setting|settings|appearance|path\s*lock|lock|sync|backup|notification|notifications|session|sessions|3arab|arabi|engl|fren|فرنسي|انجليزي|إنجليزي|عربي|ثيم|مظهر|الوان|ألوان|داكن|فاتح|أبيض|ابيض|أسود|اسود|تلقائي|إعدادات|اعدادات|ملفي|خصوصية|اشعارات|إشعارات|مزامنة|نسخة|احتياطي|وقف|فعل|شغل|اقفل|قفل)\b/i;

const FULL_PATH_RE =
  /\b(task|tasks|planner|plan|study\s*plan|timer|focus|pomodoro|break|streak|score|scores|point|points|rank|leaderboard|achievement|achievements|progress|homework|hw|exam|exams|quiz|class|classroom|classes|smartmark|grade|grades|grading|mark\s*scheme|submission|submit|question\s*bank|revision|friend|friends|group|groups|challenge|challenges|parent|child|report|alert|low\s*mark|reward|freedom|block\s*user|unblock|mohema|maham|mozakra|mzakra|wagb|wajib|emt7an|emtehan|fasl|fasel|daraga|dargat|مهمة|مهام|خطة|جدول|مؤقت|تركيز|بريك|نقاط|نقطة|ترتيب|إنجاز|انجاز|تقدم|واجب|امتحان|اختبار|فصل|صف|درجة|درجات|تصحيح|تسليم|بنك|مراجعة|صديق|أصدقاء|اصدقاء|مجموعة|تحدي|تحديات|ولي|أمر|تقرير|تنبيه|مكافأة|tâche|tâches|planning|minuteur|classe|classes|devoir|devoirs|examen|examens|note|notes|ami|amis|groupe|défi|défis|parent|rapport|alerte|révision|progrès|points)\b/i;

const ACTION_CUE_RE =
  /\b(change|switch|set|turn\s+on|turn\s+off|enable|disable|activate|deactivate|add|create|make|schedule|update|edit|modify|rename|complete|finish|done|reopen|uncomplete|delete|remove|cancel|start|pause|resume|reset|select|join|send|submit|grade|override|release|save|run|mark|read|revoke|block|unblock|approve|generate|claim|dismiss|sync|backup|verify|open|show|khal+i|khali|ghayar|ghayr|baddel|e3mel|a3mel|edaf|deef|def|7ot|shil|em7i|emsa7|wa2af|waqaf|shaghal|fa3al|ibda|ebda|change[rz]?|passe[rz]?|ajout[er]?|crée[rz]?|créer|supprim[er]?|modifi[er]?|activ[er]?|désactiv[er]?|commenc[er]?|termin[er]?|envoy[er]?|rejoind[re]?|غيّر|غير|بدّل|بدل|حول|اضف|أضف|انشئ|أنشئ|اعمل|عدل|عدّل|احذف|امسح|كمل|أكمل|انهي|أنهي|افتح|وقف|شغل|شغّل|فعّل|فعل|ابدأ|أبدأ|إيقاف|ايقاف|سلم|سلّم|صحح|انضم|ابعت|أرسل|ارسل|اقبل|ارفض|الغي|ألغي|زامن|احفظ)\b/i;

export function detectTurnLanguageHint(
  message: string,
  fallback: AppLanguageCode,
): AppLanguageCode {
  const clean = message.trim();
  if (!clean) return fallback;
  if (ARABIC_SCRIPT_RE.test(clean)) return "ar";
  if (FRENCH_HINT_RE.test(clean)) return "fr";
  return fallback;
}

/**
 * Classifies turn shape purely to balance input-token cost against capability:
 * - Pure greetings skip heavy PATH context & action catalog while still reaching Gemini normally.
 * - Any turn that might ask about PATH or request an action keeps the full action catalog so
 *   informal, Egyptian Arabic, Franco-Arabic, and mixed-language requests are never missed.
 */
export function assessConversationIntent(
  message: string,
  history: VoltChatHistoryItem[],
  hasAttachment: boolean,
): VoltIntentAssessment {
  const clean = message.trim();
  const detectedLanguageHint = detectTurnLanguageHint(clean, "en");

  const recentText = history.slice(-4).map((h) => h.content).join(" ");
  const recentHadPath = FULL_PATH_RE.test(recentText) || LIGHT_PATH_RE.test(recentText);

  if (!hasAttachment && !(history.length > 0 && recentHadPath) && PURE_CASUAL_GREETING_RE.test(clean)) {
    return {
      intent: "casual",
      contextTier: "none",
      includeActionCatalog: false,
      detectedLanguageHint,
    };
  }

  const mentionsFullPath = FULL_PATH_RE.test(clean);
  const mentionsLightPath = LIGHT_PATH_RE.test(clean);
  const mentionsActionCue = ACTION_CUE_RE.test(clean);

  // Check short recent turns so follow-ups ("do it", "yes", "add that", "make it 30 mins")
  // retain context and action catalog continuity.
  const looksLikeFollowUp = history.length > 0 && clean.split(/\s+/).length <= 10;

  if (mentionsActionCue || (looksLikeFollowUp && recentHadPath)) {
    return {
      intent: mentionsActionCue ? "action_request" : "follow_up",
      contextTier: mentionsFullPath || (looksLikeFollowUp && FULL_PATH_RE.test(recentText)) ? "full" : "light",
      includeActionCatalog: true,
      detectedLanguageHint,
    };
  }

  if (mentionsFullPath) {
    return {
      intent: "path_question",
      contextTier: "full",
      includeActionCatalog: true,
      detectedLanguageHint,
    };
  }

  if (mentionsLightPath) {
    return {
      intent: "path_question",
      contextTier: "light",
      includeActionCatalog: true,
      detectedLanguageHint,
    };
  }

  if (hasAttachment) {
    return {
      intent: "general_knowledge",
      contextTier: "light",
      includeActionCatalog: true,
      detectedLanguageHint,
    };
  }

  return {
    intent: looksLikeFollowUp ? "follow_up" : "general_knowledge",
    contextTier: recentHadPath ? "light" : "none",
    includeActionCatalog: true,
    detectedLanguageHint,
  };
}
