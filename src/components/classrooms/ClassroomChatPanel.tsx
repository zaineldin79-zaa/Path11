import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import {
  Camera,
  FileText,
  Megaphone,
  Paperclip,
  Pin,
  Reply,
  Send,
  Settings2,
  X,
} from 'lucide-react';
import { AvatarBadge } from '../groups/AvatarBadge';
import {
  fetchClassroomMessages,
  formatFileSize,
  readSafeAttachmentFile,
  sendClassroomMessage,
  togglePinClassroomMessage,
  updateClassroomSettings,
} from '../../lib/classroomApi';
import type {
  AttachmentPayload,
  ClassroomMessage,
  ClassroomSummary,
} from '../../lib/classroomApi';
import { PathScanModal } from '../scanner/PathScanModal';
import { useLanguage } from '../../lib/languageContext';
import { formatLocalizedDate } from '../../lib/i18n';
import { useVoltActionRefresh } from '../../lib/voltApi';

interface ClassroomChatPanelProps {
  classroom: ClassroomSummary;
  isTeacher: boolean;
  onClassroomUpdated: (patch: Partial<ClassroomSummary>) => void;
}

export function ClassroomChatPanel({
  classroom,
  isTeacher,
  onClassroomUpdated,
}: ClassroomChatPanelProps) {
  const { tx, language } = useLanguage();
  const [messages, setMessages] = useState<ClassroomMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [isAnnouncement, setIsAnnouncement] = useState(false);
  const [replyTo, setReplyTo] = useState<ClassroomMessage | null>(null);
  const [attachments, setAttachments] = useState<AttachmentPayload[]>([]);
  const [sending, setSending] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadMessages = async () => {
    setError(null);
    const res = await fetchClassroomMessages(classroom.id);
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setMessages(res.messages);
    onClassroomUpdated({ unreadCount: 0 });
  };

  useEffect(() => {
    setLoading(true);
    void loadMessages();
  }, [classroom.id]);

  useVoltActionRefresh(['classrooms'], (detail) => {
    const actionType = detail.action?.actionType;
    if (actionType !== 'upload_classroom_file' && actionType !== 'create_classroom_announcement') {
      return;
    }
    const targetClassroomId = detail.extra?.classroomId;
    if (typeof targetClassroomId === 'string' && targetClassroomId && targetClassroomId !== classroom.id) {
      return;
    }
    void loadMessages();
  });

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length === 0) return;

    setError(null);
    const next: AttachmentPayload[] = [...attachments];
    for (const file of files) {
      if (next.length >= 3) {
        setError(tx('You can attach up to 3 files per message.', 'يمكنك إرفاق ما يصل إلى 3 ملفات في كل رسالة.'));
        break;
      }
      const res = await readSafeAttachmentFile(file);
      if (!res.ok) {
        setError(res.error);
        break;
      }
      next.push(res.attachment);
    }
    setAttachments(next);
  };

  const handleSend = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft.trim() && attachments.length === 0) return;
    setSending(true);
    setError(null);
    const res = await sendClassroomMessage(classroom.id, {
      body: draft.trim(),
      isAnnouncement: isTeacher && isAnnouncement,
      replyToId: replyTo?.id ?? null,
      attachments,
    });
    setSending(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setDraft('');
    setIsAnnouncement(false);
    setReplyTo(null);
    setAttachments([]);
    void loadMessages();
  };

  const handleTogglePin = async (msgId: string) => {
    const res = await togglePinClassroomMessage(classroom.id, msgId);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, isPinned: res.data.isPinned } : m)),
    );
  };

  const handleSettingToggle = async (
    key: 'allowStudentMessages' | 'allowStudentAttachments',
    value: boolean,
  ) => {
    const res = await updateClassroomSettings(classroom.id, { [key]: value });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    onClassroomUpdated({
      allowStudentMessages: res.data.allowStudentMessages,
      allowStudentAttachments: res.data.allowStudentAttachments,
    });
  };

  const pinnedMessages = messages.filter((m) => m.isPinned);
  const canSend = isTeacher || classroom.allowStudentMessages;
  const canAttach = isTeacher || classroom.allowStudentAttachments;

  return (
    <div className="space-y-4">
      {/* Header controls */}
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] text-[#9A9A9A]">
          {tx('Classroom group chat', 'الدردشة الجماعية للفصل')} ·{' '}
          <span className="path-ltr">{classroom.memberCount} / {classroom.maxMembers}</span>{' '}
          {tx('members', 'عضو')}
        </p>
        {isTeacher && (
          <button
            type="button"
            onClick={() => setShowSettings((prev) => !prev)}
            className="min-h-[38px] px-3 rounded-xl bg-[#151515] border border-[#262626] text-[12.5px] font-medium text-white flex items-center gap-1.5 cursor-pointer hover:border-[#3A3A3A]"
          >
            <Settings2 className="w-3.5 h-3.5 text-[#FFD600]" />
            <span>{tx('Settings', 'الإعدادات')}</span>
          </button>
        )}
      </div>

      {isTeacher && showSettings && (
        <div className="rounded-2xl bg-[#111111] border border-[#262626] p-4 space-y-3">
          <p className="text-[13px] font-semibold text-white">
            {tx('Communication settings', 'إعدادات التواصل')}
          </p>
          <label className="flex items-center justify-between gap-3 text-[13.5px] text-[#CFCFCF] cursor-pointer">
            <span>{tx('Allow students to send messages', 'السماح للطلاب بإرسال الرسائل')}</span>
            <input
              type="checkbox"
              checked={classroom.allowStudentMessages}
              onChange={(e) => void handleSettingToggle('allowStudentMessages', e.target.checked)}
              className="w-4 h-4 accent-[#FFD600]"
            />
          </label>
          <label className="flex items-center justify-between gap-3 text-[13.5px] text-[#CFCFCF] cursor-pointer">
            <span>{tx('Allow students to share attachments', 'السماح للطلاب بمشاركة المرفقات')}</span>
            <input
              type="checkbox"
              checked={classroom.allowStudentAttachments}
              onChange={(e) => void handleSettingToggle('allowStudentAttachments', e.target.checked)}
              className="w-4 h-4 accent-[#FFD600]"
            />
          </label>
        </div>
      )}

      {/* Pinned messages */}
      {pinnedMessages.length > 0 && (
        <div className="rounded-2xl bg-[#141106] border border-[#FFD600]/35 p-3.5 space-y-2">
          <div className="flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-[0.06em] rtl:tracking-normal text-[#FFD600]">
            <Pin className="w-3.5 h-3.5" />
            <span>{tx('Pinned', 'مثبتة')}</span>
          </div>
          {pinnedMessages.map((pm) => (
            <div key={pm.id} className="text-[13px] text-white/90 leading-[1.45]">
              <span className="font-semibold text-white" dir="auto">{pm.senderDisplayName}: </span>
              <span dir="auto">{pm.body || tx(`${pm.attachments.length} attachment(s)`, `${pm.attachments.length} مرفق`)}</span>
            </div>
          ))}
        </div>
      )}

      {error && (
        <p role="alert" className="text-[13px] text-[#FF7A7A]">
          {error}
        </p>
      )}

      {/* Messages feed */}
      <div className="space-y-3 max-h-[420px] overflow-y-auto pe-1">
        {loading ? (
          <p className="py-10 text-center text-[14px] text-[#8C8C8C]">
            {tx('Loading messages…', 'جارٍ تحميل الرسائل…')}
          </p>
        ) : messages.length === 0 ? (
          <div className="rounded-2xl bg-[#111111] border border-[#222222] px-5 py-8 text-center">
            <p className="text-[14px] text-[#9A9A9A]">
              {isTeacher
                ? tx('No messages yet. Post a welcome note or announcement.', 'لا توجد رسائل بعد. انشر رسالة ترحيب أو إعلانًا.')
                : tx('No messages yet. Start the conversation.', 'لا توجد رسائل بعد. ابدأ المحادثة.')}
            </p>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`rounded-2xl p-3.5 border ${
                msg.isAnnouncement
                  ? 'bg-[#171306] border-[#FFD600]/50'
                  : msg.isSelf
                    ? 'bg-[#181818] border-[#2E2E2E]'
                    : 'bg-[#111111] border-[#222222]'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <AvatarBadge
                    name={msg.senderDisplayName}
                    imageUrl={msg.senderAvatarUrl}
                    style={msg.senderRole === 'teacher' ? 'gold' : 'obsidian'}
                    size="sm"
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[13.5px] font-semibold text-white truncate" dir="auto">
                        {msg.senderDisplayName}
                      </span>
                      {msg.senderRole === 'teacher' && (
                        <span className="text-[11px] font-semibold text-[#FFD600]">
                          {tx('Teacher', 'معلم')}
                        </span>
                      )}
                      {msg.isAnnouncement && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#FFD600]">
                          <Megaphone className="w-3 h-3" />
                          {tx('Announcement', 'إعلان')}
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] text-[#7A7A7A]">
                      {formatLocalizedDate(msg.createdAt, language, {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {canSend && (
                    <button
                      type="button"
                      onClick={() => setReplyTo(msg)}
                      aria-label={tx('Reply to message', 'الرد على الرسالة')}
                      className="w-8 h-8 rounded-lg flex items-center justify-center text-[#8C8C8C] hover:text-white hover:bg-[#222222] cursor-pointer"
                    >
                      <Reply className="w-3.5 h-3.5 rtl:scale-x-[-1]" />
                    </button>
                  )}
                  {isTeacher && (
                    <button
                      type="button"
                      onClick={() => void handleTogglePin(msg.id)}
                      aria-label={msg.isPinned ? tx('Unpin message', 'إلغاء تثبيت الرسالة') : tx('Pin message', 'تثبيت الرسالة')}
                      className={`w-8 h-8 rounded-lg flex items-center justify-center cursor-pointer hover:bg-[#222222] ${
                        msg.isPinned ? 'text-[#FFD600]' : 'text-[#8C8C8C] hover:text-white'
                      }`}
                    >
                      <Pin className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {msg.replyTo && (
                <div className="mt-2.5 ps-3 border-s-2 border-[#FFD600]/40 text-[12px] text-[#9A9A9A]">
                  <span className="font-medium text-[#CFCFCF]" dir="auto">{msg.replyTo.senderName}: </span>
                  <span className="truncate" dir="auto">{msg.replyTo.bodySnippet}</span>
                </div>
              )}

              {msg.body && (
                <p dir="auto" className="mt-2.5 text-[14px] leading-[1.5] text-white whitespace-pre-wrap break-words">
                  {msg.body}
                </p>
              )}

              {msg.attachments.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {msg.attachments.map((att) =>
                    att.mimeType.startsWith('image/') ? (
                      <a
                        key={att.id}
                        href={att.dataUrl}
                        download={att.filename}
                        className="block rounded-xl overflow-hidden border border-[#2C2C2C] max-w-[180px]"
                      >
                        <img
                          src={att.dataUrl}
                          alt={att.filename}
                          className="w-full h-auto max-h-[140px] object-cover"
                        />
                      </a>
                    ) : (
                      <a
                        key={att.id}
                        href={att.dataUrl}
                        download={att.filename}
                        className="inline-flex items-center gap-2 rounded-xl bg-[#1C1C1C] border border-[#2C2C2C] px-3 py-2 text-[12.5px] text-white hover:border-[#FFD600]/50"
                      >
                        <FileText className="w-4 h-4 text-[#FFD600] shrink-0" />
                        <span className="truncate max-w-[160px] path-ltr">{att.filename}</span>
                        <span className="text-[#8C8C8C] path-ltr">{formatFileSize(att.sizeBytes)}</span>
                      </a>
                    ),
                  )}
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {/* Composer */}
      {canSend ? (
        <form onSubmit={handleSend} className="rounded-2xl bg-[#111111] border border-[#262626] p-3 space-y-2.5">
          {replyTo && (
            <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-[#191919] text-[12px] text-[#B5B5B5]">
              <span className="truncate">
                {tx('Replying to', 'الرد على')}{' '}
                <strong className="text-white" dir="auto">{replyTo.senderDisplayName}</strong>
              </span>
              <button
                type="button"
                onClick={() => setReplyTo(null)}
                className="text-[#8C8C8C] hover:text-white cursor-pointer"
                aria-label={tx('Cancel reply', 'إلغاء الرد')}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {attachments.map((att, idx) => (
                <div
                  key={`${att.filename}-${idx}`}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1C1C] border border-[#2E2E2E] px-2.5 py-1 text-[12px] text-white"
                >
                  <Paperclip className="w-3 h-3 text-[#FFD600]" />
                  <span className="truncate max-w-[120px] path-ltr">{att.filename}</span>
                  <button
                    type="button"
                    onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                    className="text-[#8C8C8C] hover:text-white cursor-pointer"
                    aria-label={tx('Remove attachment', 'إزالة المرفق')}
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <textarea
            dir="auto"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={
              isTeacher && isAnnouncement
                ? tx('Write a classroom announcement…', 'اكتب إعلانًا للفصل…')
                : tx('Message this classroom…', 'اكتب رسالة لهذا الفصل…')
            }
            rows={2}
            maxLength={2000}
            className="w-full bg-transparent text-[14px] text-white placeholder-[#737373] resize-none focus:outline-none"
          />

          <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              {canAttach && (
                <>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,application/pdf,text/plain"
                    multiple
                    className="hidden"
                    onChange={(e) => void handleFileChange(e)}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-[38px] px-3 rounded-xl bg-[#1A1A1A] border border-[#2C2C2C] text-[12.5px] text-[#CFCFCF] flex items-center gap-1.5 cursor-pointer hover:text-white"
                  >
                    <Paperclip className="w-3.5 h-3.5 text-[#FFD600]" />
                    <span>{tx('Attach', 'إرفاق')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setScannerOpen(true)}
                    className="min-h-[38px] px-3 rounded-xl bg-[#FFD600] text-black text-[12.5px] font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    <span>{tx('Scan', 'مسح')}</span>
                  </button>
                </>
              )}

              {isTeacher && (
                <button
                  type="button"
                  onClick={() => setIsAnnouncement((prev) => !prev)}
                  className={`min-h-[38px] px-3 rounded-xl border text-[12.5px] font-medium flex items-center gap-1.5 cursor-pointer transition-colors ${
                    isAnnouncement
                      ? 'bg-[#FFD600]/15 border-[#FFD600] text-[#FFD600]'
                      : 'bg-[#1A1A1A] border-[#2C2C2C] text-[#A3A3A3] hover:text-white'
                  }`}
                >
                  <Megaphone className="w-3.5 h-3.5" />
                  <span>{tx('Announcement', 'إعلان')}</span>
                </button>
              )}
            </div>

            <button
              type="submit"
              disabled={sending || (!draft.trim() && attachments.length === 0)}
              className="min-h-[40px] px-4 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] disabled:opacity-45 text-black font-display font-bold text-[13.5px] flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
            >
              <Send className="w-3.5 h-3.5 rtl:scale-x-[-1]" />
              <span>{sending ? tx('Sending…', 'جارٍ الإرسال…') : tx('Send', 'إرسال')}</span>
            </button>
          </div>
        </form>
      ) : (
        <div className="rounded-2xl bg-[#111111] border border-[#222222] px-4 py-3 text-[13px] text-[#9A9A9A] text-center">
          {tx('Student messages are currently paused by the teacher.', 'تم إيقاف رسائل الطلاب مؤقتًا من قِبل المعلم.')}
        </div>
      )}

      {scannerOpen && (
        <PathScanModal
          title={tx('Scan Document to Chat', 'مسح مستند وإرفاقه بالدردشة')}
          subtitle={tx(
            'Optimized multi-page PDF sized for classroom chat (max 580 KB)',
            'ملف PDF متعدد الصفحات محسّن لدردشة الفصل (الحد الأقصى 580 كيلوبايت)',
          )}
          submitLabel={tx('Attach Scanned PDF', 'إرفاق ملف PDF الممسوح')}
          maxBytes={560_000}
          onClose={() => setScannerOpen(false)}
          onComplete={async (result) => {
            if (attachments.length >= 3) {
              setError(tx('You can attach up to 3 files per message.', 'يمكنك إرفاق ما يصل إلى 3 ملفات في كل رسالة.'));
              return;
            }
            const res = await readSafeAttachmentFile(result.pdfFile);
            if (!res.ok) {
              setError(res.error);
              throw new Error(res.error);
            }
            setAttachments((prev) => [...prev, res.attachment]);
          }}
        />
      )}
    </div>
  );
}
