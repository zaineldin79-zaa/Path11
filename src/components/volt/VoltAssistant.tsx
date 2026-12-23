import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Maximize2,
  Minimize2,
  Minus,
  Paperclip,
  Send,
  Trash2,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import { VoltMascot } from './VoltMascot';
import {
  VOLT_ACTION_COMPLETED_EVENT,
  cancelVoltAction,
  clearVoltHistory,
  confirmVoltAction,
  fetchVoltState,
  formatAttachmentSize,
  formatVoltRateLimitMessage,
  sendVoltMessage,
} from '../../lib/voltApi';
import type {
  VoltActionCard,
  VoltActionQuota,
  VoltAttachmentInput,
  VoltMessage,
  VoltMood,
  VoltRole,
} from '../../lib/voltApi';
import { useLanguage } from '../../lib/languageContext';
import type { AppLanguage } from '../../lib/settingsApi';
import { playPathSound } from '../../lib/pathAudio';

interface VoltAssistantProps {
  userId: string;
  role: VoltRole;
  currentView: string;
}

const MAX_CLIENT_UPLOAD_BYTES = 10 * 1024 * 1024;
const ACCEPTED_FILE_TYPES =
  '.pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.txt,application/pdf,image/png,image/jpeg,image/webp,text/plain,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function copy<T>(lang: AppLanguage, en: T, ar: T, fr: T): T {
  if (lang === 'ar') return ar;
  if (lang === 'fr') return fr;
  return en;
}

function getRoleBadgeLabel(lang: AppLanguage, role: VoltRole): string {
  if (role === 'teacher') return copy(lang, 'Teacher', 'معلم', 'Enseignant');
  if (role === 'parent') return copy(lang, 'Parent', 'ولي أمر', 'Parent');
  return copy(lang, 'Student', 'طالب', 'Élève');
}

function getVoltBottomOffsetClass(role: VoltRole): string {
  if (role === 'parent') {
    return 'bottom-[calc(var(--path-parent-nav-total)+var(--path-volt-nav-gap))] xl:bottom-5';
  }
  if (role === 'teacher') {
    return 'bottom-[calc(var(--path-teacher-nav-total)+var(--path-volt-nav-gap))] lg:bottom-5';
  }
  return 'bottom-[calc(var(--path-student-nav-total)+var(--path-volt-nav-gap))] lg:bottom-5';
}

function getVoltDialogMaxHeightClass(role: VoltRole): string {
  if (role === 'parent') {
    return 'max-h-[calc(100dvh-var(--path-parent-nav-total)-var(--path-volt-nav-gap)-4.75rem)] xl:max-h-none';
  }
  if (role === 'teacher') {
    return 'max-h-[calc(100dvh-var(--path-teacher-nav-total)-var(--path-volt-nav-gap)-4.75rem)] lg:max-h-none';
  }
  return 'max-h-[calc(100dvh-var(--path-student-nav-total)-var(--path-volt-nav-gap)-4.75rem)] lg:max-h-none';
}

function getStarterPrompts(lang: AppLanguage, role: VoltRole): string[] {
  if (role === 'teacher') {
    return copy(
      lang,
      [
        'Summarize my classrooms and active assignments',
        'How do I create a SmartMark assignment?',
        'Post an announcement to my classroom',
      ],
      [
        'لخّص صفوفي والواجبات النشطة حاليًا',
        'كيف أنشئ مهمة SmartMark خطوة بخطوة؟',
        'انشر إعلانًا في صفي الدراسي',
      ],
      [
        'Résume mes classes et devoirs actifs',
        'Comment créer un devoir SmartMark ?',
        'Publier une annonce dans ma classe',
      ],
    );
  }
  if (role === 'parent') {
    return copy(
      lang,
      [
        'Is my child currently active on PATH?',
        'How do I check my child’s exam results?',
        'Mark all my notifications as read',
      ],
      [
        'هل ابني نشط حاليًا على PATH؟',
        'كيف أتابع نتائج امتحانات ابني؟',
        'حدد جميع إشعاراتي كمقروءة',
      ],
      [
        'Mon enfant est-il actif sur PATH ?',
        'Comment consulter les notes de mon enfant ?',
        'Marquer toutes mes notifications comme lues',
      ],
    );
  }
  return copy(
    lang,
    [
      'What tasks do I have pending this week?',
      'How do 12-hour study plans and 1-hour breaks work?',
      'Add a 45-minute Math study task for tomorrow at 17:00',
    ],
    [
      'ما المهام المتبقية لدي هذا الأسبوع؟',
      'كيف تعمل خطط بومودورو حتى 12 ساعة والاستراحة لمدة ساعة؟',
      'أضف مهمة دراسة رياضيات لمدة 45 دقيقة غدًا الساعة 17:00',
    ],
    [
      'Quelles tâches me restent cette semaine ?',
      'Comment fonctionnent les sessions de 12h et pauses d’1h ?',
      'Ajouter une tâche Maths de 45 min demain à 17:00',
    ],
  );
}

function createClientMessageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `volt-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function renderBoldInline(text: string, keyPrefix: string) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={`${keyPrefix}-b-${idx}`} className="font-semibold text-white">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <span key={`${keyPrefix}-t-${idx}`}>{part}</span>;
  });
}

function SafeMessageText({ text }: { text: string }) {
  const lines = text.split('\n');
  return (
    <div dir="auto" className="space-y-1.5 text-[13px] leading-[1.55]">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) {
          return <div key={`sp-${i}`} className="h-1" aria-hidden="true" />;
        }
        const bulletMatch = trimmed.match(/^[-•*]\s+(.*)$/);
        if (bulletMatch) {
          return (
            <div key={`bl-${i}`} className="flex items-start gap-2 ps-0.5">
              <span className="mt-[7px] w-1.5 h-1.5 rounded-full bg-[#FFD600] shrink-0" />
              <span className="flex-1">{renderBoldInline(bulletMatch[1], `bl-${i}`)}</span>
            </div>
          );
        }
        const numMatch = trimmed.match(/^(\d+)\.\s+(.*)$/);
        if (numMatch) {
          return (
            <div key={`nm-${i}`} className="flex items-start gap-2 ps-0.5">
              <span className="font-display font-bold text-[#FFD600] text-[12px] leading-[1.6] shrink-0 min-w-[14px] tabular-nums path-ltr">
                {numMatch[1]}.
              </span>
              <span className="flex-1">{renderBoldInline(numMatch[2], `nm-${i}`)}</span>
            </div>
          );
        }
        return <p key={`p-${i}`}>{renderBoldInline(trimmed, `p-${i}`)}</p>;
      })}
    </div>
  );
}

function ActionConfirmationCard({
  action,
  lang,
  busyActionId,
  onConfirm,
  onCancel,
}: {
  action: VoltActionCard;
  lang: AppLanguage;
  busyActionId: string | null;
  onConfirm: (id: string) => void;
  onCancel: (id: string) => void;
}) {
  const isBusy = busyActionId === action.id;

  const statusMeta =
    action.status === 'executed'
      ? {
          border: 'border-emerald-500/40 bg-emerald-500/[0.07]',
          badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
          icon: <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />,
          label: copy(lang, 'Completed', 'تم التنفيذ', 'Effectué'),
        }
      : action.status === 'failed'
        ? {
            border: 'border-red-500/40 bg-red-500/[0.07]',
            badge: 'bg-red-500/15 text-red-300 border-red-500/30',
            icon: <XCircle className="w-3.5 h-3.5 shrink-0" />,
            label: copy(lang, 'Failed · 0 credits used', 'فشل · لم يُخصم رصيد', 'Échec · 0 crédit'),
          }
        : action.status === 'cancelled'
          ? {
              border: 'border-white/15 bg-white/[0.03]',
              badge: 'bg-white/10 text-white/65 border-white/15',
              icon: <X className="w-3.5 h-3.5 shrink-0" />,
              label: copy(lang, 'Cancelled · 0 credits used', 'أُلغي · لم يُخصم رصيد', 'Annulé · 0 crédit'),
            }
          : action.status === 'expired'
            ? {
                border: 'border-amber-500/30 bg-amber-500/[0.06]',
                badge: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
                icon: <AlertCircle className="w-3.5 h-3.5 shrink-0" />,
                label: copy(lang, 'Expired · 0 credits used', 'منتهي · لم يُخصم رصيد', 'Expiré · 0 crédit'),
              }
            : {
                border: 'border-[#FFD600]/45 bg-[#FFD600]/[0.06]',
                badge: 'bg-[#FFD600]/15 text-[#FFD600] border-[#FFD600]/35',
                icon: <Zap className="w-3.5 h-3.5 shrink-0" />,
                label: copy(lang, 'Awaiting confirmation', 'بانتظار التأكيد', 'En attente'),
              };

  return (
    <div className={`mt-2 rounded-xl border p-3 space-y-2.5 ${statusMeta.border}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[12.5px] font-semibold text-white leading-snug">{action.title}</div>
          {action.summary && (
            <div className="text-[11.5px] text-white/75 mt-0.5 leading-snug">{action.summary}</div>
          )}
        </div>
        <span
          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap shrink-0 ${statusMeta.badge}`}
        >
          {statusMeta.icon}
          <span>{statusMeta.label}</span>
        </span>
      </div>

      {action.details.length > 0 && (
        <div className="rounded-lg bg-black/35 border border-white/[0.07] p-2 space-y-1">
          {action.details.map((d, idx) => (
            <div key={`${action.id}-d-${idx}`} className="flex items-start justify-between gap-2 text-[11px]">
              <span className="text-white/45 shrink-0">{d.label}</span>
              <span className="text-white/90 text-end break-words">{d.value}</span>
            </div>
          ))}
        </div>
      )}

      {Array.isArray(action.timetablePreview) && action.timetablePreview.length > 0 && (
        <div className="rounded-lg bg-black/35 border border-white/[0.07] p-2 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[10.5px] font-semibold text-[#FFD600]">
            <span>
              {copy(
                lang,
                `Proposed timetable (${action.timetablePreview.length} sessions)`,
                `الجدول المقترح (${action.timetablePreview.length} جلسة)`,
                `Emploi du temps proposé (${action.timetablePreview.length} séances)`,
              )}
            </span>
          </div>
          <div className="max-h-40 overflow-y-auto space-y-1 pe-0.5">
            {action.timetablePreview.map((slot, idx) => (
              <div
                key={`${action.id}-tt-${idx}`}
                className="flex items-start justify-between gap-2 rounded-md bg-white/[0.03] border border-white/[0.05] px-2 py-1 text-[10.5px]"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-white/90 font-medium truncate" dir="auto">
                    {slot.title}
                  </div>
                  <div className="text-white/45 truncate">
                    <span dir="auto">{slot.subjectName}</span>
                    {slot.breakMinutes > 0
                      ? ` · ${copy(lang, `${slot.breakMinutes}m break`, `استراحة ${slot.breakMinutes} د`, `pause ${slot.breakMinutes} min`)}`
                      : ''}
                  </div>
                </div>
                <div className="text-end shrink-0 tabular-nums path-ltr">
                  <div className="text-[#FFD600]/90 font-medium">{slot.taskDate}</div>
                  <div className="text-white/55">
                    {slot.startTime} · {slot.durationMinutes}m
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {action.attachmentName && (
        <div className="flex items-center gap-1.5 rounded-lg bg-black/30 border border-white/10 px-2.5 py-1.5 text-[11px] text-white/80">
          <Paperclip className="w-3.5 h-3.5 text-[#FFD600] shrink-0" />
          <span className="truncate flex-1">{action.attachmentName}</span>
          {action.attachmentSize ? (
            <span className="text-white/45 shrink-0 path-ltr">
              {formatAttachmentSize(action.attachmentSize)}
            </span>
          ) : null}
        </div>
      )}

      {action.resultMessage && action.status !== 'pending' && (
        <div className="text-[11.5px] leading-snug text-white/85 pt-0.5">{action.resultMessage}</div>
      )}

      {action.status === 'pending' && (
        <div className="flex items-center gap-2 pt-0.5">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onConfirm(action.id)}
            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#FFD600] text-[#080808] px-3 py-2 text-[12px] font-bold hover:bg-[#ffe033] disabled:opacity-60 transition cursor-pointer"
          >
            {isBusy ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{copy(lang, 'Executing…', 'جارٍ التنفيذ…', 'Exécution…')}</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{copy(lang, 'Confirm & Run', 'تأكيد وتنفيذ', 'Confirmer')}</span>
              </>
            )}
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onCancel(action.id)}
            className="rounded-lg border border-white/15 bg-white/[0.04] px-3 py-2 text-[12px] font-medium text-white/80 hover:bg-white/[0.1] disabled:opacity-50 transition cursor-pointer"
          >
            {copy(lang, 'Cancel', 'إلغاء', 'Annuler')}
          </button>
        </div>
      )}
    </div>
  );
}

export function VoltAssistant({ userId, role, currentView }: VoltAssistantProps) {
  const { language, isRtl } = useLanguage();
  const [isOpen, setIsOpen] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [aiConfigured, setAiConfigured] = useState(true);
  const [messages, setMessages] = useState<VoltMessage[]>([]);
  const [actionQuota, setActionQuota] = useState<VoltActionQuota | null>(null);
  const [draft, setDraft] = useState('');
  const [attachment, setAttachment] = useState<VoltAttachmentInput | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [mood, setMood] = useState<VoltMood>('idle');
  const [hasLoadedForUser, setHasLoadedForUser] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const moodTimerRef = useRef<number | null>(null);

  const canAttachFiles = role !== 'parent';

  const resetMoodLater = useCallback((delayMs: number) => {
    if (moodTimerRef.current) window.clearTimeout(moodTimerRef.current);
    moodTimerRef.current = window.setTimeout(() => setMood('idle'), delayMs);
  }, []);

  useEffect(() => {
    return () => {
      if (moodTimerRef.current) window.clearTimeout(moodTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setIsOpen(false);
    setMessages([]);
    setActionQuota(null);
    setAttachment(null);
    setErrorMsg(null);
    setHasLoadedForUser(null);
    setMood('idle');
    setConfirmClearOpen(false);
  }, [userId]);

  const loadState = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    const res = await fetchVoltState();
    setLoading(false);
    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }
    setAiConfigured(res.data.aiConfigured);
    setActionQuota(res.data.actionQuota);
    setMessages(res.data.messages);
    setHasLoadedForUser(userId);
  }, [userId]);

  useEffect(() => {
    if (isOpen && hasLoadedForUser !== userId) {
      void loadState();
    }
  }, [isOpen, hasLoadedForUser, userId, loadState]);

  useEffect(() => {
    if (!isOpen) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [isOpen, messages, sending]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);

  const handleOpenToggle = () => {
    if (isOpen) {
      setIsOpen(false);
      setConfirmClearOpen(false);
      return;
    }
    playPathSound('volt_greet');
    setIsOpen(true);
    setMood('greeting');
    resetMoodLater(2400);
    window.setTimeout(() => inputRef.current?.focus(), 140);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_CLIENT_UPLOAD_BYTES) {
      setErrorMsg(
        copy(
          language,
          'File is too large. Maximum allowed size is 10 MB.',
          'حجم الملف كبير جدًا. الحد الأقصى هو 10 ميجابايت.',
          'Fichier trop volumineux. La taille maximale est de 10 Mo.',
        ),
      );
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setErrorMsg(null);
        setAttachment({
          filename: file.name,
          mimeType: file.type || 'application/octet-stream',
          dataUrl: reader.result,
        });
      }
    };
    reader.onerror = () => {
      setErrorMsg(
        copy(
          language,
          'Could not read the selected file.',
          'تعذر قراءة الملف المحدد.',
          'Impossible de lire le fichier sélectionné.',
        ),
      );
    };
    reader.readAsDataURL(file);
  };

  const submitMessage = useCallback(
    async (textToSend: string) => {
      const trimmed = textToSend.trim();
      if (!trimmed || sending) return;

      setErrorMsg(null);
      setSending(true);
      setMood('thinking');
      setDraft('');
      const pendingAtt = canAttachFiles ? attachment : null;
      if (pendingAtt) setAttachment(null);

      const res = await sendVoltMessage({
        message: trimmed,
        clientMessageId: createClientMessageId(),
        currentView,
        attachment: pendingAtt,
      });

      setSending(false);

      if (!res.ok) {
        if (res.actionQuota) setActionQuota(res.actionQuota);
        if (res.aiConfigured === false) setAiConfigured(false);
        setDraft(trimmed);
        if (pendingAtt) setAttachment(pendingAtt);
        setErrorMsg(
          res.status === 429 && !res.inFlight
            ? formatVoltRateLimitMessage(language, res.retryAfterSeconds)
            : res.error,
        );
        setMood('idle');
        return;
      }

      setAiConfigured(true);
      setActionQuota(res.actionQuota);
      setMessages((prev) => [...prev, res.userMessage, res.assistantMessage]);
      const nextMood: VoltMood =
        res.assistantMessage.action ? 'excited' : res.assistantMessage.mood || 'responding';
      setMood(nextMood);
      playPathSound('volt_respond');
      resetMoodLater(2800);
    },
    [sending, canAttachFiles, attachment, currentView, language, resetMoodLater],
  );

  const handleConfirmAction = useCallback(
    async (actionId: string) => {
      if (busyActionId) return;
      setBusyActionId(actionId);
      setErrorMsg(null);
      setMood('thinking');
      const res = await confirmVoltAction(actionId);
      setBusyActionId(null);

      if (res.actionQuota) setActionQuota(res.actionQuota);

      if (!res.ok) {
        if (res.action) {
          setMessages((prev) =>
            prev.map((m) => (m.action?.id === actionId ? { ...m, action: res.action! } : m)),
          );
        }
        setErrorMsg(res.error);
        setMood('idle');
        return;
      }

      setMessages((prev) =>
        prev.map((m) => (m.action?.id === actionId ? { ...m, action: res.action } : m)),
      );
      setMood('celebrating');
      playPathSound('volt_success');
      resetMoodLater(3000);

      // Notify open PATH screens (Planner, Classrooms, Settings, SmartMark, Notifications, Parent) to live-refresh
      if (res.action.status === 'executed') {
        window.dispatchEvent(
          new CustomEvent(VOLT_ACTION_COMPLETED_EVENT, {
            detail: {
              action: res.action,
              refreshScopes: res.refreshScopes,
              extra: res.extra,
            },
          }),
        );
      }
    },
    [busyActionId, resetMoodLater],
  );

  const handleCancelAction = useCallback(
    async (actionId: string) => {
      if (busyActionId) return;
      setBusyActionId(actionId);
      setErrorMsg(null);
      const res = await cancelVoltAction(actionId);
      setBusyActionId(null);

      if (res.actionQuota) setActionQuota(res.actionQuota);
      if (!res.ok) {
        setErrorMsg(res.error);
        return;
      }
      setMessages((prev) =>
        prev.map((m) => (m.action?.id === actionId ? { ...m, action: res.action } : m)),
      );
    },
    [busyActionId],
  );

  const handleClear = async () => {
    if (clearing) return;
    setClearing(true);
    const res = await clearVoltHistory();
    setClearing(false);
    setConfirmClearOpen(false);
    if (!res.ok) {
      setErrorMsg(res.error);
      return;
    }
    setMessages([]);
    setActionQuota(res.actionQuota);
    setMood('greeting');
    resetMoodLater(2000);
  };

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submitMessage(draft);
    }
  };

  const starters = getStarterPrompts(language, role);
  const usedActions = actionQuota?.used ?? 0;
  const quotaLimit = actionQuota?.limit ?? 10;

  return (
    <div
      className={`fixed ${getVoltBottomOffsetClass(role)} ${
        isRtl ? 'left-3 sm:left-5' : 'right-3 sm:right-5'
      } z-40 flex flex-col ${isRtl ? 'items-start' : 'items-end'} pointer-events-none`}
    >
      {isOpen && (
        <section
          role="dialog"
          aria-label={copy(language, 'AI Volt Assistant', 'مساعد AI Volt', 'Assistant AI Volt')}
          dir={isRtl ? 'rtl' : 'ltr'}
          className={`pointer-events-auto mb-3 flex flex-col overflow-hidden rounded-2xl border border-[#FFD600]/25 bg-[#0D0D0D] shadow-[0_24px_64px_rgba(0,0,0,0.85)] transition-all duration-200 ${getVoltDialogMaxHeightClass(role)} ${
            isExpanded
              ? 'w-[calc(100vw-1.5rem)] sm:w-[540px] h-[min(76vh,680px)]'
              : 'w-[calc(100vw-1.5rem)] sm:w-[396px] h-[min(70vh,580px)]'
          }`}
        >
          {/* Header */}
          <header className="flex items-center justify-between gap-2 border-b border-white/[0.08] bg-[#121212] px-3.5 py-2.5 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-[#080808] border border-[#FFD600]/30 flex items-center justify-center shrink-0">
                <VoltMascot mood={mood} size={30} />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="font-display font-bold text-[14px] tracking-tight text-white">
                    AI VOLT
                  </span>
                  <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-white/[0.07] text-white/70">
                    {getRoleBadgeLabel(language, role)}
                  </span>
                </div>
                <p className="text-[11px] text-white/50 truncate tabular-nums">
                  {copy(
                    language,
                    `Actions used today: ${usedActions}/${quotaLimit}`,
                    `الإجراءات المستخدمة اليوم: ${usedActions}/${quotaLimit}`,
                    `Actions utilisées aujourd’hui : ${usedActions}/${quotaLimit}`,
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setIsExpanded((v) => !v)}
                aria-label={
                  isExpanded
                    ? copy(language, 'Compact size', 'تصغير النافذة', 'Réduire la taille')
                    : copy(language, 'Expand size', 'توسيع النافذة', 'Agrandir')
                }
                className="hidden sm:inline-flex w-8 h-8 rounded-lg items-center justify-center text-white/60 hover:text-white hover:bg-white/[0.08] transition cursor-pointer"
              >
                {isExpanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
              </button>
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={() => setConfirmClearOpen((v) => !v)}
                  aria-label={copy(language, 'Clear chat history', 'مسح سجل المحادثة', "Effacer l'historique")}
                  className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-white/60 hover:text-red-300 hover:bg-red-500/10 transition cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                aria-label={copy(language, 'Minimize AI Volt', 'تصغير AI Volt', 'Réduire AI Volt')}
                className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-white/60 hover:text-white hover:bg-white/[0.08] transition cursor-pointer"
              >
                <Minus className="w-4 h-4" />
              </button>
            </div>
          </header>

          {/* Clear Confirmation Banner */}
          {confirmClearOpen && (
            <div className="flex items-center justify-between gap-2 bg-red-500/10 border-b border-red-500/25 px-3.5 py-2 text-[11.5px] text-red-200 shrink-0">
              <span>
                {copy(
                  language,
                  'Clear conversation history? Your daily action count stays unchanged.',
                  'مسح المحادثة؟ سيبقى عداد الإجراءات اليومي كما هو.',
                  "Effacer l'historique ? Votre compteur quotidien d'actions reste inchangé.",
                )}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={clearing}
                  onClick={() => void handleClear()}
                  className="rounded-md bg-red-500 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-red-400 cursor-pointer"
                >
                  {copy(language, 'Clear', 'مسح', 'Effacer')}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearOpen(false)}
                  className="rounded-md border border-white/20 px-2 py-1 text-[11px] text-white/80 hover:bg-white/10 cursor-pointer"
                >
                  {copy(language, 'No', 'لا', 'Non')}
                </button>
              </div>
            </div>
          )}

          {/* Server AI Not Configured Banner */}
          {!aiConfigured && (
            <div className="flex items-start gap-2 bg-white/[0.05] border-b border-white/10 px-3.5 py-2 text-[11.5px] text-white/75 shrink-0">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#FFD600]" />
              <span>
                {copy(
                  language,
                  'AI responses are paused until the server AI key is configured.',
                  'ردود الذكاء الاصطناعي متوقفة مؤقتًا حتى يتم إعداد مفتاح الخادم.',
                  "Les réponses IA sont en pause jusqu'à la configuration du serveur.",
                )}
              </span>
            </div>
          )}

          {/* Messages Feed */}
          <div ref={scrollRef} className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3 bg-[#080808]">
            {loading ? (
              <div className="h-full flex flex-col items-center justify-center gap-2 text-white/50 text-[12.5px]">
                <Loader2 className="w-5 h-5 animate-spin text-[#FFD600]" />
                <span>{copy(language, 'Loading AI Volt…', 'جارٍ تحميل AI Volt…', 'Chargement…')}</span>
              </div>
            ) : messages.length === 0 ? (
              <div className="py-3 space-y-4">
                <div className="flex flex-col items-center text-center gap-2 pt-3">
                  <VoltMascot mood={mood} size={58} />
                  <h3 className="font-display font-bold text-[15px] text-white">
                    {copy(
                      language,
                      'How can I help today?',
                      'كيف يمكنني مساعدتك اليوم؟',
                      'Comment puis-je vous aider ?',
                    )}
                  </h3>
                  <p className="text-[12px] text-white/55 max-w-[300px] leading-relaxed">
                    {copy(
                      language,
                      'Ask questions, get explanations or tutorials, check your PATH info, or ask me to make updates for you — all in one chat.',
                      'اطرح أسئلتك، اطلب شروحات أو خطوات تعليمية، تابع بياناتك، أو اطلب تنفيذ تغييرات داخل PATH في محادثة واحدة.',
                      'Posez vos questions, obtenez des tutoriels, consultez vos données ou demandez des modifications dans PATH dans un seul chat.',
                    )}
                  </p>
                </div>

                <div className="space-y-1.5">
                  {starters.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={sending}
                      onClick={() => void submitMessage(prompt)}
                      className="w-full text-start rounded-xl border border-white/[0.09] bg-[#121212] px-3 py-2.5 text-[12px] text-white/85 hover:border-[#FFD600]/45 hover:bg-[#171717] disabled:opacity-50 transition cursor-pointer"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((msg) => {
                const isUser = msg.role === 'user';
                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                  >
                    {!isUser && (
                      <div className="flex items-center gap-1.5 mb-1 px-0.5 text-[10px] font-semibold uppercase tracking-wider text-white/40">
                        <span>AI Volt</span>
                      </div>
                    )}
                    <div
                      className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 ${
                        isUser
                          ? 'bg-[#FFD600] text-[#080808] font-medium'
                          : 'bg-[#121212] border border-white/[0.08] text-white/90'
                      }`}
                    >
                      {isUser ? (
                        <div dir="auto" className="text-[13px] leading-[1.45] whitespace-pre-wrap break-words">
                          {msg.content}
                        </div>
                      ) : (
                        <>
                          <SafeMessageText text={msg.content} />
                          {msg.action && (
                            <ActionConfirmationCard
                              action={msg.action}
                              lang={language}
                              busyActionId={busyActionId}
                              onConfirm={(id) => void handleConfirmAction(id)}
                              onCancel={(id) => void handleCancelAction(id)}
                            />
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}

            {sending && (
              <div className="flex items-center gap-2 rounded-2xl bg-[#121212] border border-white/[0.08] px-3.5 py-2.5 w-fit text-[12px] text-white/65">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#FFD600]" />
                <span>
                  {copy(language, 'Thinking…', 'جارٍ التفكير…', 'Réflexion…')}
                </span>
              </div>
            )}
          </div>

          {/* Error Banner */}
          {errorMsg && (
            <div className="flex items-center justify-between gap-2 border-t border-red-500/25 bg-red-500/10 px-3.5 py-2 text-[11.5px] text-red-200 shrink-0">
              <span className="leading-snug flex-1">{errorMsg}</span>
              <button
                type="button"
                onClick={() => setErrorMsg(null)}
                className="text-red-200/70 hover:text-white cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Composer */}
          <footer className="border-t border-white/[0.08] bg-[#121212] p-2.5 space-y-2 shrink-0">
            {canAttachFiles && attachment && (
              <div className="flex items-center gap-2 rounded-lg border border-[#FFD600]/35 bg-[#FFD600]/[0.08] px-2.5 py-1.5 text-[11.5px] text-white">
                <Paperclip className="w-3.5 h-3.5 text-[#FFD600] shrink-0" />
                <span className="truncate flex-1">{attachment.filename}</span>
                <button
                  type="button"
                  onClick={() => setAttachment(null)}
                  className="text-white/60 hover:text-white cursor-pointer shrink-0"
                  aria-label={copy(language, 'Remove file', 'إزالة الملف', 'Retirer')}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <div className="flex items-end gap-1.5">
              {canAttachFiles && (
                <>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept={ACCEPTED_FILE_TYPES}
                    className="hidden"
                    onChange={handleFileChange}
                  />
                  <button
                    type="button"
                    disabled={sending}
                    onClick={() => fileInputRef.current?.click()}
                    title={copy(
                      language,
                      'Attach exam or document (PDF, image, DOC/DOCX, TXT)',
                      'إرفاق امتحان أو مستند',
                      'Joindre un examen ou document',
                    )}
                    aria-label={copy(language, 'Attach file', 'إرفاق ملف', 'Joindre un fichier')}
                    className="w-10 h-10 rounded-xl border border-white/10 bg-[#080808] inline-flex items-center justify-center text-white/70 hover:text-[#FFD600] hover:border-[#FFD600]/40 disabled:opacity-40 transition shrink-0 cursor-pointer"
                  >
                    <Paperclip className="w-4 h-4" />
                  </button>
                </>
              )}

              <textarea
                ref={inputRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={handleComposerKeyDown}
                rows={1}
                maxLength={1800}
                disabled={sending}
                placeholder={copy(
                  language,
                  'Message AI Volt…',
                  'اكتب رسالتك إلى AI Volt…',
                  'Écrire à AI Volt…',
                )}
                className="flex-1 resize-none rounded-xl border border-white/10 bg-[#080808] px-3 py-2.5 text-[13px] text-white placeholder:text-white/35 focus:border-[#FFD600]/55 focus:outline-none disabled:opacity-50 max-h-24"
              />

              <button
                type="button"
                disabled={sending || !draft.trim()}
                onClick={() => void submitMessage(draft)}
                aria-label={copy(language, 'Send message', 'إرسال الرسالة', 'Envoyer')}
                className="w-10 h-10 rounded-xl bg-[#FFD600] text-[#080808] inline-flex items-center justify-center hover:bg-[#ffe033] disabled:opacity-35 transition shrink-0 cursor-pointer"
              >
                <Send className={`w-4 h-4 ${isRtl ? 'rotate-180' : ''}`} />
              </button>
            </div>
          </footer>
        </section>
      )}

      {/* Floating Trigger Button */}
      <button
        type="button"
        onClick={handleOpenToggle}
        aria-label={
          isOpen
            ? copy(language, 'Close AI Volt', 'إغلاق AI Volt', 'Fermer AI Volt')
            : copy(language, 'Open AI Volt Assistant', 'افتح مساعد AI Volt', 'Ouvrir AI Volt')
        }
        className="pointer-events-auto group relative flex items-center gap-2 rounded-full border border-[#FFD600]/45 bg-[#121212] p-1.5 pe-3.5 shadow-[0_12px_36px_rgba(0,0,0,0.65)] hover:border-[#FFD600] hover:bg-[#171717] transition cursor-pointer"
      >
        <div className="w-10 h-10 rounded-full bg-[#080808] flex items-center justify-center border border-[#FFD600]/30 shrink-0">
          <VoltMascot mood={isOpen ? 'responding' : mood} size={32} />
        </div>
        <div className="flex flex-col items-start leading-tight">
          <span className="font-display font-bold text-[12px] tracking-wide text-white">
            AI VOLT
          </span>
          <span className="text-[10px] text-[#FFD600] font-medium tabular-nums">
            {actionQuota
              ? copy(
                  language,
                  `${actionQuota.used}/${actionQuota.limit} actions`,
                  `${actionQuota.used}/${actionQuota.limit} إجراءات`,
                  `${actionQuota.used}/${actionQuota.limit} actions`,
                )
              : copy(language, 'Ready', 'جاهز', 'Prêt')}
          </span>
        </div>
      </button>
    </div>
  );
}
