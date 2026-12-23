import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { AvatarBadge } from '../groups/AvatarBadge';
import { ClassroomChatPanel } from './ClassroomChatPanel';
import { ClassroomHomeworkPanel } from './ClassroomHomeworkPanel';
import { ClassroomExamsPanel } from './ClassroomExamsPanel';
import { ClassroomLeaderboardPanel } from './ClassroomLeaderboardPanel';
import {
  fetchClassroomDetail,
  regenerateClassroomInvite,
  removeClassroomMember,
  revokeClassroomInvite,
} from '../../lib/classroomApi';
import type {
  ClassroomInvitation,
  ClassroomMember,
  ClassroomSummary,
} from '../../lib/classroomApi';
import { useLanguage } from '../../lib/languageContext';
import { useVoltActionRefresh } from '../../lib/voltApi';

type DetailTab = 'chat' | 'homework' | 'exams' | 'members' | 'leaderboard';

interface ClassroomDetailViewProps {
  classroomId: string;
  initialTab?: DetailTab;
  onBack: () => void;
}

export function ClassroomDetailView({
  classroomId,
  initialTab = 'chat',
  onBack,
}: ClassroomDetailViewProps) {
  const { tx } = useLanguage();
  const [tab, setTab] = useState<DetailTab>(initialTab);
  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, classroomId]);
  const [classroom, setClassroom] = useState<ClassroomSummary | null>(null);
  const [members, setMembers] = useState<ClassroomMember[]>([]);
  const [invitation, setInvitation] = useState<ClassroomInvitation | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<'code' | 'link' | null>(null);

  const loadDetail = async () => {
    setError(null);
    const res = await fetchClassroomDetail(classroomId);
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setClassroom(res.classroom);
    setMembers(res.members);
    setInvitation(res.invitation);
  };

  useEffect(() => {
    setLoading(true);
    void loadDetail();
  }, [classroomId]);

  useVoltActionRefresh(['classrooms'], (detail) => {
    const targetClassroomId = detail.extra?.classroomId;
    if (typeof targetClassroomId === 'string' && targetClassroomId && targetClassroomId !== classroomId) {
      return;
    }
    void loadDetail();
  });

  const copyText = async (text: string, field: 'code' | 'link') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(null), 1600);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleRegenerateInvite = async () => {
    const res = await regenerateClassroomInvite(classroomId);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setInvitation(res.invitation);
  };

  const handleRevokeInvite = async () => {
    if (!invitation) return;
    const res = await revokeClassroomInvite(classroomId, invitation.id);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setInvitation(null);
  };

  const handleRemoveMember = async (memberId: string) => {
    const res = await removeClassroomMember(classroomId, memberId);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    void loadDetail();
  };

  if (loading) {
    return (
      <p className="py-12 text-center text-[14px] text-[#8C8C8C]">
        {tx('Loading classroom…', 'جارٍ تحميل الفصل الدراسي…')}
      </p>
    );
  }

  if (!classroom) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 text-[14px] text-[#A3A3A3] hover:text-white cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4 rtl:rotate-180" />
          <span>{tx('Back', 'رجوع')}</span>
        </button>
        <p role="alert" className="text-[14px] text-[#FF7A7A]">
          {error || tx('Classroom not found.', 'لم يتم العثور على الفصل الدراسي.')}
        </p>
      </div>
    );
  }

  const isTeacher = classroom.role === 'teacher';

  return (
    <div className="space-y-5">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-2 min-h-[38px] text-[14px] text-[#A3A3A3] hover:text-white cursor-pointer"
      >
        <ArrowLeft className="w-4 h-4 rtl:rotate-180" />
        <span>{tx('All Classrooms', 'كل الفصول الدراسية')}</span>
      </button>

      {/* Classroom identity header */}
      <div className="rounded-3xl bg-[#111111] border border-[#242424] p-5 flex items-start justify-between gap-4">
        <div className="flex items-center gap-3.5 min-w-0">
          <AvatarBadge
            name={classroom.name}
            imageUrl={classroom.avatarUrl}
            style={classroom.avatarStyle}
            size="md"
          />
          <div className="min-w-0 space-y-0.5">
            <h2 className="font-display font-bold text-[20px] leading-[1.2] text-white truncate" dir="auto">
              {classroom.name}
            </h2>
            {classroom.subject && (
              <p className="text-[13px] text-[#FFD600]" dir="auto">{classroom.subject}</p>
            )}
            <p className="text-[12.5px] text-[#9A9A9A] tabular-nums">
              <span className="path-ltr">{classroom.memberCount} / {classroom.maxMembers}</span>{' '}
              {tx('members', 'عضو')} ·{' '}
              {tx(`${classroom.remainingSpots} spaces left`, `${classroom.remainingSpots} مكان متاح`)}
            </p>
          </div>
        </div>
        <span className="text-[11.5px] font-semibold uppercase tracking-[0.05em] rtl:tracking-normal text-[#FFD600] shrink-0">
          {isTeacher ? tx('Teacher', 'معلم') : tx('Student', 'طالب')}
        </span>
      </div>

      {/* Horizontal tabs */}
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {(
          [
            { id: 'chat', label: tx('Chat', 'الدردشة') },
            { id: 'homework', label: tx('Homework', 'الواجبات') },
            { id: 'exams', label: tx('Exams', 'الامتحانات') },
            { id: 'members', label: tx('Members', 'الأعضاء') },
            { id: 'leaderboard', label: tx('Leaderboard', 'التصنيف') },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`min-h-[40px] px-4 rounded-xl text-[13px] font-semibold whitespace-nowrap cursor-pointer transition-colors ${
              tab === item.id
                ? 'bg-[#FFD600] text-black'
                : 'bg-[#121212] border border-[#242424] text-[#A3A3A3] hover:text-white'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {error && (
        <p role="alert" className="text-[13px] text-[#FF7A7A]">
          {error}
        </p>
      )}

      {tab === 'chat' && (
        <ClassroomChatPanel
          classroom={classroom}
          isTeacher={isTeacher}
          onClassroomUpdated={(patch) =>
            setClassroom((prev) => (prev ? { ...prev, ...patch } : prev))
          }
        />
      )}

      {tab === 'homework' && (
        <ClassroomHomeworkPanel classroomId={classroom.id} isTeacher={isTeacher} />
      )}

      {tab === 'exams' && (
        <ClassroomExamsPanel classroomId={classroom.id} isTeacher={isTeacher} />
      )}

      {tab === 'leaderboard' && (
        <ClassroomLeaderboardPanel classroomId={classroom.id} />
      )}

      {tab === 'members' && (
        <div className="space-y-4">
          {isTeacher && (
            <div className="rounded-2xl bg-[#111111] border border-[#262626] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <p className="font-display font-bold text-[15px] text-white">
                  {tx('Classroom Invitation', 'دعوة الفصل الدراسي')}
                </p>
                <button
                  type="button"
                  onClick={() => void handleRegenerateInvite()}
                  className="min-h-[34px] px-2.5 rounded-lg bg-[#1A1A1A] border border-[#2C2C2C] text-[12px] text-[#CFCFCF] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-[#FFD600]" />
                  <span>{tx('New code', 'رمز جديد')}</span>
                </button>
              </div>

              {invitation ? (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2 rounded-xl bg-[#171717] border border-[#2C2C2C] px-3.5 py-2.5">
                    <span className="font-mono font-bold text-[16px] tracking-[0.08em] text-[#FFD600] path-ltr">
                      {invitation.code}
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyText(invitation.code, 'code')}
                      className="min-h-[34px] px-2.5 rounded-lg bg-[#242424] text-[12px] text-white inline-flex items-center gap-1 cursor-pointer"
                    >
                      {copiedField === 'code' ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[#FFD600]" />
                          <span>{tx('Copied', 'تم النسخ')}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>{tx('Copy code', 'نسخ الرمز')}</span>
                        </>
                      )}
                    </button>
                  </div>

                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => void copyText(invitation.inviteUrl, 'link')}
                      className="flex-1 min-h-[40px] px-3 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[13px] cursor-pointer"
                    >
                      {copiedField === 'link'
                        ? tx('Invite link copied', 'تم نسخ رابط الدعوة')
                        : tx('Copy invite link', 'نسخ رابط الدعوة')}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRevokeInvite()}
                      className="min-h-[40px] px-3 rounded-xl bg-[#1C1414] border border-[#442424] text-[#FF8A8A] text-[12.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
                    >
                      <ShieldAlert className="w-3.5 h-3.5" />
                      <span>{tx('Revoke', 'إلغاء')}</span>
                    </button>
                  </div>
                </div>
              ) : (
                <p className="text-[13px] text-[#9A9A9A]">
                  {tx(
                    'No active invitation. Generate a new code to invite students.',
                    'لا توجد دعوة نشطة. أنشئ رمزًا جديدًا لدعوة الطلاب.',
                  )}
                </p>
              )}
            </div>
          )}

          <ul className="space-y-2.5">
            {members.map((member) => (
              <li
                key={member.id}
                className="rounded-2xl bg-[#111111] border border-[#222222] p-3.5 flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <AvatarBadge
                    name={member.displayName}
                    imageUrl={member.avatarUrl}
                    style={member.role === 'teacher' ? 'gold' : 'obsidian'}
                    size="sm"
                  />
                  <div className="min-w-0">
                    <p className="font-semibold text-[14px] text-white truncate">
                      <span dir="auto">{member.displayName}</span>
                      {member.isSelf ? ` ${tx('(You)', '(أنت)')}` : ''}
                    </p>
                    <p className="text-[12px] text-[#8C8C8C]">
                      <span className="path-ltr">@{member.username}</span> ·{' '}
                      {member.role === 'teacher' ? tx('Teacher', 'معلم') : tx('Student', 'طالب')}
                    </p>
                  </div>
                </div>
                {isTeacher && !member.isSelf && (
                  <button
                    type="button"
                    onClick={() => void handleRemoveMember(member.id)}
                    aria-label={tx(`Remove ${member.displayName}`, `إزالة ${member.displayName}`)}
                    className="w-9 h-9 rounded-xl bg-[#1A1A1A] border border-[#2C2C2C] flex items-center justify-center text-[#9A9A9A] hover:text-[#FF7A7A] cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
