import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { ChevronRight, GraduationCap, Link2, Plus, X } from 'lucide-react';
import { AvatarBadge } from '../groups/AvatarBadge';
import { ClassroomDetailView } from './ClassroomDetailView';
import {
  createClassroom,
  fetchClassrooms,
  joinClassroom,
  previewClassroomInvite,
} from '../../lib/classroomApi';
import type { ClassroomPreview, ClassroomSummary } from '../../lib/classroomApi';
import type { PublicUser } from '../../lib/authApi';
import { useLanguage } from '../../lib/languageContext';
import { useVoltActionRefresh } from '../../lib/voltApi';

type DetailTab = 'chat' | 'homework' | 'exams' | 'members' | 'leaderboard';

interface ClassroomsHubProps {
  user: PublicUser;
  initialClassroomId?: string | null;
  initialDetailTab?: DetailTab | null;
  onInitialNavigationConsumed?: () => void;
}

export function ClassroomsHub({
  user,
  initialClassroomId = null,
  initialDetailTab = null,
  onInitialNavigationConsumed,
}: ClassroomsHubProps) {
  const { tx } = useLanguage();
  const isTeacher = user.userType === 'teacher';
  const [classrooms, setClassrooms] = useState<ClassroomSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(initialClassroomId);
  const [selectedInitialTab, setSelectedInitialTab] = useState<DetailTab>(
    initialDetailTab ?? 'chat',
  );

  // Teacher create modal state
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [creating, setCreating] = useState(false);

  // Student join modal state
  const [showJoin, setShowJoin] = useState(false);
  const [inviteInput, setInviteInput] = useState('');
  const [preview, setPreview] = useState<ClassroomPreview | null>(null);
  const [previewMsg, setPreviewMsg] = useState<string | null>(null);
  const [previewStatus, setPreviewStatus] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);

  const loadClassrooms = async () => {
    setError(null);
    const res = await fetchClassrooms();
    setLoading(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setClassrooms(res.classrooms);
  };

  useEffect(() => {
    void loadClassrooms();
  }, []);

  useVoltActionRefresh(
    ['classrooms', 'smartmark'],
    () => {
      if (!selectedId) {
        void loadClassrooms();
      }
    },
    user.userType === 'student' || user.userType === 'teacher',
  );

  useEffect(() => {
    if (!initialClassroomId) return;
    setSelectedId(initialClassroomId);
    setSelectedInitialTab(initialDetailTab ?? 'chat');
    onInitialNavigationConsumed?.();
  }, [initialClassroomId, initialDetailTab, onInitialNavigationConsumed]);

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    setCreating(true);
    setError(null);
    const res = await createClassroom({
      name: name.trim(),
      subject: subject.trim() || undefined,
      description: description.trim() || undefined,
    });
    setCreating(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setClassrooms((prev) => [res.classroom, ...prev]);
    setName('');
    setSubject('');
    setDescription('');
    setShowCreate(false);
    setSelectedId(res.classroom.id);
  };

  const handleCheckInvite = async (event: FormEvent) => {
    event.preventDefault();
    if (!inviteInput.trim()) return;
    setPreviewMsg(null);
    setPreview(null);
    const res = await previewClassroomInvite({ input: inviteInput.trim() });
    if (!res.ok) {
      setPreviewStatus('invalid');
      setPreviewMsg(res.error);
      return;
    }
    setPreviewStatus(res.status);
    setPreview(res.preview ?? null);
    setPreviewMsg(res.message ?? null);
  };

  const handleConfirmJoin = async () => {
    setJoining(true);
    const res = await joinClassroom({ input: inviteInput.trim(), confirmed: true });
    setJoining(false);
    if (!res.ok) {
      setPreviewMsg(res.error);
      return;
    }
    setShowJoin(false);
    setInviteInput('');
    setPreview(null);
    setPreviewStatus(null);
    setPreviewMsg(null);
    void loadClassrooms();
    setSelectedId(res.classroom.id);
  };

  if (selectedId) {
    return (
      <ClassroomDetailView
        classroomId={selectedId}
        initialTab={selectedInitialTab}
        onBack={() => {
          setSelectedId(null);
          setSelectedInitialTab('chat');
          void loadClassrooms();
        }}
      />
    );
  }

  return (
    <div className="space-y-5">
      {/* Role-specific primary action */}
      {isTeacher ? (
        <button
          type="button"
          onClick={() => setShowCreate(true)}
          className="w-full min-h-[54px] px-5 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.98] text-black font-display font-bold text-[15px] flex items-center justify-center gap-2 cursor-pointer transition-[transform,background-color] duration-150"
        >
          <Plus className="w-4 h-4" strokeWidth={2.5} />
          <span>{tx('Create Classroom', 'إنشاء فصل دراسي')}</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setShowJoin(true)}
          className="w-full min-h-[54px] px-5 rounded-2xl bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.98] text-black font-display font-bold text-[15px] flex items-center justify-center gap-2 cursor-pointer transition-[transform,background-color] duration-150"
        >
          <Link2 className="w-4 h-4" strokeWidth={2.2} />
          <span>{tx('Join Classroom', 'الانضمام إلى فصل')}</span>
        </button>
      )}

      {error && (
        <p role="alert" className="text-[13px] text-[#FF7A7A]">
          {error}
        </p>
      )}

      <section className="space-y-3">
        <h2 className="font-display font-bold text-[18px] text-white">
          {tx('Your Classrooms', 'فصولك الدراسية')}
        </h2>

        {loading ? (
          <p className="py-8 text-center text-[14px] text-[#8C8C8C]">
            {tx('Loading classrooms…', 'جارٍ تحميل الفصول…')}
          </p>
        ) : classrooms.length === 0 ? (
          <div className="rounded-3xl bg-[#111111] border border-[#222222] px-6 py-10 text-center flex flex-col items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-[#1B1606] border border-[#FFD600]/35 flex items-center justify-center">
              <GraduationCap className="w-6 h-6 text-[#FFD600]" strokeWidth={1.9} />
            </div>
            <div className="space-y-1.5 max-w-[32ch]">
              <p className="font-display font-bold text-[17px] text-white">
                {isTeacher
                  ? tx('No classrooms yet', 'لا توجد فصول دراسية بعد')
                  : tx('Not in a classroom yet', 'لست منضمًا إلى أي فصل بعد')}
              </p>
              <p className="text-[14px] leading-[1.55] text-[#9A9A9A]">
                {isTeacher
                  ? tx(
                      'Create a classroom to share announcements, homework, exams, and group chat with up to 100 people.',
                      'أنشئ فصلًا دراسيًا لمشاركة الإعلانات والواجبات والامتحانات والدردشة الجماعية مع ما يصل إلى 100 عضو.',
                    )
                  : tx(
                      'Enter the invitation code or open the link shared by your teacher to join a classroom.',
                      'أدخل رمز الدعوة أو افتح الرابط الذي شاركه معلمك للانضمام إلى فصل.',
                    )}
              </p>
            </div>
          </div>
        ) : (
          <ul className="space-y-3">
            {classrooms.map((cls) => (
              <li key={cls.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(cls.id)}
                  className="group w-full rounded-2xl bg-[#121212] hover:bg-[#171717] active:scale-[0.99] border border-[#242424] hover:border-[#343434] p-4 flex items-center justify-between gap-4 text-start cursor-pointer transition-[transform,background-color,border-color] duration-150"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <AvatarBadge
                      name={cls.name}
                      imageUrl={cls.avatarUrl}
                      style={cls.avatarStyle}
                      size="md"
                    />
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <p className="font-display font-bold text-[16px] text-white truncate" dir="auto">
                          {cls.name}
                        </p>
                        {cls.unreadCount > 0 && (
                          <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-[#FFD600] text-black text-[11px] font-bold flex items-center justify-center tabular-nums">
                            {cls.unreadCount}
                          </span>
                        )}
                      </div>
                      <p className="text-[12.5px] text-[#8C8C8C] tabular-nums truncate">
                        {cls.subject ? <><span dir="auto">{cls.subject}</span> · </> : ''}
                        <span className="path-ltr">{cls.memberCount} / {cls.maxMembers}</span>{' '}
                        {tx('members', 'عضو')}
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-5 h-5 text-[#737373] group-hover:text-[#FFD600] shrink-0 rtl:rotate-180" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Teacher Create Classroom Modal */}
      {isTeacher && showCreate && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-5"
          role="dialog"
          aria-modal="true"
          aria-label={tx('Create classroom', 'إنشاء فصل دراسي')}
        >
          <form
            onSubmit={handleCreate}
            className="w-full max-w-[420px] rounded-3xl bg-[#111111] border border-[#2A2A2A] p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-[20px] text-white">
                {tx('Create Classroom', 'إنشاء فصل دراسي')}
              </h3>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="w-9 h-9 rounded-xl flex items-center justify-center text-[#9A9A9A] hover:text-white cursor-pointer"
                aria-label={tx('Close', 'إغلاق')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <input
              type="text"
              dir="auto"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={tx('Classroom name (required)', 'اسم الفصل الدراسي (مطلوب)')}
              required
              maxLength={48}
              className="w-full min-h-[48px] rounded-2xl bg-[#181818] border border-[#2C2C2C] px-4 text-[14.5px] text-white focus:border-[#FFD600] focus:outline-none"
            />
            <input
              type="text"
              dir="auto"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder={tx('Subject (optional)', 'المادة (اختياري)')}
              maxLength={60}
              className="w-full min-h-[48px] rounded-2xl bg-[#181818] border border-[#2C2C2C] px-4 text-[14.5px] text-white focus:border-[#FFD600] focus:outline-none"
            />
            <textarea
              dir="auto"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={tx('Description (optional)', 'الوصف (اختياري)')}
              rows={3}
              maxLength={240}
              className="w-full rounded-2xl bg-[#181818] border border-[#2C2C2C] px-4 py-3 text-[14.5px] text-white focus:border-[#FFD600] focus:outline-none"
            />

            <p className="text-[12.5px] text-[#8C8C8C]">
              {tx('Capacity: up to 100 members total (including you).', 'السعة: حتى 100 عضو إجمالًا (بما فيهم أنت).')}
            </p>

            <button
              type="submit"
              disabled={creating}
              className="w-full min-h-[52px] rounded-2xl bg-[#FFD600] text-black font-display font-bold text-[15px] cursor-pointer disabled:opacity-50"
            >
              {creating ? tx('Creating…', 'جارٍ الإنشاء…') : tx('Create Classroom', 'إنشاء فصل دراسي')}
            </button>
          </form>
        </div>
      )}

      {/* Student Join Classroom Modal */}
      {!isTeacher && showJoin && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-5"
          role="dialog"
          aria-modal="true"
          aria-label={tx('Join classroom', 'الانضمام إلى فصل')}
        >
          <div className="w-full max-w-[420px] rounded-3xl bg-[#111111] border border-[#2A2A2A] p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-[20px] text-white">
                {tx('Join Classroom', 'الانضمام إلى فصل')}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowJoin(false);
                  setPreview(null);
                  setPreviewMsg(null);
                }}
                className="w-9 h-9 rounded-xl flex items-center justify-center text-[#9A9A9A] hover:text-white cursor-pointer"
                aria-label={tx('Close', 'إغلاق')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCheckInvite} className="space-y-3">
              <input
                type="text"
                dir="ltr"
                value={inviteInput}
                onChange={(e) => setInviteInput(e.target.value)}
                placeholder={tx('Paste invite code (CLS-XXXXXX) or link', 'الصق رمز الدعوة (CLS-XXXXXX) أو الرابط')}
                className="w-full min-h-[48px] rounded-2xl bg-[#181818] border border-[#2C2C2C] px-4 text-[14.5px] text-white focus:border-[#FFD600] focus:outline-none"
              />
              <button
                type="submit"
                className="w-full min-h-[46px] rounded-2xl bg-[#1E1E1E] border border-[#323232] text-white font-semibold text-[14px] cursor-pointer"
              >
                {tx('Preview Classroom', 'معاينة الفصل')}
              </button>
            </form>

            {preview && (
              <div className="rounded-2xl bg-[#171717] border border-[#262626] p-4 space-y-1">
                <p className="font-display font-bold text-[16px] text-white" dir="auto">
                  {preview.name}
                </p>
                {preview.subject && (
                  <p className="text-[12.5px] text-[#FFD600]" dir="auto">
                    {preview.subject}
                  </p>
                )}
                <p className="text-[12.5px] text-[#9A9A9A] tabular-nums">
                  <span className="path-ltr">{preview.memberCount} / {preview.maxMembers}</span>{' '}
                  {tx('members', 'عضو')} ·{' '}
                  {tx(`${preview.remainingSpots} spaces left`, `${preview.remainingSpots} مكان متاح`)}
                </p>
              </div>
            )}

            {previewMsg && (
              <p className="text-[13px] text-[#FF9B9B]">{previewMsg}</p>
            )}

            {previewStatus === 'valid' && (
              <button
                type="button"
                disabled={joining}
                onClick={() => void handleConfirmJoin()}
                className="w-full min-h-[50px] rounded-2xl bg-[#FFD600] text-black font-display font-bold text-[15px] cursor-pointer disabled:opacity-50"
              >
                {joining ? tx('Joining…', 'جارٍ الانضمام…') : tx('Confirm & Join Classroom', 'تأكيد والانضمام للفصل')}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
