import { db } from './db.ts';
import type { UserRecord, UserType } from './db.ts';
import { getStudentTotalPoints } from './autoPoints.ts';
import { getNotificationPreferences } from './notifications.ts';
import { isParentApprovedForStudent, loadChildAssignments } from './parentHelpers.ts';
import type { ParentAssignmentRecord } from './parentHelpers.ts';
import { getChildClassroomStandings } from './parentRoutes.ts';
import { getStudentActivityStatus } from './presence.ts';
import { getUserSettings } from './settingsRoutes.ts';
import type { VoltMode } from './voltProvider.ts';

export const MAX_VOLT_CONTEXT_BYTES = 24 * 1024;
const MAX_TEACHER_STUDENT_ROWS_PER_SCOPE = 25;
const MAX_TEACHER_STUDENT_ROWS_TOTAL = 120;

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clip(raw: string | null | undefined, max = 140): string {
  if (!raw) return '';
  const collapsed = String(raw).replace(/\s+/g, ' ').trim();
  return collapsed.length > max ? `${collapsed.slice(0, max - 1)}…` : collapsed;
}

function getLocalDateKey(nowMs: number, tzOffsetMinutes: number): string {
  const shifted = new Date(nowMs - tzOffsetMinutes * 60_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shiftDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate(),
  ).padStart(2, '0')}`;
}

function normalizeText(raw: string): string {
  return String(raw || '').toLowerCase().trim();
}

const ARABIC_DIACRITICS_RE = /[\u064B-\u065F\u0670\u0640]/gu;
const ARABIC_LETTER_RE = /[\u0600-\u06FF]/u;
const ARABIC_PREFIXES = ['وال', 'فال', 'بال', 'كال', 'لل', 'ال', 'و', 'ف', 'ب', 'ل'];

function normalizeKeywordText(raw: string): string {
  return String(raw || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(ARABIC_DIACRITICS_RE, '')
    .replace(/[أإآ]/gu, 'ا')
    .trim();
}

function tokenizeKeywordText(raw: string): string[] {
  return normalizeKeywordText(raw)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 0);
}

function tokenMatchesKeywordToken(token: string, kwToken: string): boolean {
  if (token === kwToken) return true;
  // Allow standard Arabic definite-article and clitic prefixes on tokens >= 3 chars
  // so e.g. "والتسليمات" matches "تسليمات" without letting 2-letter "صف" match "وصف".
  if (kwToken.length >= 3 && ARABIC_LETTER_RE.test(kwToken) && token.endsWith(kwToken)) {
    const prefix = token.slice(0, token.length - kwToken.length);
    if (ARABIC_PREFIXES.includes(prefix)) return true;
  }
  return false;
}

function matchesAnyKeyword(text: string, keywords: string[]): boolean {
  if (!text) return false;
  const msgTokens = tokenizeKeywordText(text);
  if (msgTokens.length === 0) return false;
  const msgTokenSet = new Set(msgTokens);

  for (const rawKw of keywords) {
    const kwTokens = tokenizeKeywordText(rawKw);
    if (kwTokens.length === 0) continue;

    if (kwTokens.length === 1) {
      const kwToken = kwTokens[0];
      if (msgTokenSet.has(kwToken)) return true;
      if (kwToken.length >= 3 && ARABIC_LETTER_RE.test(kwToken)) {
        for (const t of msgTokens) {
          if (tokenMatchesKeywordToken(t, kwToken)) return true;
        }
      }
      continue;
    }

    if (kwTokens.length > msgTokens.length) continue;
    for (let i = 0; i <= msgTokens.length - kwTokens.length; i += 1) {
      let ok = true;
      for (let j = 0; j < kwTokens.length; j += 1) {
        if (!tokenMatchesKeywordToken(msgTokens[i + j], kwTokens[j])) {
          ok = false;
          break;
        }
      }
      if (ok) return true;
    }
  }
  return false;
}

function looksLikeSimpleGreetingOrChitChat(message: string): boolean {
  const cleaned = normalizeText(message).replace(/[!.,?؟،:;]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return true;
  if (cleaned.length <= 45) {
    const greetingPatterns = [
      /^(hi|hello|hey|good morning|good afternoon|good evening|thanks|thank you|ok|okay|yo|sup|how are you|who are you|what can you do)(\s+volt|\s+ai volt)?$/,
      /^(مرحبا|مرحباً|اهلا|أهلا|السلام عليكم|صباح الخير|مساء الخير|شكرا|شكراً|كيف حالك|من انت)(\s+فولت)?$/,
      /^(salut|bonjour|bonsoir|merci|comment vas tu|ça va|coucou|qui es tu)(\s+volt)?$/,
    ];
    if (greetingPatterns.some((re) => re.test(cleaned))) return true;
  }
  return false;
}

const NAME_MATCH_STOPWORDS = new Set<string>([
  // English generic words
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'what', 'which', 'who', 'how', 'when',
  'where', 'why', 'are', 'was', 'were', 'has', 'have', 'had', 'not', 'but', 'all', 'any', 'can',
  'show', 'list', 'give', 'tell', 'find', 'get', 'see', 'view', 'check', 'about', 'into', 'over',
  'student', 'students', 'teacher', 'teachers', 'user', 'users', 'child', 'children', 'kid', 'kids',
  'class', 'classes', 'classroom', 'classrooms', 'grade', 'grades', 'graded', 'mark', 'marks',
  'marked', 'marking', 'exam', 'exams', 'test', 'tests', 'quiz', 'quizzes', 'homework',
  'assignment', 'assignments', 'submission', 'submissions', 'submitted', 'report', 'reports',
  'summary', 'overview', 'provisional', 'released', 'unreleased', 'pending', 'review', 'score',
  'scores', 'result', 'results', 'average', 'feedback', 'activity', 'work', 'lab', 'plan', 'plans',
  'study', 'studying', 'topic', 'topics', 'new', 'old', 'top', 'low', 'high', 'best', 'worst',
  'late', 'missing', 'overdue', 'final', 'midterm', 'unit', 'part', 'number', 'page', 'question',
  'questions', 'one', 'two', 'three', 'name', 'names', 'status', 'count', 'counts', 'update',
  'updates', 'announcement', 'announcements', 'deadline', 'deadlines', 'upcoming', 'due',
  // Arabic generic words
  'طالب', 'طلاب', 'الطلاب', 'معلم', 'فصل', 'صف', 'درجة', 'درجات', 'علامة', 'علامات', 'واجب',
  'واجبات', 'امتحان', 'امتحانات', 'اختبار', 'مراجعة', 'نتيجة', 'نتائج', 'تقرير', 'خطة', 'نشاط',
  'اعلان', 'إعلان', 'تحديث', 'موعد', 'مواعيد', 'ملخص', 'قائمة', 'عرض',
  // French generic words
  'eleve', 'élève', 'eleves', 'élèves', 'etudiant', 'étudiant', 'etudiants', 'étudiants',
  'classe', 'classes', 'professeur', 'note', 'notes', 'devoir', 'devoirs', 'examen', 'examens',
  'resultat', 'résultat', 'resultats', 'résultats', 'rapport', 'plan', 'groupe', 'enfant',
  'enfants', 'soumission', 'soumissions', 'correction', 'provisoire', 'attente', 'activite',
  'activité', 'annonce', 'annonces', 'liste', 'voir', 'tous', 'les', 'des', 'pour', 'avec',
]);

function tokenizeNormalized(raw: string): string[] {
  return normalizeText(raw)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 0);
}

function hasTokenSequence(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  for (let i = 0; i <= haystack.length - needle.length; i += 1) {
    let ok = true;
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

function matchNameAgainstTokens(
  msgTokens: string[],
  msgTokenSet: Set<string>,
  rawMsg: string,
  candidateName: string | null | undefined,
  opts?: { allowExactUsername?: boolean; isUsername?: boolean },
): 'full' | 'part' | null {
  if (!candidateName || msgTokens.length === 0) return null;
  const candidateNorm = normalizeText(candidateName);
  if (candidateNorm.length < 3) return null;

  if (opts?.isUsername) {
    if (!opts.allowExactUsername) return null;
    if (NAME_MATCH_STOPWORDS.has(candidateNorm) || /^\d+$/.test(candidateNorm)) return null;
    // Match exact username bounded by non-word/non-underscore chars
    const escaped = candidateNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|[^\\p{L}\\p{N}_])${escaped}($|[^\\p{L}\\p{N}_])`, 'u');
    return re.test(rawMsg) ? 'full' : null;
  }

  const parts = tokenizeNormalized(candidateName);
  if (parts.length === 0) return null;

  // Full multi-word or single-word name match (must NOT be a generic stopword/number)
  const hasMeaningfulPart = parts.some((p) => p.length >= 3 && !NAME_MATCH_STOPWORDS.has(p) && !/^\d+$/.test(p));
  if (!hasMeaningfulPart) return null;

  if (hasTokenSequence(msgTokens, parts)) {
    return 'full';
  }

  // Individual name token match (only meaningful non-stopword, non-numeric tokens >= 3 chars)
  const matchedPart = parts.some(
    (p) => p.length >= 3 && !NAME_MATCH_STOPWORDS.has(p) && !/^\d+$/.test(p) && msgTokenSet.has(p),
  );
  return matchedPart ? 'part' : null;
}

function nameMatchesMessage(normalizedMsg: string, name: string | null | undefined): boolean {
  const msgTokens = tokenizeNormalized(normalizedMsg);
  const msgTokenSet = new Set(msgTokens);
  return matchNameAgainstTokens(msgTokens, msgTokenSet, normalizedMsg, name) !== null;
}

const TEACHER_DETAIL_KEYWORDS = [
  'student', 'students', 'submission', 'submissions', 'submitted', 'submit', 'grade', 'grades',
  'graded', 'mark', 'marks', 'marking', 'marked', 'score', 'scores', 'average', 'averages',
  'breakdown', 'provisional', 'released', 'unreleased', 'pending', 'review', 'missing', 'overdue',
  'late submission', 'late submissions', 'late homework', 'late assignment', 'late assignments',
  'late work', 'submitted late', 'turned in late', 'who is late', 'who was late',
  'who missed', 'who submitted', 'who failed', 'report', 'reports', 'feedback', 'missed',
  'struggling', 'failing', 'smartmark', 'exam', 'exams', 'quiz', 'quizzes', 'homework',
  'assignment', 'assignments', 'perform', 'performing', 'performance', 'progress', 'result',
  'results', 'class', 'classes', 'classroom', 'classrooms',
  'top student', 'top students', 'top score', 'top scores', 'top performer', 'top performers',
  'best student', 'best students', 'best score', 'best scores',
  'worst score', 'worst performer', 'worst performing',
  'low grade', 'low grades', 'low mark', 'low marks', 'low score', 'low scores', 'low average',
  'low performance', 'below threshold', 'below average', 'below passing',
  'weak student', 'weak students', 'weak area', 'weak areas', 'weak topic', 'weak topics', 'weakest',
  // Arabic
  'طالب', 'طلاب', 'الطلاب', 'تسليم', 'تسليمات', 'درجة', 'درجات', 'علامة', 'علامات', 'تصحيح',
  'تقييم', 'مراجعة', 'معلق', 'معلقة', 'متأخر', 'متأخرة', 'ناقص', 'مؤقت', 'مؤقتة', 'معتمد',
  'معتمدة', 'منشور', 'امتحان', 'امتحانات', 'اختبار', 'اختبارات', 'واجب', 'واجبات', 'نتيجة', 'نتائج',
  'معدل الفصل', 'معدل الصف', 'المعدل العام', 'معدل الطلاب', 'معدل الدرجات', 'معدل الأداء',
  'معدل الامتحان', 'معدل الواجب', 'متوسط الدرجات', 'متوسط الفصل', 'أداء', 'اداء', 'ملاحظات',
  'سمارتمارك', 'فصل', 'صف', 'الصف', 'بصف', 'للصف',
  'تقرير', 'تقارير', 'تقدم', 'الأضعف', 'اضعف',
  // French
  'élève', 'eleve', 'élèves', 'eleves', 'étudiant', 'etudiant', 'étudiants', 'etudiants',
  'soumission', 'soumissions', 'rendu', 'rendus', 'note', 'notes', 'noter', 'notation',
  'correction', 'corrigé', 'corrige', 'corrigés', 'corriges', 'provisoire', 'provisoires',
  'publié', 'publie', 'publiés', 'publies', 'en attente', 'retard', 'retards',
  'manquant', 'manquants', 'manquante', 'manquantes', 'examen', 'examens', 'devoir', 'devoirs',
  'résultat', 'resultat', 'résultats', 'resultats', 'moyenne', 'moyennes', 'performance',
  'performances', 'retour', 'retours', 'commentaire', 'commentaires', 'classe', 'classes',
  'progrès', 'progres', 'rapport', 'smartmark',
];

const TEACHER_ACTIVITY_KEYWORDS = [
  'activity', 'announcement', 'announcements', 'update', 'updates', 'joined',
  'deadline', 'deadlines', 'upcoming', 'due', 'schedule', 'overview', 'summary',
  'what is happening', 'recent activity', 'recent submissions', 'latest activity',
  'latest submissions', 'class status', 'classroom status', 'due today', 'due this week',
  'assignments this week', 'deadlines this week',
  // Arabic
  'نشاط', 'أنشطة', 'انشطة', 'إعلان', 'اعلان', 'إعلانات', 'اعلانات', 'تحديث', 'تحديثات',
  'موعد', 'مواعيد', 'موعد نهائي', 'مواعيد نهائية', 'امتحان قادم', 'امتحانات قادمة',
  'اختبار قادم', 'اختبارات قادمة', 'واجب قادم', 'واجبات قادمة', 'موعد قادم', 'مواعيد قادمة',
  'ملخص', 'نظرة عامة', 'انضم', 'انضموا', 'نشاط حديث', 'تسليمات حديثة', 'مهام قادمة',
  // French
  'activité', 'activite', 'activités', 'activites', 'annonce', 'annonces',
  'mise à jour', 'mise a jour', 'mises à jour', 'mises a jour',
  'échéance', 'echeance', 'échéances', 'echeances', 'date limite', 'dates limites',
  'résumé', 'resume', 'aperçu', 'apercu', 'rejoint',
  'activité récente', 'activite recente', 'soumissions récentes', 'soumissions recentes',
  'devoirs à venir', 'devoirs a venir', 'prochaine échéance', 'prochaine echeance',
  'prochaines échéances', 'prochaines echeances', 'prochain examen', 'prochains examens',
  'prochain devoir', 'prochains devoirs',
];

const TEACHER_QUESTION_STATS_KEYWORDS = [
  'missed', 'miss rate', 'hardest', 'smartmark', 'breakdown', 'flagged',
  'manual review', 'pending review', 'error rate', 'mistake rate',
  'which question', 'which questions', 'question stats', 'question statistics',
  'question breakdown', 'question analysis', 'question performance', 'question results',
  'hardest question', 'hardest questions', 'most difficult', 'difficult question',
  'difficult questions', 'missed question', 'missed questions', 'most missed',
  'worst question', 'flagged question', 'flagged questions', 'weak question', 'weak questions',
  'weak topic', 'weak topics', 'weak area', 'weak areas', 'topic breakdown', 'topic stats',
  'common mistake', 'common mistakes', 'common error', 'common errors',
  'student mistakes', 'student errors', 'lowest scoring question',
  // Arabic
  'سمارتمارك', 'مراجعة يدوية', 'مراجعة معلقة', 'تحليل الأسئلة', 'تحليل الاسئلة',
  'إحصائيات الأسئلة', 'احصائيات الاسئلة', 'أي سؤال', 'اي سؤال', 'أكثر سؤال', 'اكثر سؤال',
  'أصعب سؤال', 'اصعب سؤال', 'أصعب الأسئلة', 'اصعب الاسئلة', 'السؤال الصعب',
  'أسئلة صعبة', 'اسئلة صعبة', 'أخطاء الطلاب', 'اخطاء الطلاب', 'مواضيع ضعيفة', 'موضوعات ضعيفة',
  // French
  'smartmark', 'raté', 'ratée', 'ratés', 'ratées',
  'statistiques des questions', 'analyse des questions', 'quelle question', 'quelles questions',
  'question difficile', 'questions difficiles', 'question ratée', 'questions ratées',
  'plus difficile', 'erreurs fréquentes', 'erreurs frequentes',
  'révision manuelle', 'revision manuelle',
];

const PARENT_ACADEMIC_KEYWORDS = [
  'how is my child', 'how is my son', 'how is my daughter', 'how is my kid',
  'how are my kids', 'how are my children', 'how is he doing', 'how is she doing',
  'how are they doing', 'doing in school', 'doing in class', 'doing in exams',
  'progress', 'grade', 'grades', 'mark', 'marks', 'score', 'scores', 'result', 'results',
  'average', 'averages', 'subjects', 'subject average', 'subject averages', 'subject grade',
  'subject grades', 'weak subject', 'weak subjects', 'weakest subject', 'strong subject',
  'strongest subject', 'best subject', 'worst subject', 'performance', 'performing',
  'low grade', 'low grades', 'low mark', 'low marks', 'low score', 'low scores',
  'low alert', 'low alerts', 'low performance', 'low average', 'alert', 'alerts',
  'weak area', 'weak areas', 'weak topic', 'weak topics', 'weakness', 'weaknesses', 'strengths',
  'needs improvement', 'need to improve', 'improve grades', 'improve score', 'improve scores',
  'struggling', 'rank', 'ranking', 'standing', 'standings', 'leaderboard', 'achievement',
  'achievements', 'path points', 'total points', 'earned points', 'bonus points', 'how many points',
  'feedback', 'teacher', 'teacher comment', 'teacher comments', 'comments', 'smartmark',
  'exam', 'exams', 'test', 'tests', 'quiz', 'quizzes', 'homework', 'assignment', 'assignments',
  'deadline', 'deadlines', 'due', 'upcoming', 'overdue',
  'late submission', 'late submissions', 'late homework', 'late assignment', 'late assignments',
  'late work', 'submitted late', 'turned in late', 'missing', 'pending', 'review',
  'report', 'reports', 'summary', 'child', 'children', 'my son', 'our son', 'my daughter',
  'our daughter', 'kid', 'kids', 'study', 'studying', 'study plan', 'study plans',
  'revision plan', 'learning plan', 'study topic', 'study topics', 'revision topic',
  'focus session', 'focus sessions', 'focus time', 'focus minutes', 'focus hours', 'study focus',
  'study session', 'study sessions', 'study hours', 'study minutes', 'planner', 'streak',
  'daily charge', 'planner charge', 'path charge', 'study habit', 'study habits',
  // Arabic
  'ابني', 'ابنتي', 'طفلي', 'أطفالي', 'اطفالي', 'أبنائي', 'ابنائي', 'أولادي', 'اولادي',
  'ولدي', 'بنتي', 'كيف حال ابني', 'كيف حال ابنتي', 'كيف حال طفلي', 'كيف حال اطفالي',
  'كيف حال ولدي', 'كيف حال بنتي', 'مستوى', 'أداء', 'اداء', 'تقدم', 'درجة', 'درجات',
  'علامة', 'علامات', 'نتيجة', 'نتائج', 'معدل ابني', 'معدل ابنتي', 'معدل طفلي', 'المعدل العام',
  'معدل الدرجات', 'معدل المادة', 'معدل المواد', 'متوسط الدرجات', 'درجة المادة', 'درجات المادة',
  'مادة دراسية', 'المواد الدراسية', 'مواد دراسية', 'نتائج المواد', 'متوسط المواد',
  'نقاط القوة', 'نقاط الضعف', 'ضعيف في', 'ضعف في', 'مواد ضعيفة',
  'تنبيه', 'تنبيهات', 'درجة منخفضة', 'درجات منخفضة', 'علامة منخفضة', 'علامات منخفضة',
  'نتيجة منخفضة', 'نتائج منخفضة', 'معدل منخفض', 'أداء منخفض', 'تنبيه منخفض',
  'ترتيب', 'نقاط باث', 'مجموع النقاط', 'نقاط الطالب', 'إنجاز', 'انجاز', 'إنجازات', 'انجازات',
  'ملاحظات', 'تعليق المعلم', 'معلم', 'المعلم', 'امتحان', 'امتحانات', 'اختبار', 'اختبارات',
  'واجب', 'واجبات', 'موعد', 'مواعيد', 'موعد نهائي', 'مواعيد نهائية',
  'امتحان قادم', 'امتحانات قادمة', 'اختبار قادم', 'اختبارات قادمة', 'واجب قادم', 'واجبات قادمة',
  'موعد قادم', 'مواعيد قادمة', 'متأخر', 'متأخرة', 'مراجعة', 'معلق', 'معلقة',
  'دراسة', 'مذاكرة', 'خطة دراسة', 'خطة الدراسة', 'خطة مذاكرة', 'خطة المذاكرة',
  'خطة مراجعة', 'خطة المراجعة', 'خطط دراسية', 'موضوعات الدراسة', 'مواضيع الدراسة',
  'مواضيع المراجعة', 'جلسة تركيز', 'جلسات تركيز', 'جلسات التركيز', 'وقت التركيز',
  'جلسة دراسة', 'جلسات الدراسة', 'جلسة مذاكرة', 'ساعات الدراسة', 'ساعات المذاكرة',
  'مخطط', 'سمارتمارك', 'تقرير', 'تقارير',
  // French
  'enfant', 'enfants', 'fils', 'fille', 'comment va mon enfant', 'comment va ma fille',
  'comment va mon fils', 'comment vont mes enfants', 'comment avance',
  'progrès', 'progres', 'note', 'notes', 'résultat', 'resultat', 'résultats', 'resultats',
  'moyenne', 'moyennes', 'matières', 'matieres', 'matière scolaire', 'matiere scolaire',
  'matières scolaires', 'matieres scolaires', 'moyenne par matière', 'moyenne par matiere',
  'notes par matière', 'notes par matiere', 'matière faible', 'matiere faible',
  'meilleure matière', 'meilleure matiere', 'point faible', 'points faibles', 'notes faibles',
  'performance', 'performances', 'alerte', 'alertes', 'classement', 'points path',
  'total de points', 'réussite', 'reussite', 'retour', 'retours', 'commentaire', 'commentaires',
  'professeur', 'examen', 'examens', 'devoir', 'devoirs', 'échéance', 'echeance',
  'échéances', 'echeances', 'date limite', 'dates limites',
  'prochain examen', 'prochains examens', 'prochain devoir', 'prochains devoirs',
  'prochaine échéance', 'prochaine echeance', 'prochaines échéances', 'prochaines echeances',
  'retard', 'retards', 'en attente', 'étude', 'etude', 'études', 'etudes',
  'plan d étude', 'plan d etude', 'plan de révision', 'plan de revision', 'planning',
  'sujets d étude', 'sujets d etude', 'session de concentration', 'sessions de concentration',
  'temps de concentration', 'session d étude', 'session d etude', 'heures d étude',
  'heures d etude', 'agenda', 'rapport', 'smartmark',
];

const PARENT_EXAM_KEYWORDS = [
  'exam', 'exams', 'test', 'tests', 'quiz', 'quizzes', 'upcoming', 'schedule', 'deadline',
  'deadlines', 'due', 'upcoming exam', 'upcoming exams', 'exam schedule', 'next exam',
  // Arabic
  'امتحان', 'امتحانات', 'اختبار', 'اختبارات', 'موعد', 'مواعيد', 'موعد نهائي', 'مواعيد نهائية',
  'امتحان قادم', 'امتحانات قادمة', 'اختبار قادم', 'اختبارات قادمة', 'جدول الامتحانات',
  // French
  'examen', 'examens', 'échéance', 'echeance', 'échéances', 'echeances',
  'prochain examen', 'prochains examens', 'prochaine échéance', 'prochaine echeance',
  'date limite', 'dates limites', 'calendrier des examens',
];

const PARENT_FEEDBACK_KEYWORDS = [
  'feedback', 'teacher comment', 'teacher comments', 'comments', 'missed question',
  'missed questions', 'mistake', 'mistakes', 'smartmark', 'mark details', 'grade details',
  'result details', 'exam details', 'feedback details', 'assignment details', 'breakdown',
  'mark', 'marks', 'result', 'results', 'score', 'scores', 'exam', 'exams',
  // Arabic
  'ملاحظات', 'تعليق', 'تعليقات', 'تعليق المعلم', 'تفاصيل الدرجة', 'تفاصيل النتيجة',
  'تفاصيل الامتحان', 'تفاصيل الملاحظات', 'سمارتمارك', 'نتيجة', 'نتائج', 'درجة', 'درجات',
  'علامة', 'علامات', 'أخطاء الطلاب', 'اخطاء الطلاب',
  // French
  'retour', 'retours', 'commentaire', 'commentaires', 'détails de la note', 'details de la note',
  'détails du résultat', 'details du resultat', 'détails des résultats', 'details des resultats',
  'détails de l examen', 'details de l examen', 'résultat', 'resultat', 'résultats', 'resultats',
  'note', 'notes', 'smartmark', 'erreurs fréquentes', 'erreurs frequentes',
];

const PARENT_STUDY_KEYWORDS = [
  'study', 'studying', 'study plan', 'study plans', 'revision plan', 'learning plan',
  'study topic', 'study topics', 'revision topic', 'focus session', 'focus sessions',
  'focus time', 'focus minutes', 'focus hours', 'study focus', 'study hours', 'study minutes',
  'study session', 'study sessions', 'planner', 'study habit', 'study habits',
  'daily charge', 'planner charge', 'path charge', 'progress',
  // Arabic
  'دراسة', 'مذاكرة', 'خطة دراسة', 'خطة الدراسة', 'خطة مذاكرة', 'خطة المذاكرة',
  'خطة مراجعة', 'خطة المراجعة', 'خطط دراسية', 'مواضيع الدراسة', 'موضوعات الدراسة',
  'مواضيع المراجعة', 'جلسة تركيز', 'جلسات تركيز', 'جلسات التركيز', 'وقت التركيز',
  'دقائق التركيز', 'ساعات التركيز', 'ساعات الدراسة', 'ساعات المذاكرة',
  'جلسة دراسة', 'جلسات الدراسة', 'جلسة مذاكرة', 'مخطط', 'تقدم',
  // French
  'étude', 'etude', 'études', 'etudes', 'plan d étude', 'plan d etude',
  'plan de révision', 'plan de revision', 'planning', 'sujets d étude', 'sujets d etude',
  'session de concentration', 'sessions de concentration', 'temps de concentration',
  'session d étude', 'session d etude', 'heures d étude', 'heures d etude',
  'heures de concentration', 'agenda', 'progrès', 'progres',
];

export function getUserSettingsContext(userId: string, role: UserType): Record<string, unknown> {
  const settings = getUserSettings(userId, role);
  const notifPrefs = getNotificationPreferences(userId);
  return {
    language: settings.language,
    themeMode: settings.themeMode,
    appearanceContrast: settings.appearanceContrast,
    appearanceDensity: settings.appearanceDensity,
    appearanceMotion: settings.appearanceMotion,
    plannerWeekStart: settings.plannerWeekStart,
    plannerRemindersEnabled: settings.plannerRemindersEnabled,
    plannerUpcomingTaskRemindersEnabled: settings.plannerUpcomingTaskRemindersEnabled,
    plannerDailyNotificationEnabled: settings.plannerDailyNotificationEnabled,
    plannerReminderHour: settings.plannerReminderHour,
    plannerShowCompleted: settings.plannerShowCompleted,
    plannerCompactView: settings.plannerCompactView,
    focusSoundEnabled: settings.focusSoundEnabled,
    focusBreakRemindersEnabled: settings.focusBreakRemindersEnabled,
    focusVibrationEnabled: settings.focusVibrationEnabled,
    soundEnabled: settings.soundEnabled,
    soundVolume: settings.soundVolume,
    quietHoursEnabled: notifPrefs.quietHoursEnabled,
    quietHoursStart: notifPrefs.quietHoursStart,
    quietHoursEnd: notifPrefs.quietHoursEnd,
    pushEnabled: notifPrefs.pushEnabled,
    roleNotifPrefs: settings.roleNotifPrefs,
  };
}

export function getProfileProgressContext(user: UserRecord, role: UserType): Record<string, unknown> {
  const base: Record<string, unknown> = {
    displayName: user.display_name || user.username,
    username: user.username,
    role,
    score: typeof user.score === 'number' ? user.score : null,
  };

  if (role === 'student') {
    const totalPathPoints = getStudentTotalPoints(user.id);
    const focusStats = db
      .prepare(
        `SELECT COUNT(*) AS total_sessions,
                COALESCE(SUM(actual_focus_seconds), 0) AS total_focus_seconds,
                SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_sessions
         FROM study_focus_sessions
         WHERE user_id = ?`,
      )
      .get(user.id) as {
      total_sessions: number;
      total_focus_seconds: number;
      completed_sessions: number | null;
    };

    const achievements = db
      .prepare(
        `SELECT title_en, category, unlocked_at
         FROM user_achievements
         WHERE user_id = ?
         ORDER BY unlocked_at DESC
         LIMIT 6`,
      )
      .all(user.id) as Array<{ title_en: string; category: string; unlocked_at: string }>;

    const unreadNotifs = db
      .prepare('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND is_read = 0')
      .get(user.id) as { c: number };

    base.totalPathPoints = totalPathPoints;
    base.focusSessionsTotal = Number(focusStats.total_sessions || 0);
    base.focusSessionsCompleted = Number(focusStats.completed_sessions || 0);
    base.totalFocusMinutes = Math.round(Number(focusStats.total_focus_seconds || 0) / 60);
    base.recentAchievements = achievements.map((a) => ({
      title: a.title_en,
      category: a.category,
      unlockedAt: a.unlocked_at,
    }));
    base.unreadNotifications = Number(unreadNotifs.c || 0);
  } else {
    const unreadNotifs = db
      .prepare('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND is_read = 0')
      .get(user.id) as { c: number };
    base.unreadNotifications = Number(unreadNotifs.c || 0);
  }

  return base;
}

export function getAuthorizedClassroomsContext(userId: string, role: UserType): Record<string, unknown> {
  if (role === 'parent') {
    return { classrooms: [] };
  }

  if (role === 'teacher') {
    return getTeacherClassroomsContext(userId, '', 0);
  }

  const classrooms = db
    .prepare(
      `SELECT c.id, c.name, c.subject, c.description, c.allow_student_messages,
              c.allow_student_attachments, cm.role AS member_role,
              (SELECT COUNT(*) FROM classroom_members m2 WHERE m2.classroom_id = c.id AND m2.role = 'student') AS student_count
       FROM classroom_members cm
       JOIN classrooms c ON c.id = cm.classroom_id
       WHERE cm.user_id = ? AND cm.role = 'student'
       ORDER BY c.updated_at DESC
       LIMIT 12`,
    )
    .all(userId) as Array<{
    id: string;
    name: string;
    subject: string | null;
    description: string | null;
    allow_student_messages: number;
    allow_student_attachments: number;
    member_role: 'teacher' | 'student';
    student_count: number;
  }>;

  const list = classrooms.map((cls) => {
    const teachers = db
      .prepare(
        `SELECT u.display_name, u.username
         FROM classroom_members cm
         JOIN users u ON u.id = cm.user_id
         WHERE cm.classroom_id = ? AND cm.role = 'teacher'
         LIMIT 5`,
      )
      .all(cls.id) as Array<{ display_name: string | null; username: string }>;

    const announcements = db
      .prepare(
        `SELECT body, is_pinned, created_at
         FROM classroom_messages
         WHERE classroom_id = ? AND is_announcement = 1
         ORDER BY created_at DESC
         LIMIT 4`,
      )
      .all(cls.id) as Array<{ body: string; is_pinned: number; created_at: string }>;

    const homework = db
      .prepare(
        `SELECT h.id, h.title, h.due_at, h.max_marks,
                hs.status AS my_status, hs.marks_awarded AS my_marks
         FROM homework_assignments h
         LEFT JOIN homework_submissions hs
           ON hs.assignment_id = h.id AND hs.student_id = ?
         WHERE h.classroom_id = ?
         ORDER BY COALESCE(h.due_at, h.created_at) DESC
         LIMIT 6`,
      )
      .all(userId, cls.id) as Array<{
      id: string;
      title: string;
      due_at: string | null;
      max_marks: number | null;
      my_status: string | null;
      my_marks: number | null;
    }>;

    const exams = db
      .prepare(
        `SELECT e.id, e.title, e.subject, e.total_marks, e.starts_at, e.ends_at, e.results_released,
                es.status AS my_status, es.total_marks_awarded AS my_marks
         FROM exams e
         LEFT JOIN exam_submissions es
           ON es.exam_id = e.id AND es.student_id = ?
         WHERE e.classroom_id = ?
         ORDER BY COALESCE(e.starts_at, e.created_at) DESC
         LIMIT 5`,
      )
      .all(userId, cls.id) as Array<{
      id: string;
      title: string;
      subject: string | null;
      total_marks: number;
      starts_at: string | null;
      ends_at: string | null;
      results_released: number;
      my_status: string | null;
      my_marks: number | null;
    }>;

    const smartMark = db
      .prepare(
        `SELECT sa.id, sa.title, sa.assignment_type, sa.due_at, sa.total_marks,
                (SELECT COUNT(*) FROM smartmark_files sf WHERE sf.assignment_id = sa.id) AS file_count
         FROM smartmark_assignments sa
         WHERE sa.classroom_id = ?
         ORDER BY sa.created_at DESC
         LIMIT 5`,
      )
      .all(cls.id) as Array<{
      id: string;
      title: string;
      assignment_type: string;
      due_at: string | null;
      total_marks: number;
      file_count: number;
    }>;

    return {
      id: cls.id,
      name: cls.name,
      subject: cls.subject,
      description: clip(cls.description, 120),
      myRole: cls.member_role,
      studentCount: Number(cls.student_count || 0),
      allowStudentMessages: cls.allow_student_messages === 1,
      allowStudentAttachments: cls.allow_student_attachments === 1,
      teachers: teachers.map((t) => t.display_name || t.username),
      recentAnnouncements: announcements.map((a) => ({
        body: clip(a.body, 140),
        pinned: a.is_pinned === 1,
        createdAt: a.created_at,
      })),
      homework: homework.map((h) => ({
        id: h.id,
        title: h.title,
        dueAt: h.due_at,
        maxMarks: h.max_marks,
        myStatus: h.my_status || 'not_submitted',
        myMarks: h.my_marks,
      })),
      exams: exams.map((e) => ({
        id: e.id,
        title: e.title,
        subject: e.subject,
        totalMarks: e.total_marks,
        startsAt: e.starts_at,
        endsAt: e.ends_at,
        resultsReleased: e.results_released === 1,
        myStatus: e.my_status || 'not_submitted',
        myMarks: e.results_released === 1 ? e.my_marks : null,
      })),
      smartMarkAssignments: smartMark.map((sa) => ({
        id: sa.id,
        title: sa.title,
        type: sa.assignment_type,
        dueAt: sa.due_at,
        totalMarks: sa.total_marks,
        fileCount: Number(sa.file_count || 0),
      })),
    };
  });

  return { classrooms: list };
}

interface TeacherStudentDetailRow {
  classroomName: string;
  assignmentKind: 'homework' | 'exam' | 'smartmark';
  assignmentTitle: string;
  studentName: string;
  status: string;
  isReleased: boolean;
  officialMarks: number | null;
  maxMarks: number | null;
  officialPercent: number | null;
  provisionalMarks: number | null;
  provisionalPercent: number | null;
  submittedAt: string | null;
  feedback?: string;
}

export function getTeacherClassroomsContext(
  teacherId: string,
  message: string,
  _tzOffsetMinutes: number,
): Record<string, unknown> {
  const nowMs = Date.now();
  const normalizedMsg = normalizeText(message);
  const isGreeting = looksLikeSimpleGreetingOrChitChat(message);

  // Strict authorization: ONLY classrooms where this authenticated user has cm.role = 'teacher'.
  const classrooms = db
    .prepare(
      `SELECT c.id, c.name, c.subject, c.description, c.allow_student_messages,
              c.allow_student_attachments,
              (SELECT COUNT(*) FROM classroom_members m2 WHERE m2.classroom_id = c.id AND m2.role = 'student') AS student_count
       FROM classroom_members cm
       JOIN classrooms c ON c.id = cm.classroom_id
       WHERE cm.user_id = ? AND cm.role = 'teacher'
       ORDER BY c.updated_at DESC
       LIMIT 16`,
    )
    .all(teacherId) as Array<{
    id: string;
    name: string;
    subject: string | null;
    description: string | null;
    allow_student_messages: number;
    allow_student_attachments: number;
    student_count: number;
  }>;

  if (classrooms.length === 0) {
    return {
      classrooms: [],
      teacherSummary: {
        authorizedClassroomCount: 0,
        totalStudents: 0,
        pendingReviewTotal: 0,
      },
    };
  }

  // Determine whether the message warrants individual student details, activity, breakdowns, or question stats.
  // NOTE: Name matching here is ONLY for relevance prioritization within ALREADY-authorized classrooms.
  const msgTokens = tokenizeNormalized(normalizedMsg);
  const msgTokenSet = new Set(msgTokens);
  const keywordWantsDetails = !isGreeting && matchesAnyKeyword(normalizedMsg, TEACHER_DETAIL_KEYWORDS);
  const keywordWantsActivity = !isGreeting && matchesAnyKeyword(normalizedMsg, TEACHER_ACTIVITY_KEYWORDS);
  const wantsQuestionStats =
    !isGreeting && matchesAnyKeyword(normalizedMsg, TEACHER_QUESTION_STATS_KEYWORDS);

  // Check if message mentions any authorized classroom, subject, assignment, or enrolled student.
  const classroomIds = classrooms.map((c) => c.id);
  const matchedClassroomIds = new Set<string>();
  const matchedFullStudentIds = new Set<string>();
  const matchedPartStudentIds = new Set<string>();
  const matchedFullStudentClassrooms = new Set<string>();
  const matchedPartStudentClassrooms = new Set<string>();

  for (const cls of classrooms) {
    if (
      matchNameAgainstTokens(msgTokens, msgTokenSet, normalizedMsg, cls.name) !== null ||
      matchNameAgainstTokens(msgTokens, msgTokenSet, normalizedMsg, cls.subject) !== null
    ) {
      matchedClassroomIds.add(cls.id);
    }
  }

  let anyAuthorizedNameMatched = matchedClassroomIds.size > 0;
  if (!isGreeting && msgTokens.length > 0) {
    const placeholders = classroomIds.map(() => '?').join(',');
    const enrolledStudents = db
      .prepare(
        `SELECT DISTINCT cm.classroom_id, u.id AS student_id, u.display_name, u.username
         FROM classroom_members cm
         JOIN users u ON u.id = cm.user_id
         WHERE cm.classroom_id IN (${placeholders}) AND cm.role = 'student'
         LIMIT 500`,
      )
      .all(...classroomIds) as Array<{
      classroom_id: string;
      student_id: string;
      display_name: string | null;
      username: string;
    }>;

    for (const s of enrolledStudents) {
      const displayMatch = matchNameAgainstTokens(msgTokens, msgTokenSet, normalizedMsg, s.display_name);
      const userMatch = matchNameAgainstTokens(msgTokens, msgTokenSet, normalizedMsg, s.username, {
        isUsername: true,
        allowExactUsername: true,
      });
      const kind = displayMatch === 'full' || userMatch === 'full'
        ? 'full'
        : displayMatch === 'part'
          ? 'part'
          : null;
      if (kind === 'full') {
        matchedFullStudentIds.add(s.student_id);
        matchedFullStudentClassrooms.add(s.classroom_id);
        anyAuthorizedNameMatched = true;
      } else if (kind === 'part') {
        matchedPartStudentIds.add(s.student_id);
        matchedPartStudentClassrooms.add(s.classroom_id);
        anyAuthorizedNameMatched = true;
      }
    }
  }

  // Prefer exact/full student matches when present so "Sarah Khan" never pulls in "Sarah Ahmed".
  const matchedStudentIds =
    matchedFullStudentIds.size > 0 ? matchedFullStudentIds : matchedPartStudentIds;
  const studentClassroomHints =
    matchedFullStudentIds.size > 0 ? matchedFullStudentClassrooms : matchedPartStudentClassrooms;
  for (const cid of studentClassroomHints) {
    matchedClassroomIds.add(cid);
  }

  const wantsAcademicContext =
    !isGreeting &&
    (keywordWantsDetails || keywordWantsActivity || wantsQuestionStats || anyAuthorizedNameMatched);
  const wantsActivity = wantsAcademicContext;
  const wantsStudentDetails = !isGreeting && (keywordWantsDetails || matchedStudentIds.size > 0);
  const studentIdFilterList = Array.from(matchedStudentIds);
  const studentIdPlaceholders = studentIdFilterList.map(() => '?').join(',');

  const subjectTotals = new Map<
    string,
    {
      releasedSum: number;
      releasedCount: number;
      provisionalSum: number;
      provisionalCount: number;
      pendingReviewCount: number;
    }
  >();

  let totalPendingReviews = 0;
  let totalReleasedSum = 0;
  let totalReleasedCount = 0;
  let totalProvisionalSum = 0;
  let totalProvisionalCount = 0;
  let totalUpcomingWork = 0;
  let totalOverdueWork = 0;
  let totalStudentRows = 0;
  const studentDetailsPool: TeacherStudentDetailRow[] = [];

  const getSubjectBucket = (subject: string) => {
    const key = subject.trim() || 'General';
    let b = subjectTotals.get(key);
    if (!b) {
      b = {
        releasedSum: 0,
        releasedCount: 0,
        provisionalSum: 0,
        provisionalCount: 0,
        pendingReviewCount: 0,
      };
      subjectTotals.set(key, b);
    }
    return b;
  };

  const list = classrooms.map((cls) => {
    const subjectLabel = cls.subject?.trim() || cls.name;
    const studentCount = Number(cls.student_count || 0);
    const clsMatchesQuery = matchedClassroomIds.has(cls.id);
    const subjectBucket = getSubjectBucket(subjectLabel);

    const announcements = wantsActivity
      ? (db
          .prepare(
            `SELECT body, is_pinned, created_at
             FROM classroom_messages
             WHERE classroom_id = ? AND is_announcement = 1
             ORDER BY created_at DESC
             LIMIT 4`,
          )
          .all(cls.id) as Array<{ body: string; is_pinned: number; created_at: string }>)
      : [];

    // 1. Homework assignments + submission aggregates
    const hwRows = db
      .prepare(
        `SELECT h.id, h.title, h.due_at, h.max_marks, h.created_at,
                SUM(CASE WHEN hs.status = 'in_progress' THEN 1 ELSE 0 END) AS in_progress_count,
                SUM(CASE WHEN hs.status = 'submitted' THEN 1 ELSE 0 END) AS submitted_count,
                SUM(CASE WHEN hs.status = 'under_review' THEN 1 ELSE 0 END) AS under_review_count,
                SUM(CASE WHEN hs.status = 'marked' THEN 1 ELSE 0 END) AS marked_count,
                COUNT(hs.id) AS total_rows,
                AVG(CASE WHEN hs.status = 'marked' AND hs.marks_awarded IS NOT NULL AND h.max_marks > 0
                         THEN (hs.marks_awarded * 100.0 / h.max_marks) ELSE NULL END) AS released_avg_pct,
                SUM(CASE WHEN hs.status = 'marked' AND hs.marks_awarded IS NOT NULL AND h.max_marks > 0
                         THEN 1 ELSE 0 END) AS released_grade_count
         FROM homework_assignments h
         LEFT JOIN homework_submissions hs ON hs.assignment_id = h.id
         WHERE h.classroom_id = ?
         GROUP BY h.id
         ORDER BY COALESCE(h.due_at, h.created_at) DESC
         LIMIT 12`,
      )
      .all(cls.id) as Array<{
      id: string;
      title: string;
      due_at: string | null;
      max_marks: number | null;
      created_at: string;
      in_progress_count: number | null;
      submitted_count: number | null;
      under_review_count: number | null;
      marked_count: number | null;
      total_rows: number | null;
      released_avg_pct: number | null;
      released_grade_count: number | null;
    }>;

    // 2. Exams + submission aggregates
    const examRows = db
      .prepare(
        `SELECT e.id, e.title, e.subject, e.total_marks, e.starts_at, e.ends_at,
                e.results_released, e.created_at,
                SUM(CASE WHEN es.status = 'submitted' THEN 1 ELSE 0 END) AS submitted_count,
                SUM(CASE WHEN es.status = 'graded' THEN 1 ELSE 0 END) AS graded_count,
                COUNT(es.id) AS total_rows,
                AVG(CASE WHEN e.results_released = 1 AND es.status = 'graded' AND es.total_marks_awarded IS NOT NULL AND e.total_marks > 0
                         THEN (es.total_marks_awarded * 100.0 / e.total_marks) ELSE NULL END) AS released_avg_pct,
                SUM(CASE WHEN e.results_released = 1 AND es.status = 'graded' AND es.total_marks_awarded IS NOT NULL AND e.total_marks > 0
                         THEN 1 ELSE 0 END) AS released_grade_count,
                AVG(CASE WHEN e.results_released = 0 AND es.status = 'graded' AND es.total_marks_awarded IS NOT NULL AND e.total_marks > 0
                         THEN (es.total_marks_awarded * 100.0 / e.total_marks) ELSE NULL END) AS unreleased_avg_pct,
                SUM(CASE WHEN e.results_released = 0 AND es.status = 'graded' AND es.total_marks_awarded IS NOT NULL AND e.total_marks > 0
                         THEN 1 ELSE 0 END) AS unreleased_grade_count
         FROM exams e
         LEFT JOIN exam_submissions es ON es.exam_id = e.id
         WHERE e.classroom_id = ?
         GROUP BY e.id
         ORDER BY COALESCE(e.ends_at, e.starts_at, e.created_at) DESC
         LIMIT 10`,
      )
      .all(cls.id) as Array<{
      id: string;
      title: string;
      subject: string | null;
      total_marks: number;
      starts_at: string | null;
      ends_at: string | null;
      results_released: number;
      created_at: string;
      submitted_count: number | null;
      graded_count: number | null;
      total_rows: number | null;
      released_avg_pct: number | null;
      released_grade_count: number | null;
      unreleased_avg_pct: number | null;
      unreleased_grade_count: number | null;
    }>;

    // 3. SmartMark assignments + submission aggregates
    const smRows = db
      .prepare(
        `SELECT sa.id, sa.title, sa.assignment_type, sa.due_at, sa.total_marks, sa.created_at,
                SUM(CASE WHEN ss.status = 'auto_marked' AND ss.is_provisional = 0 THEN 1 ELSE 0 END) AS auto_released_count,
                SUM(CASE WHEN ss.status = 'teacher_reviewed' AND ss.is_provisional = 0 THEN 1 ELSE 0 END) AS reviewed_count,
                SUM(CASE WHEN ss.is_provisional = 1 OR ss.status = 'provisional' THEN 1 ELSE 0 END) AS provisional_count,
                COUNT(ss.id) AS total_rows,
                AVG(CASE WHEN ss.is_provisional = 0 AND ss.official_total_marks IS NOT NULL AND ss.max_marks > 0
                         THEN (ss.official_total_marks * 100.0 / ss.max_marks) ELSE NULL END) AS released_avg_pct,
                SUM(CASE WHEN ss.is_provisional = 0 AND ss.official_total_marks IS NOT NULL AND ss.max_marks > 0
                         THEN 1 ELSE 0 END) AS released_grade_count,
                AVG(CASE WHEN (ss.is_provisional = 1 OR ss.status = 'provisional') AND ss.auto_total_marks IS NOT NULL AND ss.max_marks > 0
                         THEN (ss.auto_total_marks * 100.0 / ss.max_marks) ELSE NULL END) AS provisional_avg_pct,
                SUM(CASE WHEN (ss.is_provisional = 1 OR ss.status = 'provisional') AND ss.auto_total_marks IS NOT NULL AND ss.max_marks > 0
                         THEN 1 ELSE 0 END) AS provisional_grade_count
         FROM smartmark_assignments sa
         LEFT JOIN smartmark_submissions ss ON ss.assignment_id = sa.id
         WHERE sa.classroom_id = ?
         GROUP BY sa.id
         ORDER BY COALESCE(sa.due_at, sa.created_at) DESC
         LIMIT 10`,
      )
      .all(cls.id) as Array<{
      id: string;
      title: string;
      assignment_type: string;
      due_at: string | null;
      total_marks: number;
      created_at: string;
      auto_released_count: number | null;
      reviewed_count: number | null;
      provisional_count: number | null;
      total_rows: number | null;
      released_avg_pct: number | null;
      released_grade_count: number | null;
      provisional_avg_pct: number | null;
      provisional_grade_count: number | null;
    }>;

    let clsPendingHw = 0;
    let clsPendingExam = 0;
    let clsPendingSm = 0;
    let clsUpcoming = 0;
    let clsOverdue = 0;
    let clsReleasedSum = 0;
    let clsReleasedCount = 0;
    let clsProvisionalSum = 0;
    let clsProvisionalCount = 0;

    const upcomingDeadlines: Array<Record<string, unknown>> = [];
    const overdueWork: Array<Record<string, unknown>> = [];
    const assignmentBreakdowns: Array<Record<string, unknown>> = [];

    for (const h of hwRows) {
      const inProg = Number(h.in_progress_count || 0);
      const sub = Number(h.submitted_count || 0);
      const underRev = Number(h.under_review_count || 0);
      const marked = Number(h.marked_count || 0);
      const pending = sub + underRev;
      const notSub = Math.max(0, studentCount - (inProg + sub + underRev + marked));
      const relCnt = Number(h.released_grade_count || 0);
      const relAvg = relCnt > 0 && h.released_avg_pct !== null ? round1(Number(h.released_avg_pct)) : null;

      clsPendingHw += pending;
      if (relAvg !== null) {
        clsReleasedSum += relAvg * relCnt;
        clsReleasedCount += relCnt;
        totalReleasedSum += relAvg * relCnt;
        totalReleasedCount += relCnt;
        subjectBucket.releasedSum += relAvg * relCnt;
        subjectBucket.releasedCount += relCnt;
      }

      const dueMs = h.due_at ? Date.parse(h.due_at) : NaN;
      if (!Number.isNaN(dueMs)) {
        if (dueMs >= nowMs) {
          clsUpcoming += 1;
          totalUpcomingWork += 1;
          upcomingDeadlines.push({
            kind: 'homework',
            title: h.title,
            dueAt: h.due_at,
            submitted: sub + underRev + marked,
            studentCount,
            pendingReview: pending,
          });
        } else if (notSub > 0 || pending > 0) {
          clsOverdue += 1;
          totalOverdueWork += 1;
          overdueWork.push({
            kind: 'homework',
            title: h.title,
            dueAt: h.due_at,
            missingCount: notSub,
            pendingReview: pending,
          });
        }
      }

      assignmentBreakdowns.push({
        kind: 'homework',
        id: h.id,
        title: h.title,
        dueAt: h.due_at,
        maxMarks: h.max_marks,
        statusCounts: {
          inProgress: inProg,
          submitted: sub,
          underReview: underRev,
          marked,
          notSubmitted: notSub,
        },
        pendingReviewCount: pending,
        releasedAvgPercent: relAvg,
        releasedGradeCount: relCnt,
      });

      // Individual homework student rows (targeted SQL filter BEFORE LIMIT 25)
      const assignmentMatched = nameMatchesMessage(normalizedMsg, h.title);
      if (
        wantsStudentDetails &&
        totalStudentRows < MAX_TEACHER_STUDENT_ROWS_TOTAL &&
        (clsMatchesQuery || assignmentMatched || matchedClassroomIds.size === 0)
      ) {
        const cap = Math.min(
          MAX_TEACHER_STUDENT_ROWS_PER_SCOPE,
          MAX_TEACHER_STUDENT_ROWS_TOTAL - totalStudentRows,
        );
        const rows = (
          studentIdFilterList.length > 0
            ? db
                .prepare(
                  `SELECT u.display_name, u.username, hs.status, hs.marks_awarded,
                          hs.feedback, hs.submitted_at
                   FROM homework_submissions hs
                   JOIN users u ON u.id = hs.student_id
                   WHERE hs.assignment_id = ? AND hs.student_id IN (${studentIdPlaceholders})
                   ORDER BY COALESCE(hs.submitted_at, '') DESC
                   LIMIT ?`,
                )
                .all(h.id, ...studentIdFilterList, cap)
            : db
                .prepare(
                  `SELECT u.display_name, u.username, hs.status, hs.marks_awarded,
                          hs.feedback, hs.submitted_at
                   FROM homework_submissions hs
                   JOIN users u ON u.id = hs.student_id
                   WHERE hs.assignment_id = ?
                   ORDER BY COALESCE(hs.submitted_at, '') DESC
                   LIMIT ?`,
                )
                .all(h.id, cap)
        ) as Array<{
          display_name: string | null;
          username: string;
          status: string;
          marks_awarded: number | null;
          feedback: string | null;
          submitted_at: string | null;
        }>;

        for (const r of rows) {
          if (totalStudentRows >= MAX_TEACHER_STUDENT_ROWS_TOTAL) break;
          const sName = r.display_name?.trim() || r.username;
          const isReleased = r.status === 'marked';
          const officialMarks =
            isReleased && typeof r.marks_awarded === 'number' ? round2(r.marks_awarded) : null;
          const maxM = typeof h.max_marks === 'number' && h.max_marks > 0 ? round2(h.max_marks) : null;
          studentDetailsPool.push({
            classroomName: cls.name,
            assignmentKind: 'homework',
            assignmentTitle: h.title,
            studentName: sName,
            status: r.status,
            isReleased,
            officialMarks,
            maxMarks: maxM,
            officialPercent:
              officialMarks !== null && maxM !== null ? round1((officialMarks / maxM) * 100) : null,
            provisionalMarks: null,
            provisionalPercent: null,
            submittedAt: r.submitted_at,
            ...(r.feedback ? { feedback: clip(r.feedback, 120) } : {}),
          });
          totalStudentRows += 1;
        }
      }
    }

    for (const e of examRows) {
      const sub = Number(e.submitted_count || 0);
      const graded = Number(e.graded_count || 0);
      const totalRows = Number(e.total_rows || 0);
      const notSub = Math.max(0, studentCount - totalRows);
      const isReleased = e.results_released === 1;
      const pending = sub + (isReleased ? 0 : graded);
      const exSubject = e.subject?.trim() || subjectLabel;
      const exBucket = getSubjectBucket(exSubject);
      const relCnt = Number(e.released_grade_count || 0);
      const relAvg = relCnt > 0 && e.released_avg_pct !== null ? round1(Number(e.released_avg_pct)) : null;
      const provCnt = Number(e.unreleased_grade_count || 0);
      const provAvg = provCnt > 0 && e.unreleased_avg_pct !== null ? round1(Number(e.unreleased_avg_pct)) : null;

      clsPendingExam += pending;
      if (relAvg !== null) {
        clsReleasedSum += relAvg * relCnt;
        clsReleasedCount += relCnt;
        totalReleasedSum += relAvg * relCnt;
        totalReleasedCount += relCnt;
        exBucket.releasedSum += relAvg * relCnt;
        exBucket.releasedCount += relCnt;
      }
      if (provAvg !== null) {
        clsProvisionalSum += provAvg * provCnt;
        clsProvisionalCount += provCnt;
        totalProvisionalSum += provAvg * provCnt;
        totalProvisionalCount += provCnt;
        exBucket.provisionalSum += provAvg * provCnt;
        exBucket.provisionalCount += provCnt;
      }

      const deadline = e.ends_at ?? e.starts_at;
      const deadlineMs = deadline ? Date.parse(deadline) : NaN;
      if (!Number.isNaN(deadlineMs)) {
        if (deadlineMs >= nowMs) {
          clsUpcoming += 1;
          totalUpcomingWork += 1;
          upcomingDeadlines.push({
            kind: 'exam',
            title: e.title,
            subject: exSubject,
            startsAt: e.starts_at,
            endsAt: e.ends_at,
            resultsReleased: isReleased,
            submitted: totalRows,
            studentCount,
          });
        } else if (notSub > 0 || pending > 0) {
          clsOverdue += 1;
          totalOverdueWork += 1;
          overdueWork.push({
            kind: 'exam',
            title: e.title,
            endsAt: e.ends_at,
            resultsReleased: isReleased,
            missingCount: notSub,
            pendingReview: pending,
          });
        }
      }

      assignmentBreakdowns.push({
        kind: 'exam',
        id: e.id,
        title: e.title,
        subject: exSubject,
        startsAt: e.starts_at,
        endsAt: e.ends_at,
        totalMarks: e.total_marks,
        resultsReleased: isReleased,
        statusCounts: {
          submitted: sub,
          graded,
          notSubmitted: notSub,
        },
        pendingReviewCount: pending,
        releasedAvgPercent: relAvg,
        releasedGradeCount: relCnt,
        provisionalAvgPercent: provAvg,
        provisionalGradeCount: provCnt,
      });

      const examMatched = nameMatchesMessage(normalizedMsg, e.title);
      if (
        wantsStudentDetails &&
        totalStudentRows < MAX_TEACHER_STUDENT_ROWS_TOTAL &&
        (clsMatchesQuery || examMatched || matchedClassroomIds.size === 0)
      ) {
        const cap = Math.min(
          MAX_TEACHER_STUDENT_ROWS_PER_SCOPE,
          MAX_TEACHER_STUDENT_ROWS_TOTAL - totalStudentRows,
        );
        const rows = (
          studentIdFilterList.length > 0
            ? db
                .prepare(
                  `SELECT u.display_name, u.username, es.status, es.total_marks_awarded,
                          es.feedback, es.submitted_at
                   FROM exam_submissions es
                   JOIN users u ON u.id = es.student_id
                   WHERE es.exam_id = ? AND es.student_id IN (${studentIdPlaceholders})
                   ORDER BY COALESCE(es.submitted_at, '') DESC
                   LIMIT ?`,
                )
                .all(e.id, ...studentIdFilterList, cap)
            : db
                .prepare(
                  `SELECT u.display_name, u.username, es.status, es.total_marks_awarded,
                          es.feedback, es.submitted_at
                   FROM exam_submissions es
                   JOIN users u ON u.id = es.student_id
                   WHERE es.exam_id = ?
                   ORDER BY COALESCE(es.submitted_at, '') DESC
                   LIMIT ?`,
                )
                .all(e.id, cap)
        ) as Array<{
          display_name: string | null;
          username: string;
          status: string;
          total_marks_awarded: number | null;
          feedback: string | null;
          submitted_at: string | null;
        }>;

        for (const r of rows) {
          if (totalStudentRows >= MAX_TEACHER_STUDENT_ROWS_TOTAL) break;
          const sName = r.display_name?.trim() || r.username;
          const rowReleased = isReleased && r.status === 'graded' && r.total_marks_awarded !== null;
          const maxM = typeof e.total_marks === 'number' && e.total_marks > 0 ? round2(e.total_marks) : null;
          const marksNum = typeof r.total_marks_awarded === 'number' ? round2(r.total_marks_awarded) : null;
          const pct = marksNum !== null && maxM !== null ? round1((marksNum / maxM) * 100) : null;
          studentDetailsPool.push({
            classroomName: cls.name,
            assignmentKind: 'exam',
            assignmentTitle: e.title,
            studentName: sName,
            status: rowReleased ? 'released' : r.status === 'graded' ? 'graded_unreleased' : r.status,
            isReleased: rowReleased,
            officialMarks: rowReleased ? marksNum : null,
            maxMarks: maxM,
            officialPercent: rowReleased ? pct : null,
            provisionalMarks: !rowReleased ? marksNum : null,
            provisionalPercent: !rowReleased ? pct : null,
            submittedAt: r.submitted_at,
            ...(r.feedback ? { feedback: clip(r.feedback, 120) } : {}),
          });
          totalStudentRows += 1;
        }
      }
    }

    const questionPerformance: Array<Record<string, unknown>> = [];

    for (const sa of smRows) {
      const autoRel = Number(sa.auto_released_count || 0);
      const rev = Number(sa.reviewed_count || 0);
      const prov = Number(sa.provisional_count || 0);
      const totalRows = Number(sa.total_rows || 0);
      const notSub = Math.max(0, studentCount - totalRows);
      const relCnt = Number(sa.released_grade_count || 0);
      const relAvg = relCnt > 0 && sa.released_avg_pct !== null ? round1(Number(sa.released_avg_pct)) : null;
      const provCnt = Number(sa.provisional_grade_count || 0);
      const provAvg = provCnt > 0 && sa.provisional_avg_pct !== null ? round1(Number(sa.provisional_avg_pct)) : null;

      clsPendingSm += prov;
      if (relAvg !== null) {
        clsReleasedSum += relAvg * relCnt;
        clsReleasedCount += relCnt;
        totalReleasedSum += relAvg * relCnt;
        totalReleasedCount += relCnt;
        subjectBucket.releasedSum += relAvg * relCnt;
        subjectBucket.releasedCount += relCnt;
      }
      if (provAvg !== null) {
        clsProvisionalSum += provAvg * provCnt;
        clsProvisionalCount += provCnt;
        totalProvisionalSum += provAvg * provCnt;
        totalProvisionalCount += provCnt;
        subjectBucket.provisionalSum += provAvg * provCnt;
        subjectBucket.provisionalCount += provCnt;
      }

      const dueMs = sa.due_at ? Date.parse(sa.due_at) : NaN;
      if (!Number.isNaN(dueMs)) {
        if (dueMs >= nowMs) {
          clsUpcoming += 1;
          totalUpcomingWork += 1;
          upcomingDeadlines.push({
            kind: 'smartmark',
            title: sa.title,
            dueAt: sa.due_at,
            submitted: totalRows,
            studentCount,
            pendingReview: prov,
          });
        } else if (notSub > 0 || prov > 0) {
          clsOverdue += 1;
          totalOverdueWork += 1;
          overdueWork.push({
            kind: 'smartmark',
            title: sa.title,
            dueAt: sa.due_at,
            missingCount: notSub,
            pendingReview: prov,
          });
        }
      }

      assignmentBreakdowns.push({
        kind: 'smartmark',
        id: sa.id,
        title: sa.title,
        type: sa.assignment_type,
        dueAt: sa.due_at,
        totalMarks: sa.total_marks,
        statusCounts: {
          autoMarkedReleased: autoRel,
          teacherReviewed: rev,
          provisionalPendingReview: prov,
          notSubmitted: notSub,
        },
        pendingReviewCount: prov,
        releasedAvgPercent: relAvg,
        releasedGradeCount: relCnt,
        provisionalAvgPercent: provAvg,
        provisionalGradeCount: provCnt,
      });

      // SmartMark question performance statistics (NO answer keys or mark schemes!)
      if (wantsQuestionStats && totalRows > 0 && questionPerformance.length < 18) {
        const qStats = db
          .prepare(
            `SELECT qr.question_label, qr.max_marks,
                    COUNT(*) AS attempts,
                    AVG(COALESCE(qr.official_marks_awarded, qr.auto_marks_awarded)) AS avg_marks,
                    SUM(CASE WHEN qr.is_correct = 0 OR COALESCE(qr.official_marks_awarded, qr.auto_marks_awarded, 0) < (qr.max_marks * 0.5) THEN 1 ELSE 0 END) AS miss_count,
                    SUM(CASE WHEN qr.needs_manual_review = 1 THEN 1 ELSE 0 END) AS review_count
             FROM smartmark_question_results qr
             JOIN smartmark_submissions ss ON ss.id = qr.submission_id
             WHERE ss.assignment_id = ?
             GROUP BY qr.question_key, qr.question_label, qr.max_marks
             ORDER BY (miss_count * 1.0 / COUNT(*)) DESC, qr.order_index ASC
             LIMIT 6`,
          )
          .all(sa.id) as Array<{
          question_label: string;
          max_marks: number;
          attempts: number;
          avg_marks: number | null;
          miss_count: number | null;
          review_count: number | null;
        }>;

        for (const qs of qStats) {
          if (questionPerformance.length >= 18) break;
          const attempts = Number(qs.attempts || 0);
          questionPerformance.push({
            assignmentTitle: sa.title,
            question: qs.question_label,
            attempts,
            avgMarks: qs.avg_marks !== null ? round2(Number(qs.avg_marks)) : null,
            maxMarks: round2(Number(qs.max_marks || 0)),
            missRatePercent:
              attempts > 0 ? round1((Number(qs.miss_count || 0) / attempts) * 100) : 0,
            needsManualReviewCount: Number(qs.review_count || 0),
          });
        }
      }

      const smMatched = nameMatchesMessage(normalizedMsg, sa.title);
      if (
        wantsStudentDetails &&
        totalStudentRows < MAX_TEACHER_STUDENT_ROWS_TOTAL &&
        (clsMatchesQuery || smMatched || matchedClassroomIds.size === 0)
      ) {
        const cap = Math.min(
          MAX_TEACHER_STUDENT_ROWS_PER_SCOPE,
          MAX_TEACHER_STUDENT_ROWS_TOTAL - totalStudentRows,
        );
        const rows = (
          studentIdFilterList.length > 0
            ? db
                .prepare(
                  `SELECT u.display_name, u.username, ss.status, ss.is_provisional,
                          ss.official_total_marks, ss.auto_total_marks, ss.max_marks,
                          ss.overall_feedback, ss.submitted_at
                   FROM smartmark_submissions ss
                   JOIN users u ON u.id = ss.student_id
                   WHERE ss.assignment_id = ? AND ss.student_id IN (${studentIdPlaceholders})
                   ORDER BY COALESCE(ss.submitted_at, '') DESC
                   LIMIT ?`,
                )
                .all(sa.id, ...studentIdFilterList, cap)
            : db
                .prepare(
                  `SELECT u.display_name, u.username, ss.status, ss.is_provisional,
                          ss.official_total_marks, ss.auto_total_marks, ss.max_marks,
                          ss.overall_feedback, ss.submitted_at
                   FROM smartmark_submissions ss
                   JOIN users u ON u.id = ss.student_id
                   WHERE ss.assignment_id = ?
                   ORDER BY COALESCE(ss.submitted_at, '') DESC
                   LIMIT ?`,
                )
                .all(sa.id, cap)
        ) as Array<{
          display_name: string | null;
          username: string;
          status: string;
          is_provisional: number;
          official_total_marks: number | null;
          auto_total_marks: number | null;
          max_marks: number | null;
          overall_feedback: string | null;
          submitted_at: string | null;
        }>;

        for (const r of rows) {
          if (totalStudentRows >= MAX_TEACHER_STUDENT_ROWS_TOTAL) break;
          const sName = r.display_name?.trim() || r.username;
          const isProv = Boolean(r.is_provisional) || r.status === 'provisional';
          const isReleased =
            !isProv &&
            (r.status === 'auto_marked' || r.status === 'teacher_reviewed') &&
            r.official_total_marks !== null;
          const maxM = typeof r.max_marks === 'number' && r.max_marks > 0 ? round2(r.max_marks) : null;
          const offMarks =
            isReleased && typeof r.official_total_marks === 'number'
              ? round2(r.official_total_marks)
              : null;
          const provMarks =
            isProv && typeof r.auto_total_marks === 'number' ? round2(r.auto_total_marks) : null;

          studentDetailsPool.push({
            classroomName: cls.name,
            assignmentKind: 'smartmark',
            assignmentTitle: sa.title,
            studentName: sName,
            status: isProv ? 'provisional_pending_review' : r.status,
            isReleased,
            officialMarks: offMarks,
            maxMarks: maxM,
            officialPercent:
              offMarks !== null && maxM !== null ? round1((offMarks / maxM) * 100) : null,
            provisionalMarks: provMarks,
            provisionalPercent:
              provMarks !== null && maxM !== null ? round1((provMarks / maxM) * 100) : null,
            submittedAt: r.submitted_at,
            ...(isReleased && r.overall_feedback ? { feedback: clip(r.overall_feedback, 120) } : {}),
          });
          totalStudentRows += 1;
        }
      }
    }

    // Recent classroom activity (student joins + submissions; no email or raw answers)
    const recentActivity: Array<Record<string, unknown>> = [];
    if (wantsActivity) {
      const joins = db
        .prepare(
          `SELECT u.display_name, u.username, cm.joined_at AS at
           FROM classroom_members cm
           JOIN users u ON u.id = cm.user_id
           WHERE cm.classroom_id = ? AND cm.role = 'student'
           ORDER BY cm.joined_at DESC
           LIMIT 3`,
        )
        .all(cls.id) as Array<{ display_name: string | null; username: string; at: string }>;

      const recentHwSubs = db
        .prepare(
          `SELECT u.display_name, u.username, h.title, hs.status, hs.submitted_at AS at
           FROM homework_submissions hs
           JOIN homework_assignments h ON h.id = hs.assignment_id
           JOIN users u ON u.id = hs.student_id
           WHERE h.classroom_id = ? AND hs.submitted_at IS NOT NULL
           ORDER BY hs.submitted_at DESC
           LIMIT 3`,
        )
        .all(cls.id) as Array<{
        display_name: string | null;
        username: string;
        title: string;
        status: string;
        at: string;
      }>;

      const recentSmSubs = db
        .prepare(
          `SELECT u.display_name, u.username, sa.title, ss.is_provisional, ss.submitted_at AS at
           FROM smartmark_submissions ss
           JOIN smartmark_assignments sa ON sa.id = ss.assignment_id
           JOIN users u ON u.id = ss.student_id
           WHERE sa.classroom_id = ? AND ss.submitted_at IS NOT NULL
           ORDER BY ss.submitted_at DESC
           LIMIT 3`,
        )
        .all(cls.id) as Array<{
        display_name: string | null;
        username: string;
        title: string;
        is_provisional: number;
        at: string;
      }>;

      for (const j of joins) {
        recentActivity.push({
          type: 'student_joined',
          student: j.display_name?.trim() || j.username,
          at: j.at,
        });
      }
      for (const s of recentHwSubs) {
        recentActivity.push({
          type: 'homework_submission',
          student: s.display_name?.trim() || s.username,
          assignment: s.title,
          status: s.status,
          at: s.at,
        });
      }
      for (const s of recentSmSubs) {
        recentActivity.push({
          type: 'smartmark_submission',
          student: s.display_name?.trim() || s.username,
          assignment: s.title,
          status: s.is_provisional ? 'provisional' : 'released',
          at: s.at,
        });
      }

      recentActivity.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    }

    const clsPendingTotal = clsPendingHw + clsPendingExam + clsPendingSm;
    totalPendingReviews += clsPendingTotal;
    subjectBucket.pendingReviewCount += clsPendingTotal;

    upcomingDeadlines.sort((a, b) =>
      String(a.dueAt || a.startsAt || '').localeCompare(String(b.dueAt || b.startsAt || '')),
    );

    return {
      id: cls.id,
      name: cls.name,
      subject: cls.subject,
      description: clip(cls.description, 100),
      myRole: 'teacher',
      studentCount,
      allowStudentMessages: cls.allow_student_messages === 1,
      allowStudentAttachments: cls.allow_student_attachments === 1,
      pendingReviewCounts: {
        homework: clsPendingHw,
        exams: clsPendingExam,
        smartMark: clsPendingSm,
        total: clsPendingTotal,
      },
      gradeSummary: {
        releasedAvgPercent: clsReleasedCount > 0 ? round1(clsReleasedSum / clsReleasedCount) : null,
        releasedGradeCount: clsReleasedCount,
        provisionalAvgPercent:
          clsProvisionalCount > 0 ? round1(clsProvisionalSum / clsProvisionalCount) : null,
        provisionalGradeCount: clsProvisionalCount,
      },
      upcomingCount: clsUpcoming,
      overdueCount: clsOverdue,
      upcomingDeadlines: wantsAcademicContext ? upcomingDeadlines.slice(0, 6) : [],
      overdueWork: wantsAcademicContext ? overdueWork.slice(0, 6) : [],
      assignmentBreakdowns: wantsAcademicContext ? assignmentBreakdowns.slice(0, 10) : [],
      ...(wantsActivity && announcements.length > 0
        ? {
            recentAnnouncements: announcements.map((a) => ({
              body: clip(a.body, 140),
              pinned: a.is_pinned === 1,
              createdAt: a.created_at,
            })),
          }
        : {}),
      ...(wantsActivity && recentActivity.length > 0
        ? { recentActivity: recentActivity.slice(0, 6) }
        : {}),
      ...(wantsQuestionStats && questionPerformance.length > 0 ? { questionPerformance } : {}),
    };
  });

  const subjectGradeBreakdown = Array.from(subjectTotals.entries()).map(([subject, b]) => ({
    subject,
    releasedAvgPercent: b.releasedCount > 0 ? round1(b.releasedSum / b.releasedCount) : null,
    releasedGradeCount: b.releasedCount,
    provisionalAvgPercent:
      b.provisionalCount > 0 ? round1(b.provisionalSum / b.provisionalCount) : null,
    provisionalGradeCount: b.provisionalCount,
    pendingReviewCount: b.pendingReviewCount,
  }));

  return {
    teacherSummary: {
      authorizedClassroomCount: classrooms.length,
      totalStudents: classrooms.reduce((sum, c) => sum + Number(c.student_count || 0), 0),
      upcomingWorkCount: totalUpcomingWork,
      overdueWorkCount: totalOverdueWork,
      pendingReviewTotal: totalPendingReviews,
      releasedAvgPercent: totalReleasedCount > 0 ? round1(totalReleasedSum / totalReleasedCount) : null,
      releasedGradeCount: totalReleasedCount,
      provisionalAvgPercent:
        totalProvisionalCount > 0 ? round1(totalProvisionalSum / totalProvisionalCount) : null,
      provisionalGradeCount: totalProvisionalCount,
      subjectGradeBreakdown,
    },
    classrooms: list,
    ...(wantsStudentDetails && studentDetailsPool.length > 0
      ? {
          studentSubmissionsIncluded: true,
          studentSubmissionRowsReturned: studentDetailsPool.length,
          studentSubmissions: studentDetailsPool,
        }
      : { studentSubmissionsIncluded: false }),
  };
}

export function getPlannerContext(userId: string, tzOffsetMinutes: number): Record<string, unknown> {
  const today = getLocalDateKey(Date.now(), tzOffsetMinutes);
  const startKey = shiftDateKey(today, -3);
  const endKey = shiftDateKey(today, 10);

  const tasks = db
    .prepare(
      `SELECT id, task_date, title, category, start_time, duration_minutes,
              is_required, is_completed, source_type, notes
       FROM planner_tasks
       WHERE user_id = ? AND task_date >= ? AND task_date <= ?
       ORDER BY task_date ASC, COALESCE(start_time, '99:99') ASC, sort_order ASC
       LIMIT 35`,
    )
    .all(userId, startKey, endKey) as Array<{
    id: string;
    task_date: string;
    title: string;
    category: string;
    start_time: string | null;
    duration_minutes: number | null;
    is_required: number;
    is_completed: number;
    source_type: string;
    notes: string | null;
  }>;

  const history = db
    .prepare(
      `SELECT task_date, required_total, required_completed, charge_percent
       FROM planner_daily_history
       WHERE user_id = ? AND task_date <= ?
       ORDER BY task_date DESC
       LIMIT 7`,
    )
    .all(userId, today) as Array<{
    task_date: string;
    required_total: number;
    required_completed: number;
    charge_percent: number;
  }>;

  const overdueCount = db
    .prepare(
      `SELECT COUNT(*) AS c FROM planner_tasks
       WHERE user_id = ? AND task_date < ? AND is_completed = 0`,
    )
    .get(userId, today) as { c: number };

  return {
    today,
    overdueIncompleteTasks: Number(overdueCount.c || 0),
    tasks: tasks.map((t) => ({
      id: t.id,
      date: t.task_date,
      title: clip(t.title, 90),
      category: t.category,
      startTime: t.start_time,
      durationMinutes: t.duration_minutes,
      isRequired: t.is_required === 1,
      isCompleted: t.is_completed === 1,
      sourceType: t.source_type,
      notes: clip(t.notes, 80) || undefined,
    })),
    recentDailyCharges: history.map((h) => ({
      date: h.task_date,
      requiredCompleted: h.required_completed,
      requiredTotal: h.required_total,
      chargePercent: h.charge_percent,
    })),
  };
}

export function getStudyPlansContext(userId: string): Record<string, unknown> {
  const plans = db
    .prepare(
      `SELECT id, title, daily_study_minutes, preferred_start_time, start_date, end_date, status, updated_at
       FROM study_plans
       WHERE user_id = ?
       ORDER BY CASE WHEN status = 'approved' THEN 0 WHEN status = 'draft' THEN 1 ELSE 2 END, updated_at DESC
       LIMIT 4`,
    )
    .all(userId) as Array<{
    id: string;
    title: string;
    daily_study_minutes: number;
    preferred_start_time: string;
    start_date: string;
    end_date: string;
    status: string;
    updated_at: string;
  }>;

  const enriched = plans.map((plan) => {
    const subjects = db
      .prepare(
        `SELECT id, subject_name FROM study_plan_subjects
         WHERE plan_id = ? AND user_id = ?
         ORDER BY sort_order ASC LIMIT 12`,
      )
      .all(plan.id, userId) as Array<{ id: string; subject_name: string }>;

    const topics = db
      .prepare(
        `SELECT id, subject_id, topic_name, is_completed
         FROM study_plan_topics
         WHERE plan_id = ? AND user_id = ?
         ORDER BY sort_order ASC LIMIT 40`,
      )
      .all(plan.id, userId) as Array<{
      id: string;
      subject_id: string;
      topic_name: string;
      is_completed: number;
    }>;

    const upcomingItems = db
      .prepare(
        `SELECT id, title, task_date, start_time, duration_minutes, break_minutes, subject_name, topic_name, status
         FROM study_plan_items
         WHERE plan_id = ? AND user_id = ?
         ORDER BY task_date ASC, start_time ASC
         LIMIT 16`,
      )
      .all(plan.id, userId) as Array<{
      id: string;
      title: string;
      task_date: string;
      start_time: string;
      duration_minutes: number;
      break_minutes: number;
      subject_name: string | null;
      topic_name: string | null;
      status: string;
    }>;

    return {
      id: plan.id,
      title: plan.title,
      status: plan.status,
      dailyStudyMinutes: plan.daily_study_minutes,
      dailyStudyHours: Math.round((plan.daily_study_minutes / 60) * 10) / 10,
      preferredStartTime: plan.preferred_start_time,
      startDate: plan.start_date,
      endDate: plan.end_date,
      subjects: subjects.map((s) => ({
        id: s.id,
        name: s.subject_name,
        topics: topics
          .filter((t) => t.subject_id === s.id)
          .map((t) => ({
            id: t.id,
            name: t.topic_name,
            completed: t.is_completed === 1,
          })),
      })),
      scheduledItems: upcomingItems.map((i) => ({
        id: i.id,
        title: i.title,
        date: i.task_date,
        startTime: i.start_time,
        durationMinutes: i.duration_minutes,
        subject: i.subject_name,
        topic: i.topic_name,
        status: i.status,
      })),
    };
  });

  return { studyPlans: enriched };
}

function getReleasedSmartMarkQuestionFeedback(
  assignmentId: string,
  studentId: string,
): Array<{ label: string; marksAwarded: number | null; maxMarks: number; feedback: string }> {
  // Strictly released (is_provisional = 0) submissions ONLY; never exposes auto_marks_awarded or answer keys.
  const sub = db
    .prepare(
      `SELECT id FROM smartmark_submissions
       WHERE assignment_id = ? AND student_id = ?
         AND is_provisional = 0
         AND status IN ('auto_marked', 'teacher_reviewed')
       LIMIT 1`,
    )
    .get(assignmentId, studentId) as { id: string } | undefined;

  if (!sub) return [];

  const rows = db
    .prepare(
      `SELECT question_label, official_marks_awarded, max_marks, official_feedback
       FROM smartmark_question_results
       WHERE submission_id = ?
       ORDER BY order_index ASC
       LIMIT 10`,
    )
    .all(sub.id) as Array<{
    question_label: string;
    official_marks_awarded: number | null;
    max_marks: number;
    official_feedback: string | null;
  }>;

  return rows.map((q) => ({
    label: q.question_label,
    marksAwarded: typeof q.official_marks_awarded === 'number' ? round2(q.official_marks_awarded) : null,
    maxMarks: round2(Number(q.max_marks ?? 0)),
    feedback: clip(q.official_feedback, 120),
  }));
}

export function getParentChildrenContext(
  parentId: string,
  message = '',
  tzOffsetMinutes = 0,
): Record<string, unknown> {
  const nowMs = Date.now();
  const today = getLocalDateKey(nowMs, tzOffsetMinutes);
  const weekAgoKey = shiftDateKey(today, -7);
  const normalizedMsg = normalizeText(message);
  const isGreeting = looksLikeSimpleGreetingOrChitChat(message);

  // Strictly approved linked student accounts only!
  const candidateChildren = db
    .prepare(
      `SELECT u.id, u.display_name, u.username
       FROM parent_student_links psl
       JOIN users u ON u.id = psl.student_id
       WHERE psl.parent_id = ? AND psl.status = 'approved' AND u.user_type = 'student'
       ORDER BY psl.updated_at DESC
       LIMIT 10`,
    )
    .all(parentId) as Array<{
    id: string;
    display_name: string | null;
    username: string;
  }>;

  // Defense-in-depth: recheck via canonical authorization guard
  const children = candidateChildren.filter((c) => isParentApprovedForStudent(parentId, c.id));
  if (children.length === 0) {
    return { linkedChildren: [] };
  }

  const matchedChildIds = new Set<string>();
  for (const child of children) {
    if (
      nameMatchesMessage(normalizedMsg, child.display_name) ||
      nameMatchesMessage(normalizedMsg, child.username)
    ) {
      matchedChildIds.add(child.id);
    }
  }

  const wantsAcademicDetails =
    !isGreeting &&
    (matchesAnyKeyword(normalizedMsg, PARENT_ACADEMIC_KEYWORDS) || matchedChildIds.size > 0);
  const wantsExamsFocus = !isGreeting && matchesAnyKeyword(normalizedMsg, PARENT_EXAM_KEYWORDS);
  const wantsFeedback = !isGreeting && matchesAnyKeyword(normalizedMsg, PARENT_FEEDBACK_KEYWORDS);
  const wantsStudyDetails = !isGreeting && matchesAnyKeyword(normalizedMsg, PARENT_STUDY_KEYWORDS);

  const list = children.map((child) => {
    const childName = child.display_name?.trim() || child.username;
    const includeFullForChild =
      wantsAcademicDetails && (matchedChildIds.size === 0 || matchedChildIds.has(child.id));

    const activity = getStudentActivityStatus(child.id);
    const totalPathPoints = getStudentTotalPoints(child.id);

    // Reuse canonical parent released-only assignment loader
    const assignments = loadChildAssignments(child.id);
    const released = assignments.filter((a) => a.isResultReleased && a.percentage !== null);
    const releasedWithAny = assignments.filter((a) => a.isResultReleased);
    const overallAveragePercent =
      released.length > 0
        ? round1(released.reduce((sum, a) => sum + (a.percentage ?? 0), 0) / released.length)
        : null;

    // Subject averages (released results only)
    const subjectMap = new Map<string, { sum: number; count: number; lowCount: number }>();
    for (const a of released) {
      const subj = a.subject || a.classroomName || 'General';
      const entry = subjectMap.get(subj) ?? { sum: 0, count: 0, lowCount: 0 };
      entry.sum += a.percentage ?? 0;
      entry.count += 1;
      if (a.isBelowThreshold) entry.lowCount += 1;
      subjectMap.set(subj, entry);
    }
    const subjectAverages = Array.from(subjectMap.entries()).map(([subject, s]) => ({
      subject,
      averagePercent: round1(s.sum / s.count),
      releasedCount: s.count,
      lowMarkCount: s.lowCount,
    }));

    // Upcoming deadlines sorted ASC (future only)
    const upcomingDeadlines = assignments
      .filter((a) => {
        if (a.isResultReleased) return false;
        if (!a.deadline) return false;
        const ms = Date.parse(a.deadline);
        return !Number.isNaN(ms) && ms >= nowMs;
      })
      .sort((a, b) => Date.parse(a.deadline || '') - Date.parse(b.deadline || ''));

    const overdueOrPending = assignments.filter(
      (a) =>
        !a.isResultReleased &&
        (a.status === 'overdue' || a.status === 'pending_manual_review' || a.status === 'submitted'),
    );

    const standings = getChildClassroomStandings(child.id);

    // Released-only low-mark alerts cross-checked against released assignments map
    const releasedKeySet = new Set(releasedWithAny.map((a) => `${a.kind}:${a.id}`));
    const releasedByKey = new Map<string, ParentAssignmentRecord>(
      releasedWithAny.map((a) => [`${a.kind}:${a.id}`, a]),
    );
    const rawAlerts = db
      .prepare(
        `SELECT assignment_kind, assignment_id, marks_awarded, max_marks, percentage
         FROM parent_low_mark_alerts
         WHERE parent_id = ? AND student_id = ? AND is_below_threshold = 1
         ORDER BY updated_at DESC
         LIMIT 6`,
      )
      .all(parentId, child.id) as Array<{
      assignment_kind: string;
      assignment_id: string;
      marks_awarded: number;
      max_marks: number;
      percentage: number;
    }>;

    const lowMarkAlerts = rawAlerts
      .filter((al) => releasedKeySet.has(`${al.assignment_kind}:${al.assignment_id}`))
      .map((al) => {
        const match = releasedByKey.get(`${al.assignment_kind}:${al.assignment_id}`);
        return {
          kind: al.assignment_kind,
          title: match?.title ?? 'Assessment',
          subject: match?.subject ?? '',
          marksObtained: round2(Number(al.marks_awarded)),
          totalMarks: round2(Number(al.max_marks)),
          percentage: round1(Number(al.percentage)),
        };
      });

    const topThree = db
      .prepare(
        `SELECT leaderboard_name, rank_position, achieved_at
         FROM parent_top_three_achievements
         WHERE parent_id = ? AND student_id = ?
         ORDER BY achieved_at DESC
         LIMIT 4`,
      )
      .all(parentId, child.id) as Array<{
      leaderboard_name: string;
      rank_position: number;
      achieved_at: string;
    }>;

    const enrolledClassrooms = db
      .prepare(
        `SELECT c.name, c.subject
         FROM classroom_members cm
         JOIN classrooms c ON c.id = cm.classroom_id
         WHERE cm.user_id = ? AND cm.role = 'student'
         LIMIT 10`,
      )
      .all(child.id) as Array<{ name: string; subject: string | null }>;

    // Aggregate study progress (NO private planner task titles, notes, or detailed schedules!)
    const focusAgg = db
      .prepare(
        `SELECT COUNT(*) AS total_sessions,
                SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_sessions,
                COALESCE(SUM(actual_focus_seconds), 0) AS focus_seconds,
                COUNT(DISTINCT session_date) AS active_days
         FROM study_focus_sessions
         WHERE user_id = ? AND session_date >= ? AND session_date <= ?`,
      )
      .get(child.id, weekAgoKey, today) as {
      total_sessions: number;
      completed_sessions: number | null;
      focus_seconds: number;
      active_days: number;
    };

    const plannerCounts = db
      .prepare(
        `SELECT COUNT(*) AS total_tasks,
                SUM(CASE WHEN is_completed = 1 THEN 1 ELSE 0 END) AS completed_tasks,
                SUM(CASE WHEN is_required = 1 THEN 1 ELSE 0 END) AS required_total,
                SUM(CASE WHEN is_required = 1 AND is_completed = 1 THEN 1 ELSE 0 END) AS required_completed
         FROM planner_tasks
         WHERE user_id = ? AND task_date >= ? AND task_date <= ?`,
      )
      .get(child.id, weekAgoKey, today) as {
      total_tasks: number;
      completed_tasks: number | null;
      required_total: number | null;
      required_completed: number | null;
    };

    const latestCharge = db
      .prepare(
        `SELECT task_date, charge_percent
         FROM planner_daily_history
         WHERE user_id = ? AND task_date <= ?
         ORDER BY task_date DESC
         LIMIT 1`,
      )
      .get(child.id, today) as { task_date: string; charge_percent: number } | undefined;

    const studyPlansRaw = db
      .prepare(
        `SELECT id, title, status, daily_study_minutes, start_date, end_date
         FROM study_plans
         WHERE user_id = ? AND status IN ('approved', 'draft')
         ORDER BY CASE WHEN status = 'approved' THEN 0 ELSE 1 END, updated_at DESC
         LIMIT 3`,
      )
      .all(child.id) as Array<{
      id: string;
      title: string;
      status: string;
      daily_study_minutes: number;
      start_date: string;
      end_date: string;
    }>;

    const studyPlans = studyPlansRaw.map((plan) => {
      const subjects = db
        .prepare(
          `SELECT subject_name FROM study_plan_subjects
           WHERE plan_id = ? AND user_id = ?
           ORDER BY sort_order ASC LIMIT 10`,
        )
        .all(plan.id, child.id) as Array<{ subject_name: string }>;

      const topicRows = db
        .prepare(
          `SELECT topic_name, is_completed FROM study_plan_topics
           WHERE plan_id = ? AND user_id = ?
           ORDER BY sort_order ASC LIMIT 25`,
        )
        .all(plan.id, child.id) as Array<{ topic_name: string; is_completed: number }>;

      const completedTopics = topicRows.filter((t) => t.is_completed === 1).length;
      const totalTopics = topicRows.length;

      return {
        title: plan.title,
        status: plan.status,
        startDate: plan.start_date,
        endDate: plan.end_date,
        dailyStudyMinutes: plan.daily_study_minutes,
        subjects: subjects.map((s) => s.subject_name),
        completedTopics,
        totalTopics,
        completionPercent: totalTopics > 0 ? round1((completedTopics / totalTopics) * 100) : 0,
        ...(includeFullForChild && wantsStudyDetails
          ? {
              topics: topicRows.slice(0, 12).map((t) => ({
                name: clip(t.topic_name, 80),
                completed: t.is_completed === 1,
              })),
            }
          : {}),
      };
    });

    const formattedUpcoming = (
      wantsExamsFocus
        ? [
            ...upcomingDeadlines.filter((a) => a.kind === 'exam'),
            ...upcomingDeadlines.filter((a) => a.kind !== 'exam'),
          ]
        : upcomingDeadlines
    )
      .slice(0, wantsExamsFocus ? 10 : 6)
      .map((a) => ({
        kind: a.kind,
        title: a.title,
        subject: a.subject,
        classroom: a.classroomName,
        deadline: a.deadline,
        status: a.status,
        markingStatus: a.markingStatus,
      }));

    const formattedOverdueOrPending = overdueOrPending.slice(0, 6).map((a) => ({
      kind: a.kind,
      title: a.title,
      subject: a.subject,
      classroom: a.classroomName,
      deadline: a.deadline,
      status: a.status,
      submissionStatus: a.submissionStatus,
      markingStatus: a.markingStatus,
    }));

    const formattedReleased = releasedWithAny.slice(0, 10).map((a) => ({
      kind: a.kind,
      title: a.title,
      subject: a.subject,
      classroom: a.classroomName,
      marksObtained: a.marksObtained,
      totalMarks: a.totalMarks,
      percentage: a.percentage,
      isBelowThreshold: a.isBelowThreshold,
      releasedAt: a.releasedAt,
      ...(a.feedback ? { feedback: clip(a.feedback, 140) } : {}),
      ...(includeFullForChild && wantsFeedback && a.kind === 'smartmark'
        ? { questionFeedback: getReleasedSmartMarkQuestionFeedback(a.id, child.id) }
        : {}),
    }));

    return {
      name: childName,
      username: child.username,
      activityStatus: activity.status,
      lastActiveAt: activity.lastActiveAt,
      classrooms: enrolledClassrooms.map((c) => (c.subject ? `${c.name} (${c.subject})` : c.name)),
      academicProgress: {
        totalPathPoints,
        overallAveragePercent,
        subjectAverages,
        assignmentCompletion: {
          total: assignments.length,
          markedReleased: releasedWithAny.length,
          upcoming: upcomingDeadlines.length,
          overdue: assignments.filter((a) => a.status === 'overdue').length,
          pendingReview: assignments.filter(
            (a) => a.status === 'pending_manual_review' || a.status === 'submitted',
          ).length,
        },
        lowMarkAlertCount: lowMarkAlerts.length,
        classroomStandings: standings.map((s) => ({
          classroomName: s.classroomName,
          subject: s.subject,
          rank: s.rank,
          totalStudents: s.totalStudents,
          totalPoints: s.totalPoints,
          isTopThree: s.isTopThree,
        })),
        ...(includeFullForChild && lowMarkAlerts.length > 0 ? { lowMarkAlerts } : {}),
        ...(topThree.length > 0
          ? {
              topThreeAchievements: topThree.map((t) => ({
                leaderboard: t.leaderboard_name,
                rank: t.rank_position,
                achievedAt: t.achieved_at,
              })),
            }
          : {}),
      },
      studyProgress: {
        activePlansCount: studyPlans.length,
        studyPlans,
        recent7DaysFocus: {
          completedSessions: Number(focusAgg.completed_sessions || 0),
          totalFocusMinutes: Math.round(Number(focusAgg.focus_seconds || 0) / 60),
          activeDays: Number(focusAgg.active_days || 0),
        },
        recent7DaysPlannerCounts: {
          totalTasks: Number(plannerCounts.total_tasks || 0),
          completedTasks: Number(plannerCounts.completed_tasks || 0),
          requiredTotal: Number(plannerCounts.required_total || 0),
          requiredCompleted: Number(plannerCounts.required_completed || 0),
          latestChargePercent: latestCharge ? Number(latestCharge.charge_percent) : null,
          latestChargeDate: latestCharge ? latestCharge.task_date : null,
        },
      },
      ...(includeFullForChild
        ? {
            upcomingDeadlines: formattedUpcoming,
            overdueOrPending: formattedOverdueOrPending,
            releasedResults: formattedReleased,
          }
        : {}),
    };
  });

  return { linkedChildren: list };
}

function byteLengthUtf8(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

function pruneContextForSize(snapshot: Record<string, unknown>, maxBytes: number): string {
  let json = JSON.stringify(snapshot);
  if (byteLengthUtf8(json) <= maxBytes) return json;

  // Deep clone via JSON round-trip so we never mutate caller objects.
  const copy = JSON.parse(json) as Record<string, unknown>;

  const trySerialize = () => {
    json = JSON.stringify(copy);
    return byteLengthUtf8(json) <= maxBytes;
  };

  // Step 1: Trim or drop teacher detailed student submissions
  if (Array.isArray(copy.studentSubmissions)) {
    const subs = copy.studentSubmissions as unknown[];
    if (subs.length > 40) {
      copy.studentSubmissions = subs.slice(0, 40);
      copy.studentSubmissionRowsReturned = 40;
      copy.contextCompacted = true;
      if (trySerialize()) return json;
    }
    if (subs.length > 15) {
      copy.studentSubmissions = subs.slice(0, 15);
      copy.studentSubmissionRowsReturned = 15;
      copy.contextCompacted = true;
      if (trySerialize()) return json;
    }
    delete copy.studentSubmissions;
    copy.studentSubmissionsIncluded = false;
    copy.studentSubmissionRowsReturned = 0;
    copy.contextCompacted = true;
    if (trySerialize()) return json;
  }

  // Step 2: Drop optional heavy nested arrays in teacher classrooms
  if (Array.isArray(copy.classrooms)) {
    const rooms = copy.classrooms as Array<Record<string, unknown>>;
    for (const r of rooms) {
      delete r.questionPerformance;
    }
    copy.contextCompacted = true;
    if (trySerialize()) return json;

    for (const r of rooms) {
      delete r.recentActivity;
      delete r.recentAnnouncements;
    }
    if (trySerialize()) return json;

    for (const r of rooms) {
      if (Array.isArray(r.assignmentBreakdowns)) {
        r.assignmentBreakdowns = (r.assignmentBreakdowns as unknown[]).slice(0, 4);
      }
      if (Array.isArray(r.overdueWork)) {
        r.overdueWork = (r.overdueWork as unknown[]).slice(0, 3);
      }
      if (Array.isArray(r.upcomingDeadlines)) {
        r.upcomingDeadlines = (r.upcomingDeadlines as unknown[]).slice(0, 3);
      }
    }
    if (trySerialize()) return json;

    for (const r of rooms) {
      delete r.assignmentBreakdowns;
    }
    if (trySerialize()) return json;
  }

  // Step 3: Trim optional heavy nested arrays in parent linkedChildren
  if (Array.isArray(copy.linkedChildren)) {
    const kids = copy.linkedChildren as Array<Record<string, unknown>>;
    for (const k of kids) {
      if (Array.isArray(k.releasedResults)) {
        for (const res of k.releasedResults as Array<Record<string, unknown>>) {
          delete res.questionFeedback;
        }
      }
      const sp = k.studyProgress as Record<string, unknown> | undefined;
      if (sp && Array.isArray(sp.studyPlans)) {
        for (const plan of sp.studyPlans as Array<Record<string, unknown>>) {
          delete plan.topics;
        }
      }
    }
    copy.contextCompacted = true;
    if (trySerialize()) return json;

    for (const k of kids) {
      if (Array.isArray(k.releasedResults)) {
        k.releasedResults = (k.releasedResults as unknown[]).slice(0, 4);
      }
      if (Array.isArray(k.upcomingDeadlines)) {
        k.upcomingDeadlines = (k.upcomingDeadlines as unknown[]).slice(0, 4);
      }
      if (Array.isArray(k.overdueOrPending)) {
        k.overdueOrPending = (k.overdueOrPending as unknown[]).slice(0, 3);
      }
    }
    if (trySerialize()) return json;

    for (const k of kids) {
      delete k.releasedResults;
      delete k.overdueOrPending;
    }
    if (trySerialize()) return json;
  }

  // Step 4: Drop bulky settings preferences if still over cap
  delete copy.settings;
  copy.contextCompacted = true;
  if (trySerialize()) return json;

  // Step 5: Progressive minimal fallback — EVERY return path strictly <= maxBytes UTF-8
  const rawTeacherSummary =
    copy.teacherSummary && typeof copy.teacherSummary === 'object'
      ? (copy.teacherSummary as Record<string, unknown>)
      : undefined;

  const rawKids = Array.isArray(copy.linkedChildren)
    ? (copy.linkedChildren as Array<Record<string, unknown>>)
    : undefined;

  const minimal: Record<string, unknown> = {
    currentScreen: copy.currentScreen,
    profile: copy.profile,
    contextCompacted: true,
    ...(rawTeacherSummary ? { teacherSummary: rawTeacherSummary } : {}),
    ...(rawKids
      ? {
          linkedChildren: rawKids.map((c) => ({
            name: c.name,
            username: c.username,
            activityStatus: c.activityStatus,
            academicProgress: c.academicProgress,
          })),
        }
      : {}),
  };
  let minimalJson = JSON.stringify(minimal);
  if (byteLengthUtf8(minimalJson) <= maxBytes) return minimalJson;

  // Step 5a: Strip heavy nested arrays from academicProgress and subjectGradeBreakdown
  if (rawTeacherSummary) {
    const compactSummary: Record<string, unknown> = { ...rawTeacherSummary };
    if (Array.isArray(compactSummary.subjectGradeBreakdown)) {
      compactSummary.subjectGradeBreakdown = (
        compactSummary.subjectGradeBreakdown as Array<Record<string, unknown>>
      )
        .slice(0, 8)
        .map((s) => ({
          ...s,
          subject: clip(String(s.subject || ''), 40),
        }));
    }
    minimal.teacherSummary = compactSummary;
  }
  if (rawKids) {
    minimal.linkedChildren = rawKids.map((c) => {
      const ap = (c.academicProgress as Record<string, unknown> | undefined) ?? {};
      return {
        name: clip(String(c.name || ''), 60),
        username: clip(String(c.username || ''), 40),
        activityStatus: c.activityStatus,
        academicProgress: {
          totalPathPoints: ap.totalPathPoints ?? 0,
          overallAveragePercent: ap.overallAveragePercent ?? null,
          assignmentCompletion: ap.assignmentCompletion ?? null,
          lowMarkAlertCount: ap.lowMarkAlertCount ?? 0,
        },
      };
    });
  }
  minimalJson = JSON.stringify(minimal);
  if (byteLengthUtf8(minimalJson) <= maxBytes) return minimalJson;

  // Step 5b: Drop subjectGradeBreakdown & keep ultra-compact per-child summaries
  if (rawTeacherSummary) {
    const { subjectGradeBreakdown: _drop, ...scalarSummary } = rawTeacherSummary;
    minimal.teacherSummary = scalarSummary;
  }
  if (Array.isArray(minimal.linkedChildren)) {
    const kids = minimal.linkedChildren as Array<Record<string, unknown>>;
    const trimmedKids: Array<Record<string, unknown>> = [];
    for (let i = 0; i < kids.length; i += 1) {
      const candidate = kids[i];
      const ap = (candidate.academicProgress as Record<string, unknown> | undefined) ?? {};
      trimmedKids.push({
        name: clip(String(candidate.name || ''), 40),
        activityStatus: candidate.activityStatus,
        totalPathPoints: ap.totalPathPoints ?? 0,
        overallAveragePercent: ap.overallAveragePercent ?? null,
      });
      const testObj: Record<string, unknown> = {
        currentScreen: clip(String(copy.currentScreen || 'home'), 40),
        profile: {
          role: (copy.profile as Record<string, unknown> | undefined)?.role ?? 'unknown',
          displayName: clip(String((copy.profile as Record<string, unknown> | undefined)?.displayName || ''), 40),
        },
        contextCompacted: true,
        linkedChildren: trimmedKids,
        ...(trimmedKids.length < kids.length ? { omittedChildrenCount: kids.length - trimmedKids.length } : {}),
      };
      if (byteLengthUtf8(JSON.stringify(testObj)) > maxBytes) {
        trimmedKids.pop();
        break;
      }
    }
    minimal.linkedChildren = trimmedKids;
    if (trimmedKids.length < kids.length) {
      minimal.omittedChildrenCount = kids.length - trimmedKids.length;
    }
  }
  minimal.currentScreen = clip(String(copy.currentScreen || 'home'), 40);
  minimal.profile = {
    role: (copy.profile as Record<string, unknown> | undefined)?.role ?? 'unknown',
    displayName: clip(String((copy.profile as Record<string, unknown> | undefined)?.displayName || ''), 40),
  };
  minimalJson = JSON.stringify(minimal);
  if (byteLengthUtf8(minimalJson) <= maxBytes) return minimalJson;

  // Step 5c: Ultimate safe fallback guaranteed well under 24 KB UTF-8
  const hardFallback = JSON.stringify({
    currentScreen: clip(String(copy.currentScreen || 'home'), 40),
    profile: {
      role: (copy.profile as Record<string, unknown> | undefined)?.role ?? 'unknown',
      displayName: clip(String((copy.profile as Record<string, unknown> | undefined)?.displayName || ''), 40),
    },
    contextCompacted: true,
  });
  return hardFallback;
}

export function buildVoltContextForPrompt(params: {
  user: UserRecord;
  role: UserType;
  message: string;
  mode?: VoltMode;
  currentView: string;
  tzOffsetMinutes: number;
}): string {
  const { user, role, message, currentView, tzOffsetMinutes } = params;

  const snapshot: Record<string, unknown> = {
    currentScreen: currentView || 'home',
    profile: getProfileProgressContext(user, role),
    settings: getUserSettingsContext(user.id, role),
  };

  if (role === 'student') {
    snapshot.planner = getPlannerContext(user.id, tzOffsetMinutes);
    snapshot.studyPlans = getStudyPlansContext(user.id);
    snapshot.classrooms = getAuthorizedClassroomsContext(user.id, role).classrooms;
  } else if (role === 'teacher') {
    const teacherCtx = getTeacherClassroomsContext(user.id, message, tzOffsetMinutes);
    snapshot.teacherSummary = teacherCtx.teacherSummary;
    snapshot.classrooms = teacherCtx.classrooms;
    snapshot.studentSubmissionsIncluded = teacherCtx.studentSubmissionsIncluded;
    if (teacherCtx.studentSubmissionsIncluded) {
      snapshot.studentSubmissionRowsReturned = teacherCtx.studentSubmissionRowsReturned;
      snapshot.studentSubmissions = teacherCtx.studentSubmissions;
    }
  } else if (role === 'parent') {
    snapshot.linkedChildren = getParentChildrenContext(
      user.id,
      message,
      tzOffsetMinutes,
    ).linkedChildren;
  }

  return pruneContextForSize(snapshot, MAX_VOLT_CONTEXT_BYTES);
}
