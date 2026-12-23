import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Calendar,
  Check,
  Clock,
  Info,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  approveStudyPlan,
  createStudyPlan,
  fetchCurrentStudyPlan,
  generateStudyTimetable,
  saveStudyPlanSubjectsTopics,
  updateStudyPlanItems,
} from '../../lib/studyPlanApi';
import type {
  ClassroomDeadlineDTO,
  StudyPlanDTO,
  StudyPlanItemDTO,
} from '../../lib/studyPlanApi';
import { getLocalTodayKey, shiftDateKey } from '../../lib/plannerApi';
import { useLanguage } from '../../lib/languageContext';
import { useVoltActionRefresh } from '../../lib/voltApi';

interface StudyPlanWizardModalProps {
  onClose: () => void;
  onApproved: (affectedDates: string[]) => void;
}

interface DraftSubject {
  subjectName: string;
  isCustom: boolean;
  topics: string[];
}

type WizardStep = 'subjects' | 'topics' | 'sources' | 'timetable';

export function StudyPlanWizardModal({ onClose, onApproved }: StudyPlanWizardModalProps) {
  const { tx, language } = useLanguage();
  const [step, setStep] = useState<WizardStep>('subjects');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [planId, setPlanId] = useState<string | null>(null);
  const [planMeta, setPlanMeta] = useState<StudyPlanDTO | null>(null);
  const [defaultSubjects, setDefaultSubjects] = useState<string[]>([]);
  const [classroomDeadlines, setClassroomDeadlines] = useState<ClassroomDeadlineDTO[]>([]);
  const [aiConfigured, setAiConfigured] = useState(false);

  // Step 1 — Subjects
  const [subjectSearch, setSubjectSearch] = useState('');
  const [customSubjectInput, setCustomSubjectInput] = useState('');
  const [selectedSubjects, setSelectedSubjects] = useState<DraftSubject[]>([]);

  // Step 2 — Topics (per subject)
  const [topicInputs, setTopicInputs] = useState<Record<string, string>>({});

  // Step 3 — Sources & Availability
  const [includePersonal, setIncludePersonal] = useState(true);
  const [includeClassroom, setIncludeClassroom] = useState(true);
  const [personalTaskInput, setPersonalTaskInput] = useState('');
  const [personalTasks, setPersonalTasks] = useState<string[]>([]);
  const [selectedClassroomRefs, setSelectedClassroomRefs] = useState<string[]>([]);
  const [dailyHours, setDailyHours] = useState(3);
  const [preferredStartTime, setPreferredStartTime] = useState('16:00');
  const [commitmentsText, setCommitmentsText] = useState('');
  const [startDate, setStartDate] = useState(() => getLocalTodayKey());
  const [endDate, setEndDate] = useState(() => shiftDateKey(getLocalTodayKey(), 6));

  // Step 4 — Review & Edit Timetable
  const [draftItems, setDraftItems] = useState<StudyPlanItemDTO[]>([]);
  const [newExtraTitle, setNewExtraTitle] = useState('');
  const [newExtraDate, setNewExtraDate] = useState(() => getLocalTodayKey());
  const [newExtraTime, setNewExtraTime] = useState('18:00');

  useEffect(() => {
    let active = true;
    void fetchCurrentStudyPlan().then((res) => {
      if (!active) return;
      setLoading(false);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setDefaultSubjects(res.data.defaultSubjects);
      setClassroomDeadlines(res.data.classroomDeadlines);
      setAiConfigured(res.data.aiConfigured);
      setSelectedClassroomRefs(
        res.data.classroomDeadlines.map((d) => `${d.sourceKind}:${d.refId}`),
      );

      if (res.data.plan) {
        const p = res.data.plan;
        setPlanId(p.id);
        setPlanMeta(p);
        setSelectedSubjects(
          p.subjects.map((s) => ({
            subjectName: s.subjectName,
            isCustom: s.isCustom,
            topics: s.topics.map((t) => t.topicName),
          })),
        );
        setIncludePersonal(p.includePersonalTasks);
        setIncludeClassroom(p.includeClassroomTasks);
        setPersonalTasks(p.personalTasks);
        setDailyHours(Math.max(1, Math.min(12, Math.round((p.dailyStudyMinutes / 60) * 2) / 2)));
        setPreferredStartTime(p.preferredStartTime);
        setCommitmentsText(p.commitmentsText);
        setStartDate(p.startDate);
        setEndDate(p.endDate);
        const activeItems = p.items.filter((i) => i.status !== 'rejected');
        setDraftItems(activeItems);
        if (p.status === 'draft' && activeItems.length > 0) {
          setStep('timetable');
        }
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useVoltActionRefresh(['study_plan'], (detail) => {
    void fetchCurrentStudyPlan().then((res) => {
      if (!res.ok) return;
      setDefaultSubjects(res.data.defaultSubjects);
      setClassroomDeadlines(res.data.classroomDeadlines);
      setAiConfigured(res.data.aiConfigured);
      if (res.data.plan) {
        const p = res.data.plan;
        setPlanId(p.id);
        setPlanMeta(p);
        setSelectedSubjects(
          p.subjects.map((s) => ({
            subjectName: s.subjectName,
            isCustom: s.isCustom,
            topics: s.topics.map((t) => t.topicName),
          })),
        );
        setIncludePersonal(p.includePersonalTasks);
        setIncludeClassroom(p.includeClassroomTasks);
        setPersonalTasks(p.personalTasks);
        setDailyHours(Math.max(1, Math.min(12, Math.round((p.dailyStudyMinutes / 60) * 2) / 2)));
        setPreferredStartTime(p.preferredStartTime);
        setCommitmentsText(p.commitmentsText);
        setStartDate(p.startDate);
        setEndDate(p.endDate);
        const activeItems = p.items.filter((i) => i.status !== 'rejected');
        setDraftItems(activeItems);
        if (detail.action?.actionType === 'create_study_plan' && activeItems.length > 0) {
          setStep('timetable');
        }
      }
    });
  });

  const filteredSubjects = useMemo(() => {
    const q = subjectSearch.trim().toLowerCase();
    if (!q) return defaultSubjects;
    return defaultSubjects.filter((s) => s.toLowerCase().includes(q));
  }, [defaultSubjects, subjectSearch]);

  const toggleSubject = (name: string, isCustom = false) => {
    setError(null);
    setSelectedSubjects((prev) => {
      const exists = prev.some((s) => s.subjectName.toLowerCase() === name.toLowerCase());
      if (exists) {
        return prev.filter((s) => s.subjectName.toLowerCase() !== name.toLowerCase());
      }
      return [...prev, { subjectName: name, isCustom, topics: [] }];
    });
  };

  const addCustomSubject = () => {
    const clean = customSubjectInput.trim().slice(0, 60);
    if (!clean) return;
    if (selectedSubjects.some((s) => s.subjectName.toLowerCase() === clean.toLowerCase())) {
      setCustomSubjectInput('');
      return;
    }
    setSelectedSubjects((prev) => [...prev, { subjectName: clean, isCustom: true, topics: [] }]);
    setCustomSubjectInput('');
    setError(null);
  };

  const addTopicToSubject = (subjectName: string) => {
    const raw = (topicInputs[subjectName] ?? '').trim().slice(0, 100);
    if (!raw) return;
    setSelectedSubjects((prev) =>
      prev.map((s) => {
        if (s.subjectName !== subjectName) return s;
        if (s.topics.some((t) => t.toLowerCase() === raw.toLowerCase())) return s;
        return { ...s, topics: [...s.topics, raw] };
      }),
    );
    setTopicInputs((prev) => ({ ...prev, [subjectName]: '' }));
    setError(null);
  };

  const removeTopicFromSubject = (subjectName: string, topicName: string) => {
    setSelectedSubjects((prev) =>
      prev.map((s) =>
        s.subjectName === subjectName
          ? { ...s, topics: s.topics.filter((t) => t !== topicName) }
          : s,
      ),
    );
  };

  const addPersonalTask = () => {
    const clean = personalTaskInput.trim().slice(0, 140);
    if (!clean) return;
    setPersonalTasks((prev) => [...prev, clean]);
    setPersonalTaskInput('');
  };

  const toggleClassroomRef = (key: string) => {
    setSelectedClassroomRefs((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const ensurePlanId = async (): Promise<string | null> => {
    if (planId) return planId;
    const res = await createStudyPlan({
      title: tx('My Study Plan', 'خطتي الدراسية'),
      includePersonalTasks: includePersonal,
      includeClassroomTasks: includeClassroom,
      dailyStudyMinutes: Math.round(dailyHours * 60),
      preferredStartTime,
      commitmentsText,
      startDate,
      endDate,
      personalTasks,
    });
    if (!res.ok) {
      setError(res.error);
      return null;
    }
    setPlanId(res.data.plan.id);
    setPlanMeta(res.data.plan);
    return res.data.plan.id;
  };

  const handleNextFromSubjects = async () => {
    if (selectedSubjects.length === 0) {
      setError(tx('Please select at least one subject to continue.', 'يرجى اختيار مادة واحدة على الأقل للمتابعة.'));
      return;
    }
    setBusy(true);
    setError(null);
    const id = await ensurePlanId();
    if (!id) {
      setBusy(false);
      return;
    }
    const saved = await saveStudyPlanSubjectsTopics(id, selectedSubjects);
    setBusy(false);
    if (!saved.ok) {
      setError(saved.error);
      return;
    }
    setPlanMeta(saved.data.plan);
    setStep('topics');
  };

  const handleNextFromTopics = async () => {
    const missing = selectedSubjects.find((s) => s.topics.length === 0);
    if (missing) {
      setError(
        tx(
          `Please add at least one topic for ${missing.subjectName} before continuing.`,
          `يرجى إضافة موضوع واحد على الأقل لمادة ${missing.subjectName} قبل المتابعة.`,
        ),
      );
      return;
    }
    if (!planId) return;
    setBusy(true);
    setError(null);
    const saved = await saveStudyPlanSubjectsTopics(planId, selectedSubjects);
    setBusy(false);
    if (!saved.ok) {
      setError(saved.error);
      return;
    }
    setPlanMeta(saved.data.plan);
    setStep('sources');
  };

  const handleGenerateTimetable = async () => {
    const id = await ensurePlanId();
    if (!id) return;
    setBusy(true);
    setError(null);
    // Always sync subjects & topics first so generation uses the latest choices
    const syncRes = await saveStudyPlanSubjectsTopics(id, selectedSubjects);
    if (!syncRes.ok) {
      setBusy(false);
      setError(syncRes.error);
      return;
    }

    const genRes = await generateStudyTimetable(id, {
      includePersonalTasks: includePersonal,
      includeClassroomTasks: includeClassroom,
      dailyStudyMinutes: Math.round(dailyHours * 60),
      preferredStartTime,
      commitmentsText,
      startDate,
      endDate,
      personalTasks,
      selectedClassroomRefs,
    });
    setBusy(false);
    if (!genRes.ok) {
      setError(genRes.error);
      return;
    }
    setPlanMeta(genRes.data.plan);
    setDraftItems(genRes.data.plan.items.filter((i) => i.status !== 'rejected'));
    setNewExtraDate(genRes.data.plan.startDate);
    setStep('timetable');
  };

  const updateDraftItem = (idx: number, patch: Partial<StudyPlanItemDTO>) => {
    setDraftItems((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, ...patch } : item)),
    );
  };

  const moveDraftItem = (idx: number, dir: -1 | 1) => {
    setDraftItems((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(target, 0, moved);
      return copy;
    });
  };

  const removeDraftItem = (idx: number) => {
    setDraftItems((prev) => prev.filter((_, i) => i !== idx));
  };

  const addExtraDraftItem = () => {
    const clean = newExtraTitle.trim().slice(0, 140);
    if (!clean) return;
    setDraftItems((prev) => [
      ...prev,
      {
        id: `temp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        subjectId: null,
        topicId: null,
        subjectName: tx('Personal Study', 'مذاكرة شخصية'),
        topicName: clean,
        title: clean,
        notes: tx('Added during timetable review.', 'أُضيفت أثناء مراجعة الجدول.'),
        taskDate: newExtraDate || startDate,
        startTime: newExtraTime || '18:00',
        durationMinutes: 50,
        breakMinutes: 10,
        sourceKind: 'personal',
        classroomRefId: null,
        classroomId: null,
        isRequired: true,
        status: 'suggested',
        plannerTaskId: null,
        sortOrder: prev.length,
      },
    ]);
    setNewExtraTitle('');
  };

  const handleConfirmAndSave = async () => {
    if (!planId) return;
    if (draftItems.length === 0) {
      setError(
        tx(
          'Add at least one activity to save to your Daily Planner.',
          'أضف نشاطًا واحدًا على الأقل لحفظه في مخططك اليومي.',
        ),
      );
      return;
    }
    setBusy(true);
    setError(null);
    const saveItemsRes = await updateStudyPlanItems(
      planId,
      draftItems.map((item) => ({
        ...item,
        id: item.id.startsWith('temp-') ? undefined : item.id,
        status: item.status === 'rejected' ? 'rejected' : 'suggested',
      })),
    );
    if (!saveItemsRes.ok) {
      setBusy(false);
      setError(saveItemsRes.error);
      return;
    }

    const approveRes = await approveStudyPlan(planId);
    setBusy(false);
    if (!approveRes.ok) {
      setError(approveRes.error);
      return;
    }
    onApproved(approveRes.data.affectedDates);
  };

  const stepIndex = step === 'subjects' ? 1 : step === 'topics' ? 2 : step === 'sources' ? 3 : 4;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="study-plan-wizard-title"
      className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center bg-black/85 backdrop-blur-xs p-0 sm:p-4"
      onClick={() => !busy && onClose()}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-[680px] max-h-[92dvh] rounded-t-3xl sm:rounded-3xl bg-[#0D0D0D] border border-[#262626] shadow-[0_24px_80px_rgba(0,0,0,0.8)] flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#1F1F1F] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#FFD600]" strokeWidth={2.2} />
              <h2
                id="study-plan-wizard-title"
                className="font-display font-bold text-[18px] text-white truncate"
              >
                {tx('Create My Study Plan', 'أنشئ خطتي الدراسية')}
              </h2>
            </div>
            <p className="text-[12px] text-[#9A9A9A] mt-0.5">
              {tx(
                `Step ${stepIndex} of 4 · 50/10 Focus Technique`,
                `الخطوة ${stepIndex} من 4 · تقنية التركيز 50/10`,
              )}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label={tx('Close study plan wizard', 'إغلاق معالج الخطة الدراسية')}
            className="w-9 h-9 rounded-xl bg-[#161616] border border-[#262626] flex items-center justify-center text-[#CFCFCF] hover:text-white cursor-pointer disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Step Progress Strip */}
        <div className="grid grid-cols-4 gap-1 px-5 pt-3 shrink-0">
          {([
            { id: 'subjects', label: tx('Subjects', 'المواد') },
            { id: 'topics', label: tx('Topics', 'الموضوعات') },
            { id: 'sources', label: tx('Sources', 'المصادر') },
            { id: 'timetable', label: tx('Timetable', 'الجدول') },
          ] as const).map((s, idx) => {
            const active = idx + 1 === stepIndex;
            const done = idx + 1 < stepIndex;
            return (
              <div key={s.id} className="space-y-1">
                <div
                  className={`h-1 rounded-full transition-colors ${
                    active || done ? 'bg-[#FFD600]' : 'bg-[#222222]'
                  }`}
                />
                <p
                  className={`text-[10.5px] font-semibold uppercase tracking-[0.05em] rtl:tracking-normal truncate ${
                    active ? 'text-[#FFD600]' : done ? 'text-[#CFCFCF]' : 'text-[#6F6F6F]'
                  }`}
                >
                  {s.label}
                </p>
              </div>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {loading ? (
            <div className="py-12 text-center text-[13.5px] text-[#9A9A9A]">
              {tx('Loading your study planning workspace…', 'جارٍ تحميل مساحة تخطيط الدراسة…')}
            </div>
          ) : (
            <>
              {error && (
                <div className="rounded-2xl bg-[#261414] border border-[#4D2424] px-4 py-3 text-[13px] text-[#FF9B92]">
                  {error}
                </div>
              )}

              {/* STEP 1 — SELECT SUBJECTS */}
              {step === 'subjects' && (
                <div className="space-y-4">
                  <div>
                    <h3 className="font-display font-bold text-[19px] text-white leading-snug">
                      {tx('Which subjects are you currently studying?', 'ما المواد التي تدرسها حاليًا؟')}
                    </h3>
                    <p className="mt-1 text-[13px] text-[#9A9A9A]">
                      {tx(
                        'Select one or more subjects, search below, or add a custom subject.',
                        'اختر مادة واحدة أو أكثر، أو ابحث أدناه، أو أضف مادة مخصصة.',
                      )}
                    </p>
                  </div>

                  {/* Selected Subjects Chips */}
                  {selectedSubjects.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {selectedSubjects.map((sub) => (
                        <button
                          key={sub.subjectName}
                          type="button"
                          onClick={() => toggleSubject(sub.subjectName, sub.isCustom)}
                          className="min-h-[34px] ps-3 pe-2 rounded-full bg-[#FFD600] text-black text-[12.5px] font-semibold flex items-center gap-1.5 cursor-pointer hover:bg-[#F5CE00]"
                        >
                          <span dir="auto">{sub.subjectName}</span>
                          <X className="w-3.5 h-3.5" strokeWidth={2.5} />
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Search */}
                  <div className="relative">
                    <Search className="w-4 h-4 text-[#777777] absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      dir="auto"
                      value={subjectSearch}
                      onChange={(e) => setSubjectSearch(e.target.value)}
                      placeholder={tx('Search subjects…', 'ابحث عن المواد…')}
                      className="w-full min-h-[42px] ps-10 pe-4 rounded-xl bg-[#141414] border border-[#262626] text-[13.5px] text-white placeholder-[#777777] focus:outline-none focus:border-[#FFD600]"
                    />
                  </div>

                  {/* Subject Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {filteredSubjects.map((name) => {
                      const isSelected = selectedSubjects.some(
                        (s) => s.subjectName.toLowerCase() === name.toLowerCase(),
                      );
                      return (
                        <button
                          key={name}
                          type="button"
                          onClick={() => toggleSubject(name)}
                          className={`min-h-[44px] px-3 py-2 rounded-xl border text-start text-[13px] font-semibold flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-[#1F1C0E] border-[#FFD600] text-[#FFD600]'
                              : 'bg-[#141414] border-[#242424] text-[#DCDCDC] hover:border-[#3A3A3A]'
                          }`}
                        >
                          <span className="truncate" dir="auto">{name}</span>
                          {isSelected && <Check className="w-4 h-4 shrink-0" strokeWidth={2.5} />}
                        </button>
                      );
                    })}
                  </div>

                  {/* Custom Subject */}
                  <div className="rounded-2xl bg-[#131313] border border-[#242424] p-3.5 space-y-2">
                    <label className="text-[12px] font-semibold text-[#CFCFCF]">
                      {tx('Missing a subject? Add your own', 'هل هناك مادة غير موجودة؟ أضفها بنفسك')}
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        dir="auto"
                        value={customSubjectInput}
                        onChange={(e) => setCustomSubjectInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addCustomSubject();
                          }
                        }}
                        placeholder={tx(
                          'e.g. Organic Chemistry, Further Maths…',
                          'مثال: الكيمياء العضوية، الرياضيات المتقدمة…',
                        )}
                        className="flex-1 min-h-[40px] px-3 rounded-xl bg-[#0D0D0D] border border-[#2A2A2A] text-[13.5px] text-white placeholder-[#777777] focus:outline-none focus:border-[#FFD600]"
                      />
                      <button
                        type="button"
                        onClick={addCustomSubject}
                        className="min-h-[40px] px-3.5 rounded-xl bg-[#222222] hover:bg-[#2C2C2C] text-white text-[13px] font-semibold flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        <Plus className="w-4 h-4" />
                        <span>{tx('Add', 'إضافة')}</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* STEP 2 — SELECT TOPICS */}
              {step === 'topics' && (
                <div className="space-y-4">
                  <div>
                    <h3 className="font-display font-bold text-[19px] text-white leading-snug">
                      {tx('Topics to cover in each subject', 'الموضوعات المطلوب تغطيتها في كل مادة')}
                    </h3>
                    <p className="mt-1 text-[13px] text-[#9A9A9A]">
                      {language === 'ar' ? (
                        <>
                          أضف موضوعًا واحدًا على الأقل لكل مادة قبل أن يبني{' '}
                          <span className="font-brand-latin">PATH</span> جدولك بنظام 50/10.
                        </>
                      ) : (
                        'Add at least one topic per subject before PATH builds your 50/10 timetable.'
                      )}
                    </p>
                  </div>

                  <div className="space-y-3">
                    {selectedSubjects.map((sub) => (
                      <div
                        key={sub.subjectName}
                        className="rounded-2xl bg-[#141414] border border-[#252525] p-4 space-y-3"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="text-[14.5px] font-display font-bold text-white flex items-center gap-2">
                              <BookOpen className="w-4 h-4 text-[#FFD600] shrink-0" />
                              <span>
                                {tx(
                                  `Which topics would you like to cover in ${sub.subjectName}?`,
                                  `ما الموضوعات التي تود تغطيتها في ${sub.subjectName}؟`,
                                )}
                              </span>
                            </p>
                            <p className="text-[11.5px] text-[#8C8C8C] mt-0.5">
                              {tx(
                                `${sub.topics.length} topic${sub.topics.length === 1 ? '' : 's'} added`,
                                `تمت إضافة ${sub.topics.length} موضوع`,
                              )}
                            </p>
                          </div>
                        </div>

                        {sub.topics.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {sub.topics.map((t) => (
                              <span
                                key={t}
                                className="inline-flex items-center gap-1.5 ps-3 pe-2 py-1 rounded-full bg-[#1E1C10] border border-[#FFD600]/40 text-[12.5px] text-[#F5E590]"
                              >
                                <span dir="auto">{t}</span>
                                <button
                                  type="button"
                                  onClick={() => removeTopicFromSubject(sub.subjectName, t)}
                                  aria-label={tx(`Remove ${t}`, `إزالة ${t}`)}
                                  className="text-[#CFCFCF] hover:text-white cursor-pointer"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="flex gap-2">
                          <input
                            type="text"
                            dir="auto"
                            value={topicInputs[sub.subjectName] ?? ''}
                            onChange={(e) =>
                              setTopicInputs((prev) => ({
                                ...prev,
                                [sub.subjectName]: e.target.value,
                              }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                addTopicToSubject(sub.subjectName);
                              }
                            }}
                            placeholder={tx(
                              `Add a topic for ${sub.subjectName}…`,
                              `أضف موضوعًا لمادة ${sub.subjectName}…`,
                            )}
                            className="flex-1 min-h-[40px] px-3 rounded-xl bg-[#0D0D0D] border border-[#2A2A2A] text-[13.5px] text-white placeholder-[#777777] focus:outline-none focus:border-[#FFD600]"
                          />
                          <button
                            type="button"
                            onClick={() => addTopicToSubject(sub.subjectName)}
                            className="min-h-[40px] px-3.5 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] text-black text-[13px] font-display font-bold flex items-center gap-1 cursor-pointer shrink-0"
                          >
                            <Plus className="w-4 h-4" strokeWidth={2.5} />
                            <span>{tx('Add', 'إضافة')}</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* STEP 3 — TASK SOURCES & AVAILABILITY */}
              {step === 'sources' && (
                <div className="space-y-4">
                  <div>
                    <h3 className="font-display font-bold text-[19px] text-white leading-snug">
                      {tx('Task sources & study hours', 'مصادر المهام وساعات الدراسة')}
                    </h3>
                    <p className="mt-1 text-[13px] text-[#9A9A9A]">
                      {tx(
                        'Use personal tasks, classroom deadlines, or both. Works even if you are not in any classroom.',
                        'استخدم مهامك الشخصية أو مواعيد الفصول الدراسية أو كليهما. يعمل حتى لو لم تنضم إلى أي فصل.',
                      )}
                    </p>
                  </div>

                  {/* Personal Tasks */}
                  <div className="rounded-2xl bg-[#141414] border border-[#252525] p-4 space-y-3">
                    <label className="flex items-center justify-between gap-3 cursor-pointer">
                      <div>
                        <p className="text-[14px] font-semibold text-white">
                          {tx('Include personal tasks', 'تضمين المهام الشخصية')}
                        </p>
                        <p className="text-[12px] text-[#8C8C8C]">
                          {tx(
                            'Add extra revision goals or essays you want to complete.',
                            'أضف أهداف مراجعة إضافية أو مقالات تريد إنجازها.',
                          )}
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={includePersonal}
                        onChange={(e) => setIncludePersonal(e.target.checked)}
                        className="w-5 h-5 accent-[#FFD600] cursor-pointer"
                      />
                    </label>

                    {includePersonal && (
                      <div className="space-y-2.5 pt-1">
                        <div className="flex gap-2">
                          <input
                            type="text"
                            dir="auto"
                            value={personalTaskInput}
                            onChange={(e) => setPersonalTaskInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                addPersonalTask();
                              }
                            }}
                            placeholder={tx(
                              'e.g. Finish past paper Q1–Q5',
                              'مثال: إنهاء أسئلة الامتحان السابق س1–س5',
                            )}
                            className="flex-1 min-h-[40px] px-3 rounded-xl bg-[#0D0D0D] border border-[#2A2A2A] text-[13.5px] text-white placeholder-[#777777] focus:outline-none focus:border-[#FFD600]"
                          />
                          <button
                            type="button"
                            onClick={addPersonalTask}
                            className="min-h-[40px] px-3.5 rounded-xl bg-[#222222] hover:bg-[#2C2C2C] text-white text-[13px] font-semibold cursor-pointer"
                          >
                            {tx('Add', 'إضافة')}
                          </button>
                        </div>
                        {personalTasks.length > 0 && (
                          <ul className="space-y-1.5">
                            {personalTasks.map((pt, idx) => (
                              <li
                                key={`${pt}-${idx}`}
                                className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#0D0D0D] border border-[#222222] text-[13px] text-[#E6E6E6]"
                              >
                                <span className="truncate" dir="auto">{pt}</span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPersonalTasks((prev) => prev.filter((_, i) => i !== idx))
                                  }
                                  className="text-[#8C8C8C] hover:text-white cursor-pointer"
                                  aria-label={tx('Remove task', 'إزالة المهمة')}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Classroom Assignments & Deadlines */}
                  <div className="rounded-2xl bg-[#141414] border border-[#252525] p-4 space-y-3">
                    <label className="flex items-center justify-between gap-3 cursor-pointer">
                      <div>
                        <p className="text-[14px] font-semibold text-white">
                          {tx('Include classroom deadlines', 'تضمين مواعيد الفصول الدراسية')}
                        </p>
                        <p className="text-[12px] text-[#8C8C8C]">
                          {classroomDeadlines.length > 0
                            ? tx(
                                `${classroomDeadlines.length} upcoming item${classroomDeadlines.length === 1 ? '' : 's'} found`,
                                `تم العثور على ${classroomDeadlines.length} موعد قادم`,
                              )
                            : tx(
                                'No pending classroom deadlines found — you can still create a complete personal plan.',
                                'لا توجد مواعيد فصول معلقة — يمكنك إنشاء خطة شخصية كاملة.',
                              )}
                        </p>
                      </div>
                      <input
                        type="checkbox"
                        checked={includeClassroom}
                        onChange={(e) => setIncludeClassroom(e.target.checked)}
                        className="w-5 h-5 accent-[#FFD600] cursor-pointer"
                      />
                    </label>

                    {includeClassroom && classroomDeadlines.length > 0 && (
                      <div className="space-y-1.5 max-h-[160px] overflow-y-auto pe-1">
                        {classroomDeadlines.map((d) => {
                          const key = `${d.sourceKind}:${d.refId}`;
                          const checked = selectedClassroomRefs.includes(key);
                          return (
                            <label
                              key={key}
                              className="flex items-center gap-3 px-3 py-2 rounded-xl bg-[#0D0D0D] border border-[#222222] cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleClassroomRef(key)}
                                className="w-4 h-4 accent-[#FFD600]"
                              />
                              <div className="min-w-0 flex-1">
                                <p className="text-[13px] font-semibold text-white truncate" dir="auto">
                                  {d.title}
                                </p>
                                <p className="text-[11.5px] text-[#8C8C8C] truncate">
                                  <span dir="auto">{d.classroomName}</span>
                                  {d.dueDate ? ` · ${tx('Due', 'الاستحقاق')} ${d.dueDate}` : ''}
                                </p>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Schedule Window & Commitments */}
                  <div className="rounded-2xl bg-[#141414] border border-[#252525] p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="space-y-1">
                      <span className="text-[12px] font-semibold text-[#CFCFCF]">
                        {tx('Start date', 'تاريخ البدء')}
                      </span>
                      <input
                        type="date"
                        dir="ltr"
                        value={startDate}
                        onChange={(e) => setStartDate(e.target.value)}
                        className="w-full min-h-[40px] px-3 rounded-xl bg-[#0D0D0D] border border-[#2A2A2A] text-[13px] text-white focus:outline-none focus:border-[#FFD600]"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[12px] font-semibold text-[#CFCFCF]">
                        {tx('End date', 'تاريخ الانتهاء')}
                      </span>
                      <input
                        type="date"
                        dir="ltr"
                        value={endDate}
                        min={startDate}
                        onChange={(e) => setEndDate(e.target.value)}
                        className="w-full min-h-[40px] px-3 rounded-xl bg-[#0D0D0D] border border-[#2A2A2A] text-[13px] text-white focus:outline-none focus:border-[#FFD600]"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[12px] font-semibold text-[#CFCFCF]">
                        {language === 'fr'
                          ? `Heures d’étude quotidiennes (${dailyHours} h)`
                          : tx(`Daily study hours (${dailyHours}h)`, `ساعات الدراسة اليومية (${dailyHours} س)`)}
                      </span>
                      <input
                        type="range"
                        min={1}
                        max={12}
                        step={0.5}
                        value={dailyHours}
                        onChange={(e) => setDailyHours(Number(e.target.value))}
                        className="w-full accent-[#FFD600] mt-2"
                      />
                      <div className="flex items-center justify-between text-[10.5px] text-[#7D7D7D] tabular-nums" dir="ltr">
                        <span>1h</span>
                        <span>4h</span>
                        <span>8h</span>
                        <span>12h</span>
                      </div>
                      {dailyHours >= 4 && (
                        <p className="text-[11px] text-[#34D399] pt-0.5">
                          {language === 'fr'
                            ? 'Inclut une pause prolongée de 1 h après chaque tranche de 4 h d’étude.'
                            : tx(
                                'Includes a 1-hour extended break after every 4 hours of study.',
                                'يتضمن استراحة ممتدة لمدة ساعة بعد كل 4 ساعات من الدراسة.',
                              )}
                        </p>
                      )}
                    </label>
                    <label className="space-y-1">
                      <span className="text-[12px] font-semibold text-[#CFCFCF]">
                        {tx('Preferred start time', 'وقت البدء المفضّل')}
                      </span>
                      <input
                        type="time"
                        dir="ltr"
                        value={preferredStartTime}
                        onChange={(e) => setPreferredStartTime(e.target.value)}
                        className="w-full min-h-[40px] px-3 rounded-xl bg-[#0D0D0D] border border-[#2A2A2A] text-[13px] text-white focus:outline-none focus:border-[#FFD600]"
                      />
                    </label>
                    <label className="sm:col-span-2 space-y-1">
                      <span className="text-[12px] font-semibold text-[#CFCFCF]">
                        {tx('Existing commitments (optional)', 'الالتزامات الحالية (اختياري)')}
                      </span>
                      <input
                        type="text"
                        dir="auto"
                        value={commitmentsText}
                        onChange={(e) => setCommitmentsText(e.target.value)}
                        placeholder={tx(
                          'e.g. Football practice Tue/Thu 5–6:30 PM, dinner at 8 PM',
                          'مثال: تمرين كرة القدم الثلاثاء/الخميس 5–6:30 م، العشاء 8 م',
                        )}
                        className="w-full min-h-[40px] px-3 rounded-xl bg-[#0D0D0D] border border-[#2A2A2A] text-[13px] text-white placeholder-[#777777] focus:outline-none focus:border-[#FFD600]"
                      />
                    </label>
                  </div>

                  {!aiConfigured && (
                    <div className="flex items-start gap-2.5 rounded-2xl bg-[#18160E] border border-[#3B3314] px-3.5 py-3 text-[12.5px] text-[#E8DFB0]">
                      <Info className="w-4 h-4 text-[#FFD600] shrink-0 mt-0.5" />
                      <p>
                        {language === 'ar' ? (
                          <>
                            خدمة الجدولة بالذكاء الاصطناعي غير مُعدّة على هذا الخادم. سيُنشئ{' '}
                            <span className="font-brand-latin">PATH</span> جدولًا مبدئيًا متوازنًا بنظام 50/10 من مدخلاتك يمكنك تعديله بالكامل قبل الحفظ.
                          </>
                        ) : (
                          'AI timetable service is not configured on this server. PATH will generate a balanced 50/10 draft schedule from your inputs that you can fully edit before saving.'
                        )}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* STEP 4 — REVIEW & EDIT TIMETABLE */}
              {step === 'timetable' && (
                <div className="space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-display font-bold text-[19px] text-white">
                          {tx('Review your 50/10 timetable', 'راجع جدولك بنظام 50/10')}
                        </h3>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                            planMeta?.timetableSource === 'ai'
                              ? 'bg-[#FFD600]/20 text-[#FFD600]'
                              : 'bg-[#1E1E1E] text-[#CFCFCF]'
                          }`}
                        >
                          {planMeta?.timetableSource === 'ai'
                            ? tx('AI Suggested', 'مقترح بالذكاء الاصطناعي')
                            : tx('Draft 50/10 Schedule', 'مسودة جدول 50/10')}
                        </span>
                      </div>
                      {planMeta?.timetableNotice && (
                        <p className="mt-1 text-[12.5px] text-[#9A9A9A] leading-relaxed" dir="auto">
                          {planMeta.timetableNotice}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleGenerateTimetable()}
                      className="min-h-[36px] px-3 rounded-xl bg-[#1A1A1A] border border-[#2C2C2C] text-[12px] font-semibold text-white flex items-center gap-1.5 cursor-pointer shrink-0 hover:border-[#FFD600]/50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                      <span>{tx('Regenerate', 'إعادة التوليد')}</span>
                    </button>
                  </div>

                  {/* Timetable items list */}
                  <div className="space-y-2.5">
                    {draftItems.map((item, idx) => (
                      <div
                        key={item.id}
                        className="rounded-2xl bg-[#141414] border border-[#252525] p-3.5 space-y-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <input
                              type="text"
                              dir="auto"
                              value={item.title}
                              onChange={(e) => updateDraftItem(idx, { title: e.target.value })}
                              className="w-full bg-transparent text-[14px] font-semibold text-white focus:outline-none border-b border-transparent focus:border-[#FFD600]"
                            />
                            <p className="text-[11.5px] text-[#8C8C8C] mt-0.5 truncate">
                              <span dir="auto">{item.subjectName || tx('Study', 'مذاكرة')}</span>
                              {item.breakMinutes > 0
                                ? ` · ${tx(`${item.breakMinutes}m break after`, `استراحة ${item.breakMinutes} د بعدها`)}`
                                : ''}
                            </p>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => moveDraftItem(idx, -1)}
                              disabled={idx === 0}
                              aria-label={tx('Move up', 'تحريك للأعلى')}
                              className="w-7 h-7 rounded-lg bg-[#1C1C1C] flex items-center justify-center text-[#BDBDBD] hover:text-white disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveDraftItem(idx, 1)}
                              disabled={idx === draftItems.length - 1}
                              aria-label={tx('Move down', 'تحريك للأسفل')}
                              className="w-7 h-7 rounded-lg bg-[#1C1C1C] flex items-center justify-center text-[#BDBDBD] hover:text-white disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => removeDraftItem(idx)}
                              aria-label={tx('Remove activity', 'إزالة النشاط')}
                              className="w-7 h-7 rounded-lg bg-[#261414] flex items-center justify-center text-[#FF9B92] hover:bg-[#361B1B] cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-2">
                          <label className="flex items-center gap-1.5 rounded-xl bg-[#0D0D0D] border border-[#242424] px-2.5 py-1.5">
                            <Calendar className="w-3.5 h-3.5 text-[#FFD600] shrink-0" />
                            <input
                              type="date"
                              dir="ltr"
                              value={item.taskDate}
                              onChange={(e) => updateDraftItem(idx, { taskDate: e.target.value })}
                              className="w-full min-w-0 bg-transparent text-[11.5px] text-white focus:outline-none"
                            />
                          </label>
                          <label className="flex items-center gap-1.5 rounded-xl bg-[#0D0D0D] border border-[#242424] px-2.5 py-1.5">
                            <Clock className="w-3.5 h-3.5 text-[#FFD600] shrink-0" />
                            <input
                              type="time"
                              dir="ltr"
                              value={item.startTime}
                              onChange={(e) => updateDraftItem(idx, { startTime: e.target.value })}
                              className="w-full min-w-0 bg-transparent text-[11.5px] text-white focus:outline-none"
                            />
                          </label>
                          <label className="flex items-center gap-1 rounded-xl bg-[#0D0D0D] border border-[#242424] px-2.5 py-1.5">
                            <input
                              type="number"
                              dir="ltr"
                              min={10}
                              max={240}
                              step={5}
                              value={item.durationMinutes}
                              onChange={(e) =>
                                updateDraftItem(idx, {
                                  durationMinutes: Math.max(10, Math.min(240, Number(e.target.value) || 50)),
                                })
                              }
                              className="w-full min-w-0 bg-transparent text-[11.5px] text-white tabular-nums focus:outline-none"
                            />
                            <span className="text-[11px] text-[#8C8C8C] shrink-0">{tx('min', 'د')}</span>
                          </label>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Add extra activity */}
                  <div className="rounded-2xl bg-[#131313] border border-dashed border-[#2C2C2C] p-3.5 space-y-2.5">
                    <p className="text-[12px] font-semibold text-[#CFCFCF]">
                      {tx('Add another study block', 'إضافة جلسة مذاكرة أخرى')}
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        type="text"
                        dir="auto"
                        value={newExtraTitle}
                        onChange={(e) => setNewExtraTitle(e.target.value)}
                        placeholder={tx('Activity title…', 'عنوان النشاط…')}
                        className="sm:col-span-3 min-h-[38px] px-3 rounded-xl bg-[#0D0D0D] border border-[#262626] text-[13px] text-white placeholder-[#777777] focus:outline-none focus:border-[#FFD600]"
                      />
                      <input
                        type="date"
                        dir="ltr"
                        value={newExtraDate}
                        onChange={(e) => setNewExtraDate(e.target.value)}
                        className="min-h-[38px] px-2.5 rounded-xl bg-[#0D0D0D] border border-[#262626] text-[12px] text-white focus:outline-none focus:border-[#FFD600]"
                      />
                      <input
                        type="time"
                        dir="ltr"
                        value={newExtraTime}
                        onChange={(e) => setNewExtraTime(e.target.value)}
                        className="min-h-[38px] px-2.5 rounded-xl bg-[#0D0D0D] border border-[#262626] text-[12px] text-white focus:outline-none focus:border-[#FFD600]"
                      />
                      <button
                        type="button"
                        onClick={addExtraDraftItem}
                        className="min-h-[38px] px-3 rounded-xl bg-[#222222] hover:bg-[#2E2E2E] text-white text-[12.5px] font-semibold flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                        <span>{tx('Add Block', 'إضافة جلسة')}</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer Controls */}
        <div className="px-5 py-3.5 border-t border-[#1F1F1F] bg-[#0B0B0B] flex items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setError(null);
              if (step === 'subjects') onClose();
              else if (step === 'topics') setStep('subjects');
              else if (step === 'sources') setStep('topics');
              else setStep('sources');
            }}
            className="min-h-[42px] px-4 rounded-xl bg-[#161616] border border-[#262626] text-[13.5px] font-semibold text-[#CFCFCF] hover:text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <ArrowLeft className="w-4 h-4 rtl:rotate-180" />
            <span>{step === 'subjects' ? tx('Cancel', 'إلغاء') : tx('Back', 'رجوع')}</span>
          </button>

          {step === 'subjects' && (
            <button
              type="button"
              disabled={busy || loading}
              onClick={() => void handleNextFromSubjects()}
              className="min-h-[42px] px-5 rounded-full bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[13.5px] flex items-center gap-1.5 cursor-pointer disabled:opacity-55"
            >
              <span>{busy ? tx('Saving…', 'جارٍ الحفظ…') : tx('Next: Select Topics', 'التالي: اختيار الموضوعات')}</span>
              <ArrowRight className="w-4 h-4 rtl:rotate-180" strokeWidth={2.5} />
            </button>
          )}

          {step === 'topics' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleNextFromTopics()}
              className="min-h-[42px] px-5 rounded-full bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[13.5px] flex items-center gap-1.5 cursor-pointer disabled:opacity-55"
            >
              <span>{busy ? tx('Saving…', 'جارٍ الحفظ…') : tx('Next: Sources & Hours', 'التالي: المصادر والساعات')}</span>
              <ArrowRight className="w-4 h-4 rtl:rotate-180" strokeWidth={2.5} />
            </button>
          )}

          {step === 'sources' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleGenerateTimetable()}
              className="min-h-[42px] px-5 rounded-full bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[13.5px] flex items-center gap-1.5 cursor-pointer disabled:opacity-55"
            >
              <Sparkles className="w-4 h-4" strokeWidth={2.2} />
              <span>{busy ? tx('Building timetable…', 'جارٍ إنشاء الجدول…') : tx('Generate 50/10 Timetable', 'إنشاء جدول 50/10')}</span>
            </button>
          )}

          {step === 'timetable' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleConfirmAndSave()}
              className="min-h-[42px] px-5 rounded-full bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[13.5px] flex items-center gap-1.5 cursor-pointer disabled:opacity-55"
            >
              <Check className="w-4 h-4" strokeWidth={2.5} />
              <span>{busy ? tx('Saving…', 'جارٍ الحفظ…') : tx('Confirm & Add to Planner', 'تأكيد وإضافة للمخطط')}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
