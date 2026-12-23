import { useEffect, useMemo, useState } from 'react';
import {
  ChevronRight,
  ClipboardList,
  FileCheck2,
  FileText,
  FlaskConical,
  GraduationCap,
  ListChecks,
  NotebookPen,
  Paperclip,
  Plus,
} from 'lucide-react';
import { ClassroomDetailView } from '../classrooms/ClassroomDetailView';
import { SmartMarkCreateModal } from '../smartmark/SmartMarkCreateModal';
import { SmartMarkTeacherDetail } from '../smartmark/SmartMarkTeacherDetail';
import { QuestionBankPanel } from './QuestionBankPanel';
import { ASSIGNMENT_TYPE_META, fetchTeacherAssignments } from '../../lib/teacherApi';
import type {
  TeacherClassroomBrief,
  UnifiedAssignmentType,
  UnifiedTeacherAssignment,
} from '../../lib/teacherApi';
import {
  SMARTMARK_TYPE_META,
  fetchSmartMarkAssignments,
} from '../../lib/smartmarkApi';
import type {
  SmartMarkAssignmentType,
  SmartMarkSummaryItem,
} from '../../lib/smartmarkApi';
import { useLanguage } from '../../lib/languageContext';
import { formatLocalizedDate } from '../../lib/i18n';
import { useVoltActionRefresh } from '../../lib/voltApi';

function getLegacyIcon(type: UnifiedAssignmentType) {
  switch (type) {
    case 'practical':
      return FlaskConical;
    case 'written':
      return NotebookPen;
    case 'quiz':
    case 'test':
    case 'examination':
      return FileCheck2;
    default:
      return ClipboardList;
  }
}

function getSmartMarkIcon(type: SmartMarkAssignmentType) {
  switch (type) {
    case 'mcq':
      return ListChecks;
    case 'theoretical':
      return FileText;
    default:
      return Paperclip;
  }
}

const SMARTMARK_SHORT_AR: Record<SmartMarkAssignmentType, string> = {
  mcq: 'اختيار من متعدد',
  theoretical: 'نظري',
  file_assignment: 'ملف',
};

const LEGACY_SHORT_AR: Record<UnifiedAssignmentType, string> = {
  homework: 'واجب',
  quiz: 'اختبار قصير',
  test: 'اختبار',
  examination: 'امتحان',
  practical: 'عملي',
  written: 'كتابي',
};

type FilterValue = 'all' | SmartMarkAssignmentType | 'legacy' | 'question_bank';

interface TeacherAssignmentsViewProps {
  onOpenCreateClassroom: () => void;
}

export function TeacherAssignmentsView({
  onOpenCreateClassroom,
}: TeacherAssignmentsViewProps) {
  const { language, tx } = useLanguage();
  const [classrooms, setClassrooms] = useState<TeacherClassroomBrief[]>([]);
  const [smartAssignments, setSmartAssignments] = useState<SmartMarkSummaryItem[]>([]);
  const [legacyAssignments, setLegacyAssignments] = useState<UnifiedTeacherAssignment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [typeFilter, setTypeFilter] = useState<FilterValue>('all');
  const [classroomFilter, setClassroomFilter] = useState<string>('all');

  const [showCreate, setShowCreate] = useState(false);
  const [openSmartId, setOpenSmartId] = useState<string | null>(null);
  const [openLegacyTarget, setOpenLegacyTarget] = useState<{
    classroomId: string;
    tab: 'homework' | 'exams';
  } | null>(null);

  const formatDateLabel = (iso: string | null): string => {
    if (!iso) return tx('No due date', 'بدون موعد تسليم');
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return tx('No due date', 'بدون موعد تسليم');
    return formatLocalizedDate(dt, language, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  };

  const loadAll = async () => {
    setError(null);
    const [legacyRes, smartRes] = await Promise.all([
      fetchTeacherAssignments(),
      fetchSmartMarkAssignments(),
    ]);
    setLoading(false);
    if (!legacyRes.ok) {
      setError(legacyRes.error);
    } else {
      setClassrooms(legacyRes.data.classrooms);
      setLegacyAssignments(legacyRes.data.assignments);
    }
    if (smartRes.ok) {
      setSmartAssignments(smartRes.data.assignments);
    } else if (!legacyRes.ok) {
      setError(smartRes.error);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  useVoltActionRefresh(['classrooms', 'smartmark'], (detail) => {
    const scopes = Array.isArray(detail.refreshScopes) ? detail.refreshScopes : [];
    const actionType = detail.action?.actionType;
    if (scopes.includes('smartmark')) {
      void fetchSmartMarkAssignments().then((res) => {
        if (res.ok) setSmartAssignments(res.data.assignments);
      });
    }
    if (actionType === 'create_homework_assignment' || actionType === 'update_classroom_info') {
      void fetchTeacherAssignments().then((res) => {
        if (res.ok) {
          setClassrooms(res.data.classrooms);
          setLegacyAssignments(res.data.assignments);
        }
      });
    }
  });

  const filteredSmart = useMemo(() => {
    if (typeFilter === 'legacy') return [];
    return smartAssignments.filter((item) => {
      if (typeFilter !== 'all' && item.assignmentType !== typeFilter) return false;
      if (classroomFilter !== 'all' && item.classroomId !== classroomFilter) return false;
      return true;
    });
  }, [smartAssignments, typeFilter, classroomFilter]);

  const filteredLegacy = useMemo(() => {
    if (typeFilter !== 'all' && typeFilter !== 'legacy') return [];
    return legacyAssignments.filter((item) => {
      if (classroomFilter !== 'all' && item.classroomId !== classroomFilter) return false;
      return true;
    });
  }, [legacyAssignments, typeFilter, classroomFilter]);

  if (openSmartId) {
    return (
      <SmartMarkTeacherDetail
        assignmentId={openSmartId}
        onBack={() => {
          setOpenSmartId(null);
          void loadAll();
        }}
        onDeleted={() => {
          setOpenSmartId(null);
          void loadAll();
        }}
      />
    );
  }

  if (openLegacyTarget) {
    return (
      <ClassroomDetailView
        classroomId={openLegacyTarget.classroomId}
        initialTab={openLegacyTarget.tab}
        onBack={() => {
          setOpenLegacyTarget(null);
          void loadAll();
        }}
      />
    );
  }

  const totalShown = filteredSmart.length + filteredLegacy.length;

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5 min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#FFD600] font-brand-latin">
            PATH SmartMark
          </p>
          <h1 className="font-display font-bold text-[clamp(1.75rem,5.5vw,2.15rem)] leading-[1.12] tracking-[-0.02em] rtl:tracking-normal text-white">
            {tx('Assignments', 'الواجبات')}
          </h1>
          <p className="text-[14px] text-[#9A9A9A]">
            {tx(
              'Upload. Mark. Improve. Create MCQ, Theoretical, and File assignments.',
              'ارفع. صحّح. طوّر. أنشئ واجبات اختيار من متعدد ونظرية وملفات.',
            )}
          </p>
        </div>
        {classrooms.length > 0 && (
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="min-h-[42px] px-3.5 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] active:scale-[0.97] text-black font-display font-bold text-[13px] inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition-[transform,background-color]"
          >
            <Plus className="w-4 h-4" strokeWidth={2.5} />
            <span>{tx('Create', 'إنشاء')}</span>
          </button>
        )}
      </div>

      {error && (
        <p role="alert" className="text-[13px] text-[#FF7A7A]">
          {error}
        </p>
      )}

      {/* Filter pills */}
      {classrooms.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            {(
              [
                { id: 'all', label: tx('All', 'الكل') },
                { id: 'mcq', label: tx('MCQ', 'اختيار من متعدد') },
                { id: 'theoretical', label: tx('Theoretical', 'نظري') },
                { id: 'file_assignment', label: tx('File', 'ملف') },
                { id: 'question_bank', label: tx('Question Bank', 'بنك الأسئلة') },
                ...(legacyAssignments.length > 0
                  ? [{ id: 'legacy', label: tx('Earlier', 'السابقة') }]
                  : []),
              ] as Array<{ id: FilterValue; label: string }>
            ).map((pill) => (
              <button
                key={pill.id}
                type="button"
                onClick={() => setTypeFilter(pill.id)}
                className={`min-h-[36px] px-3.5 rounded-xl text-[12px] font-semibold whitespace-nowrap shrink-0 border cursor-pointer transition-colors ${
                  typeFilter === pill.id
                    ? 'bg-[#FFD600] border-[#FFD600] text-black'
                    : 'bg-[#121212] border-[#242424] text-[#A3A3A3] hover:text-white'
                }`}
              >
                {pill.label}
              </button>
            ))}
          </div>

          {classrooms.length > 1 && (
            <select
              aria-label={tx('Filter by classroom', 'تصفية حسب الفصل')}
              value={classroomFilter}
              onChange={(e) => setClassroomFilter(e.target.value)}
              className="w-full sm:w-auto min-h-[40px] px-3 rounded-xl bg-[#111111] border border-[#242424] text-[13px] text-[#D4D4D4] focus:outline-none focus:border-[#FFD600]"
            >
              <option value="all">{tx('All classrooms', 'جميع الفصول')}</option>
              {classrooms.map((cls) => (
                <option key={cls.id} value={cls.id} dir="auto">
                  {cls.name}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {typeFilter === 'question_bank' ? (
        <QuestionBankPanel assignments={smartAssignments} onAttached={() => void loadAll()} />
      ) : loading ? (
        <p className="py-10 text-center text-[14px] text-[#8C8C8C]">
          {tx('Loading assignments…', 'جارٍ تحميل الواجبات…')}
        </p>
      ) : classrooms.length === 0 ? (
        <div className="rounded-3xl bg-[#111111] border border-[#222222] px-6 py-10 text-center flex flex-col items-center gap-3">
          <div className="w-12 h-12 rounded-2xl bg-[#1B1606] border border-[#FFD600]/35 flex items-center justify-center">
            <GraduationCap className="w-6 h-6 text-[#FFD600]" strokeWidth={1.9} />
          </div>
          <div className="space-y-1 max-w-[32ch]">
            <p className="font-display font-bold text-[17px] text-white">
              {tx('No classrooms yet', 'لا توجد فصول بعد')}
            </p>
            <p className="text-[13.5px] leading-[1.55] text-[#9A9A9A]">
              {tx(
                'Create a classroom first to launch MCQ exams, theoretical papers, or file assignments.',
                'أنشئ فصلاً أولاً لإطلاق امتحانات الاختيار من متعدد أو الأوراق النظرية أو واجبات الملفات.',
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenCreateClassroom}
            className="min-h-[44px] px-5 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[13.5px] cursor-pointer"
          >
            {tx('Open My Classrooms', 'فتح فصولي')}
          </button>
        </div>
      ) : totalShown === 0 ? (
        <div className="rounded-3xl bg-[#111111] border border-[#222222] px-6 py-10 text-center flex flex-col items-center gap-3">
          <div className="w-12 h-12 rounded-2xl bg-[#1B1606] border border-[#FFD600]/35 flex items-center justify-center">
            <ListChecks className="w-6 h-6 text-[#FFD600]" strokeWidth={1.9} />
          </div>
          <div className="space-y-1 max-w-[34ch]">
            <p className="font-display font-bold text-[16px] text-white">
              {tx('No assignments yet', 'لا توجد واجبات بعد')}
            </p>
            <p className="text-[13.5px] leading-[1.5] text-[#9A9A9A]">
              {language === 'ar' ? (
                <>
                  أنشئ اختبار اختيار من متعدد أو امتحانًا نظريًا أو واجب ملف باستخدام{' '}
                  <span className="font-brand-latin">PATH SmartMark</span>.
                </>
              ) : (
                'Create a Multiple-Choice exam, Theoretical Exam, or File Assignment with PATH SmartMark.'
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="min-h-[44px] px-5 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[13.5px] cursor-pointer"
          >
            {tx('Create Assignment', 'إنشاء واجب')}
          </button>
        </div>
      ) : (
        <ul className="space-y-3">
          {filteredSmart.map((item) => {
            const Icon = getSmartMarkIcon(item.assignmentType);
            const meta = SMARTMARK_TYPE_META[item.assignmentType];
            const typeLabel =
              language === 'ar'
                ? (SMARTMARK_SHORT_AR[item.assignmentType] ?? meta.shortLabel)
                : meta.shortLabel;
            const stats = item.teacherStats;
            return (
              <li key={`sm:${item.id}`}>
                <button
                  type="button"
                  onClick={() => setOpenSmartId(item.id)}
                  className="group w-full rounded-2xl bg-[#121212] hover:bg-[#171717] active:scale-[0.99] border border-[#242424] hover:border-[#FFD600]/45 p-4 flex items-center justify-between gap-3.5 text-start cursor-pointer transition-[transform,background-color,border-color]"
                >
                  <div className="flex items-start gap-3.5 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-[#1B1606] border border-[#FFD600]/35 flex items-center justify-center text-[#FFD600] shrink-0 mt-0.5">
                      <Icon className="w-[19px] h-[19px]" strokeWidth={1.95} />
                    </div>
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p dir="auto" className="font-display font-bold text-[15.5px] text-white truncate">
                          {item.title}
                        </p>
                        <span className="text-[11px] font-semibold text-[#FFD600]">
                          {typeLabel}
                        </span>
                        {item.assignmentType !== 'mcq' && item.markSchemeStatus === 'ready' && (
                          <span className="text-[11px] font-medium text-[#A3E635]">
                            · {tx('Mark Scheme Ready ✓', 'نموذج التصحيح جاهز ✓')}
                          </span>
                        )}
                        {item.assignmentType !== 'mcq' && item.markSchemeStatus === 'needs_attention' && (
                          <span className="text-[11px] font-medium text-[#FFB84D]">
                            · {tx('Needs Attention', 'يتطلب مراجعة')}
                          </span>
                        )}
                      </div>
                      <p className="text-[12.5px] text-[#9A9A9A] truncate">
                        <span dir="auto">{item.classroomName}</span> · {formatDateLabel(item.dueAt ?? item.startsAt)}
                      </p>
                      <p className="text-[12px] text-[#7F7F7F] tabular-nums">
                        {stats ? (
                          <>
                            <span className="path-ltr">
                              {stats.submittedCount}/{stats.totalStudents}
                            </span>{' '}
                            {tx('submitted', 'مُسلّم')}
                          </>
                        ) : (
                          ''
                        )}
                        {stats && stats.pendingReviewCount > 0 && (
                          <span className="text-[#FFD600] font-medium">
                            {' '}
                            · {stats.pendingReviewCount} {tx('to review', 'للمراجعة')}
                          </span>
                        )}
                        {stats &&
                          stats.finalizedCount > 0 &&
                          ` · ${stats.finalizedCount} ${tx('marked', 'مُصحّح')}`}
                        {item.totalMarks > 0
                          ? ` · ${item.totalMarks} ${tx('pts', 'درجة')}`
                          : ''}
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-5 h-5 text-[#737373] group-hover:text-[#FFD600] shrink-0 rtl:rotate-180" />
                </button>
              </li>
            );
          })}

          {filteredLegacy.map((item) => {
            const Icon = getLegacyIcon(item.assignmentType);
            const meta = ASSIGNMENT_TYPE_META[item.assignmentType];
            const typeLabel =
              language === 'ar'
                ? (LEGACY_SHORT_AR[item.assignmentType] ?? meta.shortLabel)
                : meta.shortLabel;
            return (
              <li key={`${item.source}:${item.id}`}>
                <button
                  type="button"
                  onClick={() =>
                    setOpenLegacyTarget({
                      classroomId: item.classroomId,
                      tab: item.source === 'exam' ? 'exams' : 'homework',
                    })
                  }
                  className="group w-full rounded-2xl bg-[#111111] hover:bg-[#161616] active:scale-[0.99] border border-[#222222] hover:border-[#343434] p-4 flex items-center justify-between gap-3.5 text-start cursor-pointer transition-[transform,background-color,border-color]"
                >
                  <div className="flex items-start gap-3.5 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-[#181818] border border-[#2C2C2C] flex items-center justify-center text-[#CFCFCF] shrink-0 mt-0.5">
                      <Icon className="w-[19px] h-[19px]" strokeWidth={1.95} />
                    </div>
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <p dir="auto" className="font-display font-bold text-[15px] text-white truncate">
                          {item.title}
                        </p>
                        <span className="text-[11px] font-medium text-[#9A9A9A]">
                          {typeLabel}
                        </span>
                      </div>
                      <p className="text-[12.5px] text-[#8C8C8C] truncate">
                        <span dir="auto">{item.classroomName}</span> · {formatDateLabel(item.dueAt ?? item.startsAt)}
                      </p>
                      <p className="text-[12px] text-[#7A7A7A] tabular-nums">
                        <span className="path-ltr">
                          {item.submittedCount}/{item.totalStudents}
                        </span>{' '}
                        {tx('submitted', 'مُسلّم')}
                        {item.pendingReviewCount > 0 && (
                          <span className="text-[#FFD600] font-medium">
                            {' '}
                            · {item.pendingReviewCount} {tx('to review', 'للمراجعة')}
                          </span>
                        )}
                        {item.gradedCount > 0 &&
                          ` · ${item.gradedCount} ${tx('graded', 'مُصحّح')}`}
                        {item.totalMarks ? ` · ${item.totalMarks} ${tx('pts', 'درجة')}` : ''}
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-5 h-5 text-[#737373] group-hover:text-[#FFD600] shrink-0 rtl:rotate-180" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {showCreate && (
        <SmartMarkCreateModal
          classrooms={classrooms}
          initialClassroomId={classroomFilter !== 'all' ? classroomFilter : undefined}
          onClose={() => setShowCreate(false)}
          onCreated={(newId) => {
            setShowCreate(false);
            setOpenSmartId(newId);
            void loadAll();
          }}
        />
      )}
    </div>
  );
}
