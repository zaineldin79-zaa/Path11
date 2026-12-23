import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express, Request, Response } from 'express';
import { db } from './db.ts';
import type { UserRecord, UserType } from './db.ts';

interface Deps {
  getAuthenticatedUser: (req: Request) => UserRecord | null;
}

const BACKUPS_DIR = path.resolve(process.cwd(), '.data', 'backups');
const MAX_BACKUPS_PER_USER = 15;
const BACKUP_RETENTION_DAYS = 90;

function ensureBackupsDir(): void {
  if (!fs.existsSync(BACKUPS_DIR)) {
    fs.mkdirSync(BACKUPS_DIR, { recursive: true, mode: 0o700 });
  }
}

function resolveBackupFilePath(fileName: string): string | null {
  if (!fileName || !/^[a-f0-9-]{36}\.json$/.test(fileName)) return null;
  const resolved = path.resolve(BACKUPS_DIR, fileName);
  if (!resolved.startsWith(BACKUPS_DIR + path.sep)) return null;
  return resolved;
}

function sha256Hex(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function escapeLike(q: string): string {
  return q.replace(/[\\%_]/g, '\\$&');
}

interface AchievementDef {
  code: string;
  role: UserType;
  category: 'study' | 'academic' | 'classroom' | 'teacher' | 'parent';
  titleEn: string;
  titleAr: string;
  descriptionEn: string;
  descriptionAr: string;
  iconName: string;
  check: (userId: string) => boolean;
}

const ACHIEVEMENT_DEFS: AchievementDef[] = [
  // Student achievements (calm, balanced, genuine events only — no unhealthy study incentives)
  {
    code: 'student_first_focus',
    role: 'student',
    category: 'study',
    titleEn: 'First Focus Session',
    titleAr: 'أول جلسة تركيز',
    descriptionEn: 'Completed your first recorded focus session.',
    descriptionAr: 'أكملت أول جلسة تركيز مسجلة.',
    iconName: 'timer',
    check: (uid) =>
      Number(
        (
          db
            .prepare("SELECT COUNT(*) AS c FROM study_focus_sessions WHERE user_id = ? AND status = 'completed'")
            .get(uid) as { c: number }
        ).c,
      ) >= 1,
  },
  {
    code: 'student_consistent_planner',
    role: 'student',
    category: 'study',
    titleEn: 'Steady Planner',
    titleAr: 'مخطط منتظم',
    descriptionEn: 'Completed planned tasks across 3 different days.',
    descriptionAr: 'أكملت مهامك المجدولة في 3 أيام مختلفة.',
    iconName: 'calendar',
    check: (uid) =>
      Number(
        (
          db
            .prepare('SELECT COUNT(DISTINCT task_date) AS c FROM planner_tasks WHERE user_id = ? AND is_completed = 1')
            .get(uid) as { c: number }
        ).c,
      ) >= 3,
  },
  {
    code: 'student_first_submission',
    role: 'student',
    category: 'academic',
    titleEn: 'First Submission',
    titleAr: 'أول تسليم',
    descriptionEn: 'Submitted your first classroom assignment or exam.',
    descriptionAr: 'سلّمت أول واجب أو امتحان دراسي.',
    iconName: 'check',
    check: (uid) => {
      const sm = Number(
        (db.prepare('SELECT COUNT(*) AS c FROM smartmark_submissions WHERE student_id = ?').get(uid) as { c: number }).c,
      );
      const hw = Number(
        (
          db
            .prepare("SELECT COUNT(*) AS c FROM homework_submissions WHERE student_id = ? AND status != 'in_progress'")
            .get(uid) as { c: number }
        ).c,
      );
      const ex = Number(
        (db.prepare('SELECT COUNT(*) AS c FROM exam_submissions WHERE student_id = ?').get(uid) as { c: number }).c,
      );
      return sm + hw + ex >= 1;
    },
  },
  {
    code: 'student_classroom_member',
    role: 'student',
    category: 'classroom',
    titleEn: 'Classroom Explorer',
    titleAr: 'مستكشف الصفوف',
    descriptionEn: 'Joined a PATH classroom.',
    descriptionAr: 'انضممت إلى فصل دراسي في PATH.',
    iconName: 'users',
    check: (uid) =>
      Number(
        (
          db
            .prepare("SELECT COUNT(*) AS c FROM classroom_members WHERE user_id = ? AND role = 'student'")
            .get(uid) as { c: number }
        ).c,
      ) >= 1,
  },
  {
    code: 'student_revision_starter',
    role: 'student',
    category: 'academic',
    titleEn: 'Smart Reviser',
    titleAr: 'مراجع ذكي',
    descriptionEn: 'Accepted or completed a Smart Revision goal.',
    descriptionAr: 'اعتمدت أو أكملت هدف مراجعة ذكية.',
    iconName: 'sparkles',
    check: (uid) =>
      Number(
        (
          db
            .prepare(
              "SELECT COUNT(*) AS c FROM revision_recommendations WHERE student_id = ? AND status IN ('accepted', 'completed')",
            )
            .get(uid) as { c: number }
        ).c,
      ) >= 1,
  },
  // Teacher achievements
  {
    code: 'teacher_first_classroom',
    role: 'teacher',
    category: 'teacher',
    titleEn: 'Classroom Builder',
    titleAr: 'مؤسس الصفوف',
    descriptionEn: 'Created your first PATH classroom.',
    descriptionAr: 'أنشأت أول فصل دراسي لك في PATH.',
    iconName: 'graduation',
    check: (uid) =>
      Number((db.prepare('SELECT COUNT(*) AS c FROM classrooms WHERE created_by = ?').get(uid) as { c: number }).c) >= 1,
  },
  {
    code: 'teacher_first_smartmark',
    role: 'teacher',
    category: 'teacher',
    titleEn: 'SmartMark Pioneer',
    titleAr: 'رائد SmartMark',
    descriptionEn: 'Published your first SmartMark assignment.',
    descriptionAr: 'نشرت أول واجب عبر SmartMark.',
    iconName: 'sparkles',
    check: (uid) =>
      Number(
        (db.prepare('SELECT COUNT(*) AS c FROM smartmark_assignments WHERE created_by = ?').get(uid) as { c: number }).c,
      ) >= 1,
  },
  {
    code: 'teacher_question_bank_curator',
    role: 'teacher',
    category: 'teacher',
    titleEn: 'Question Curator',
    titleAr: 'منسّق بنك الأسئلة',
    descriptionEn: 'Saved 3 or more questions in your Question Bank.',
    descriptionAr: 'حفظت 3 أسئلة أو أكثر في بنك الأسئلة.',
    iconName: 'book',
    check: (uid) =>
      Number(
        (
          db
            .prepare('SELECT COUNT(*) AS c FROM question_bank_items WHERE teacher_id = ? AND deleted_at IS NULL')
            .get(uid) as { c: number }
        ).c,
      ) >= 3,
  },
  {
    code: 'teacher_marking_mentor',
    role: 'teacher',
    category: 'teacher',
    titleEn: 'Dedicated Reviewer',
    titleAr: 'مراجع متفانٍ',
    descriptionEn: 'Completed teacher review on a student submission.',
    descriptionAr: 'أكملت مراجعة تسليم أحد الطلاب.',
    iconName: 'award',
    check: (uid) =>
      Number(
        (
          db
            .prepare(
              `SELECT COUNT(*) AS c
               FROM smartmark_submissions s
               INNER JOIN smartmark_assignments a ON a.id = s.assignment_id
               WHERE a.created_by = ? AND s.status = 'teacher_reviewed'`,
            )
            .get(uid) as { c: number }
        ).c,
      ) >= 1,
  },
  // Parent achievements
  {
    code: 'parent_connected',
    role: 'parent',
    category: 'parent',
    titleEn: 'Connected Supporter',
    titleAr: 'داعم متواصل',
    descriptionEn: 'Connected with your child after approval.',
    descriptionAr: 'ارتبطت بحساب ابنك أو ابنتك بعد الموافقة.',
    iconName: 'users',
    check: (uid) =>
      Number(
        (
          db
            .prepare("SELECT COUNT(*) AS c FROM parent_student_links WHERE parent_id = ? AND status = 'approved'")
            .get(uid) as { c: number }
        ).c,
      ) >= 1,
  },
  {
    code: 'parent_weekly_reader',
    role: 'parent',
    category: 'parent',
    titleEn: 'Weekly Check-In',
    titleAr: 'متابعة أسبوعية',
    descriptionEn: 'Reviewed a weekly academic progress report.',
    descriptionAr: 'اطّلعت على تقرير التقدم الأسبوعي.',
    iconName: 'calendar',
    check: (uid) =>
      Number(
        (db.prepare('SELECT COUNT(*) AS c FROM parent_weekly_reports WHERE parent_id = ?').get(uid) as { c: number }).c,
      ) >= 1,
  },
];

function evaluateAndAwardAchievements(user: UserRecord) {
  const role = user.user_type;
  if (role !== 'student' && role !== 'teacher' && role !== 'parent') {
    return { newlyUnlocked: [], all: [] };
  }

  const defs = ACHIEVEMENT_DEFS.filter((d) => d.role === role);
  const existingRows = db
    .prepare('SELECT achievement_code, unlocked_at FROM user_achievements WHERE user_id = ?')
    .all(user.id) as Array<{ achievement_code: string; unlocked_at: string }>;
  const existingMap = new Map(existingRows.map((r) => [r.achievement_code, r.unlocked_at]));

  const insertStmt = db.prepare(
    `INSERT OR IGNORE INTO user_achievements (
       id, user_id, achievement_code, role, category, title_en, title_ar,
       description_en, description_ar, icon_name, unlocked_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  const newlyUnlocked: Array<{
    code: string;
    category: string;
    titleEn: string;
    titleAr: string;
    descriptionEn: string;
    descriptionAr: string;
    iconName: string;
    unlockedAt: string;
  }> = [];

  const all = defs.map((def) => {
    let unlockedAt = existingMap.get(def.code) ?? null;
    if (!unlockedAt) {
      let qualifies = false;
      try {
        qualifies = def.check(user.id);
      } catch {
        qualifies = false;
      }
      if (qualifies) {
        const nowIso = new Date().toISOString();
        const res = insertStmt.run(
          crypto.randomUUID(),
          user.id,
          def.code,
          def.role,
          def.category,
          def.titleEn,
          def.titleAr,
          def.descriptionEn,
          def.descriptionAr,
          def.iconName,
          nowIso,
        );
        if (Number(res.changes ?? 0) > 0) {
          unlockedAt = nowIso;
          newlyUnlocked.push({
            code: def.code,
            category: def.category,
            titleEn: def.titleEn,
            titleAr: def.titleAr,
            descriptionEn: def.descriptionEn,
            descriptionAr: def.descriptionAr,
            iconName: def.iconName,
            unlockedAt: nowIso,
          });
        }
      }
    }
    return {
      code: def.code,
      category: def.category,
      titleEn: def.titleEn,
      titleAr: def.titleAr,
      descriptionEn: def.descriptionEn,
      descriptionAr: def.descriptionAr,
      iconName: def.iconName,
      unlocked: Boolean(unlockedAt),
      unlockedAt,
    };
  });

  return { newlyUnlocked, all };
}

function getSettingsShortcuts(role: UserType | null) {
  const base = [
    { id: 'appearance', titleEn: 'Appearance (Dark / Light / System)', titleAr: 'المظهر (داكن / فاتح / النظام)', section: 'appearance' },
    { id: 'language', titleEn: 'Language (English / Arabic)', titleAr: 'اللغة (الإنجليزية / العربية)', section: 'language' },
    { id: 'sound', titleEn: 'Sound & Haptics', titleAr: 'الصوت والاهتزاز', section: 'sound' },
    { id: 'notifications', titleEn: 'Notifications', titleAr: 'الإشعارات', section: 'notifications' },
    { id: 'privacy', titleEn: 'Privacy & Security', titleAr: 'الخصوصية والأمان', section: 'privacy' },
    { id: 'backup', titleEn: 'Data Backup & Recovery', titleAr: 'النسخ الاحتياطي والاستعادة', section: 'backup' },
  ];
  if (role === 'student') {
    base.push(
      { id: 'planner', titleEn: 'Smart Planner Settings', titleAr: 'إعدادات المخطط الذكي', section: 'planner' },
      { id: 'focus_timer', titleEn: 'Focus Timer Settings', titleAr: 'إعدادات مؤقت التركيز', section: 'focus_timer' },
      { id: 'path_lock', titleEn: 'PATH LOCK Settings', titleAr: 'إعدادات PATH LOCK', section: 'path_lock' },
    );
  } else if (role === 'teacher') {
    base.push(
      { id: 'teacher_smartmark', titleEn: 'PATH SmartMark Settings', titleAr: 'إعدادات SmartMark', section: 'teacher_smartmark' },
      { id: 'teacher_assignments', titleEn: 'Assignment Management', titleAr: 'إدارة الواجبات', section: 'teacher_assignments' },
    );
  } else if (role === 'parent') {
    base.push(
      { id: 'parent_alerts', titleEn: 'Alerts & Achievements', titleAr: 'التنبيهات والإنجازات', section: 'parent_alerts' },
      { id: 'parent_children', titleEn: 'Children & Connections', titleAr: 'الأبناء والارتباطات', section: 'parent_children' },
    );
  }
  return base;
}

function buildUserBackupPayload(user: UserRecord) {
  const settings = db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(user.id) ?? null;
  const achievements = db.prepare('SELECT * FROM user_achievements WHERE user_id = ?').all(user.id);

  if (user.user_type === 'student') {
    const plannerTasks = db.prepare('SELECT * FROM planner_tasks WHERE user_id = ?').all(user.id);
    const revisionItems = db.prepare('SELECT * FROM revision_recommendations WHERE student_id = ?').all(user.id);
    const studyPlans = db.prepare('SELECT * FROM study_plans WHERE user_id = ?').all(user.id);
    return {
      version: 1,
      role: 'student',
      userId: user.id,
      exportedAt: new Date().toISOString(),
      counts: {
        plannerTasks: plannerTasks.length,
        revisionItems: revisionItems.length,
        studyPlans: studyPlans.length,
        achievements: achievements.length,
      },
      data: { settings, plannerTasks, revisionItems, studyPlans, achievements },
    };
  }

  if (user.user_type === 'teacher') {
    const questionBank = db
      .prepare('SELECT * FROM question_bank_items WHERE teacher_id = ?')
      .all(user.id);
    const classrooms = db
      .prepare('SELECT id, name, subject, description, created_at FROM classrooms WHERE created_by = ?')
      .all(user.id);
    return {
      version: 1,
      role: 'teacher',
      userId: user.id,
      exportedAt: new Date().toISOString(),
      counts: {
        questionBank: questionBank.length,
        classrooms: classrooms.length,
        achievements: achievements.length,
      },
      data: { settings, questionBank, classrooms, achievements },
    };
  }

  const weeklyReports = db
    .prepare('SELECT * FROM parent_weekly_reports WHERE parent_id = ?')
    .all(user.id);
  return {
    version: 1,
    role: 'parent',
    userId: user.id,
    exportedAt: new Date().toISOString(),
    counts: {
      weeklyReports: weeklyReports.length,
      achievements: achievements.length,
    },
    data: { settings, weeklyReports, achievements },
  };
}

function pruneExcessBackups(userId: string): void {
  const rows = db
    .prepare('SELECT id, file_name, expires_at FROM data_backups WHERE user_id = ? ORDER BY created_at DESC')
    .all(userId) as Array<{ id: string; file_name: string; expires_at: string }>;
  const nowIso = new Date().toISOString();
  const toRemove = rows.filter((r, idx) => idx >= MAX_BACKUPS_PER_USER || r.expires_at < nowIso);

  for (const row of toRemove) {
    const fp = resolveBackupFilePath(row.file_name);
    if (fp && fs.existsSync(fp)) {
      try {
        fs.unlinkSync(fp);
      } catch {
        // ignore missing/locked file
      }
    }
    db.prepare('DELETE FROM data_backups WHERE id = ? AND user_id = ?').run(row.id, userId);
  }
}

export function registerPlatformExpansionRoutes(app: Express, deps: Deps): void {
  // ─── 8. PATH ACHIEVEMENTS (All Roles) ──────────────────────────────────────
  app.get('/api/achievements', (req, res) => {
    const user = deps.getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const { newlyUnlocked, all } = evaluateAndAwardAchievements(user);
    res.json({
      role: user.user_type,
      unlockedCount: all.filter((a) => a.unlocked).length,
      totalCount: all.length,
      newlyUnlocked,
      achievements: all,
    });
  });

  app.post('/api/achievements/evaluate', (req, res) => {
    const user = deps.getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }
    const { newlyUnlocked, all } = evaluateAndAwardAchievements(user);
    res.json({
      role: user.user_type,
      unlockedCount: all.filter((a) => a.unlocked).length,
      totalCount: all.length,
      newlyUnlocked,
      achievements: all,
    });
  });

  // ─── 9. PATH SMART SEARCH (Strictly Role-Isolated, Zero Leaks) ─────────────
  app.get('/api/search', (req, res) => {
    const user = deps.getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    const settingsShortcuts = getSettingsShortcuts(user.user_type);

    if (!q) {
      res.json({
        query: '',
        role: user.user_type,
        suggestions: settingsShortcuts.slice(0, 4).map((s) => ({
          id: `set:${s.id}`,
          category: 'settings',
          title: s.titleEn,
          titleAr: s.titleAr,
          subtitle: 'Settings',
          navTarget: { screen: 'settings', section: s.section },
        })),
        results: [],
      });
      return;
    }

    const qLower = q.toLowerCase();
    const pat = `%${escapeLike(q)}%`;
    const results: Array<{
      id: string;
      category: string;
      title: string;
      subtitle: string;
      navTarget: { screen: string; section?: string; subtab?: string; classroomId?: string; itemId?: string };
    }> = [];

    // Role-scoped Settings matches
    for (const s of settingsShortcuts) {
      if (s.titleEn.toLowerCase().includes(qLower) || s.titleAr.includes(q)) {
        results.push({
          id: `set:${s.id}`,
          category: 'settings',
          title: s.titleEn,
          subtitle: s.titleAr,
          navTarget: { screen: 'settings', section: s.section },
        });
      }
    }

    if (user.user_type === 'student') {
      const classes = db
        .prepare(
          `SELECT c.id, c.name, c.subject
           FROM classrooms c
           INNER JOIN classroom_members m ON m.classroom_id = c.id AND m.user_id = ? AND m.role = 'student'
           WHERE c.name LIKE ? ESCAPE '\\' OR COALESCE(c.subject, '') LIKE ? ESCAPE '\\'
           LIMIT 8`,
        )
        .all(user.id, pat, pat) as Array<{ id: string; name: string; subject: string | null }>;
      for (const c of classes) {
        results.push({
          id: `cls:${c.id}`,
          category: 'classroom',
          title: c.name,
          subtitle: c.subject || 'Classroom',
          navTarget: { screen: 'community', section: 'classrooms', classroomId: c.id },
        });
      }

      // Assignments (NEVER selects correct_options_json, mark_scheme_text, or marking_criteria)
      const smAssigns = db
        .prepare(
          `SELECT a.id, a.classroom_id, a.title, a.assignment_type, c.name AS classroom_name
           FROM smartmark_assignments a
           INNER JOIN classroom_members m ON m.classroom_id = a.classroom_id AND m.user_id = ? AND m.role = 'student'
           INNER JOIN classrooms c ON c.id = a.classroom_id
           WHERE a.title LIKE ? ESCAPE '\\'
           LIMIT 8`,
        )
        .all(user.id, pat) as Array<{ id: string; classroom_id: string; title: string; assignment_type: string; classroom_name: string }>;
      for (const a of smAssigns) {
        results.push({
          id: `sm:${a.id}`,
          category: 'assignment',
          title: a.title,
          subtitle: `${a.classroom_name} · ${a.assignment_type.toUpperCase()}`,
          navTarget: {
            screen: 'community',
            section: 'classrooms',
            classroomId: a.classroom_id,
            subtab: a.assignment_type === 'file_assignment' ? 'homework' : 'exams',
            itemId: a.id,
          },
        });
      }

      const hwAssigns = db
        .prepare(
          `SELECT h.id, h.classroom_id, h.title, c.name AS classroom_name
           FROM homework_assignments h
           INNER JOIN classroom_members m ON m.classroom_id = h.classroom_id AND m.user_id = ? AND m.role = 'student'
           INNER JOIN classrooms c ON c.id = h.classroom_id
           WHERE h.title LIKE ? ESCAPE '\\'
           LIMIT 6`,
        )
        .all(user.id, pat) as Array<{ id: string; classroom_id: string; title: string; classroom_name: string }>;
      for (const h of hwAssigns) {
        results.push({
          id: `hw:${h.id}`,
          category: 'assignment',
          title: h.title,
          subtitle: `${h.classroom_name} · Homework`,
          navTarget: { screen: 'community', section: 'classrooms', classroomId: h.classroom_id, subtab: 'homework', itemId: h.id },
        });
      }

      const tasks = db
        .prepare(
          `SELECT id, title, task_date, category
           FROM planner_tasks
           WHERE user_id = ? AND (title LIKE ? ESCAPE '\\' OR COALESCE(notes, '') LIKE ? ESCAPE '\\')
           ORDER BY task_date DESC LIMIT 8`,
        )
        .all(user.id, pat, pat) as Array<{ id: string; title: string; task_date: string; category: string }>;
      for (const t of tasks) {
        results.push({
          id: `pt:${t.id}`,
          category: 'planner',
          title: t.title,
          subtitle: `${t.task_date} · ${t.category}`,
          navTarget: { screen: 'planner', itemId: t.id },
        });
      }

      const revTopics = db
        .prepare(
          `SELECT id, subject_name, topic_name, status
           FROM revision_recommendations
           WHERE student_id = ? AND (subject_name LIKE ? ESCAPE '\\' OR topic_name LIKE ? ESCAPE '\\')
           LIMIT 6`,
        )
        .all(user.id, pat, pat) as Array<{ id: string; subject_name: string; topic_name: string; status: string }>;
      for (const r of revTopics) {
        results.push({
          id: `rev:${r.id}`,
          category: 'revision',
          title: r.topic_name,
          subtitle: `${r.subject_name} · ${r.status}`,
          navTarget: { screen: 'insights', section: 'revision', itemId: r.id },
        });
      }
    } else if (user.user_type === 'teacher') {
      const classes = db
        .prepare(
          `SELECT DISTINCT c.id, c.name, c.subject
           FROM classrooms c
           LEFT JOIN classroom_members m ON m.classroom_id = c.id AND m.user_id = ? AND m.role = 'teacher'
           WHERE (c.created_by = ? OR m.user_id IS NOT NULL)
             AND (c.name LIKE ? ESCAPE '\\' OR COALESCE(c.subject, '') LIKE ? ESCAPE '\\')
           LIMIT 8`,
        )
        .all(user.id, user.id, pat, pat) as Array<{ id: string; name: string; subject: string | null }>;
      for (const c of classes) {
        results.push({
          id: `cls:${c.id}`,
          category: 'classroom',
          title: c.name,
          subtitle: c.subject || 'Classroom',
          navTarget: { screen: 'classes', classroomId: c.id },
        });
      }

      const students = db
        .prepare(
          `SELECT DISTINCT u.id, u.display_name, u.username, c.id AS classroom_id, c.name AS classroom_name
           FROM users u
           INNER JOIN classroom_members sm ON sm.user_id = u.id AND sm.role = 'student'
           INNER JOIN classrooms c ON c.id = sm.classroom_id
           LEFT JOIN classroom_members tm ON tm.classroom_id = c.id AND tm.user_id = ? AND tm.role = 'teacher'
           WHERE (c.created_by = ? OR tm.user_id IS NOT NULL)
             AND (COALESCE(u.display_name, '') LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\')
           LIMIT 8`,
        )
        .all(user.id, user.id, pat, pat) as Array<{
        id: string;
        display_name: string | null;
        username: string;
        classroom_id: string;
        classroom_name: string;
      }>;
      for (const s of students) {
        results.push({
          id: `stu:${s.id}:${s.classroom_id}`,
          category: 'student',
          title: s.display_name?.trim() || s.username,
          subtitle: `@${s.username} · ${s.classroom_name}`,
          navTarget: { screen: 'classes', classroomId: s.classroom_id, subtab: 'members' },
        });
      }

      const bankQs = db
        .prepare(
          `SELECT id, subject, topic, prompt
           FROM question_bank_items
           WHERE teacher_id = ? AND deleted_at IS NULL
             AND (prompt LIKE ? ESCAPE '\\' OR subject LIKE ? ESCAPE '\\' OR topic LIKE ? ESCAPE '\\')
           LIMIT 8`,
        )
        .all(user.id, pat, pat, pat) as Array<{ id: string; subject: string; topic: string; prompt: string }>;
      for (const bq of bankQs) {
        results.push({
          id: `qb:${bq.id}`,
          category: 'question_bank',
          title: bq.prompt.slice(0, 90),
          subtitle: `${bq.subject}${bq.topic ? ` · ${bq.topic}` : ''}`,
          navTarget: { screen: 'assignments', section: 'question_bank', itemId: bq.id },
        });
      }

      const smAssigns = db
        .prepare(
          `SELECT a.id, a.title, c.name AS classroom_name
           FROM smartmark_assignments a
           INNER JOIN classrooms c ON c.id = a.classroom_id
           WHERE a.created_by = ? AND a.title LIKE ? ESCAPE '\\'
           LIMIT 8`,
        )
        .all(user.id, pat) as Array<{ id: string; title: string; classroom_name: string }>;
      for (const a of smAssigns) {
        results.push({
          id: `sm:${a.id}`,
          category: 'assignment',
          title: a.title,
          subtitle: `${a.classroom_name} · SmartMark`,
          navTarget: { screen: 'assignments', itemId: a.id },
        });
      }
    } else if (user.user_type === 'parent') {
      const children = db
        .prepare(
          `SELECT u.id, u.display_name, u.username
           FROM parent_student_links l
           INNER JOIN users u ON u.id = l.student_id
           WHERE l.parent_id = ? AND l.status = 'approved'
             AND (COALESCE(u.display_name, '') LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\')
           LIMIT 8`,
        )
        .all(user.id, pat, pat) as Array<{ id: string; display_name: string | null; username: string }>;
      for (const ch of children) {
        results.push({
          id: `child:${ch.id}`,
          category: 'child',
          title: ch.display_name?.trim() || ch.username,
          subtitle: `@${ch.username}`,
          navTarget: { screen: 'children', section: ch.id },
        });
      }

      const visibleExams = db
        .prepare(
          `SELECT e.id, e.title, u.id AS student_id, COALESCE(u.display_name, u.username) AS student_name, c.name AS classroom_name
           FROM parent_student_links l
           INNER JOIN users u ON u.id = l.student_id
           INNER JOIN classroom_members m ON m.user_id = u.id AND m.role = 'student'
           INNER JOIN classrooms c ON c.id = m.classroom_id
           INNER JOIN exams e ON e.classroom_id = c.id
           WHERE l.parent_id = ? AND l.status = 'approved'
             AND e.results_released = 1
             AND e.title LIKE ? ESCAPE '\\'
           LIMIT 8`,
        )
        .all(user.id, pat) as Array<{ id: string; title: string; student_id: string; student_name: string; classroom_name: string }>;
      for (const ex of visibleExams) {
        results.push({
          id: `pex:${ex.id}:${ex.student_id}`,
          category: 'exam',
          title: ex.title,
          subtitle: `${ex.student_name} · ${ex.classroom_name}`,
          navTarget: { screen: 'children', section: ex.student_id, subtab: 'exams' },
        });
      }

      const notifs = db
        .prepare(
          `SELECT id, title, message
           FROM notifications
           WHERE user_id = ? AND (title LIKE ? ESCAPE '\\' OR message LIKE ? ESCAPE '\\')
           ORDER BY created_at DESC LIMIT 6`,
        )
        .all(user.id, pat, pat) as Array<{ id: string; title: string; message: string }>;
      for (const n of notifs) {
        results.push({
          id: `ntf:${n.id}`,
          category: 'notification',
          title: n.title,
          subtitle: n.message.slice(0, 90),
          navTarget: { screen: 'notifications', itemId: n.id },
        });
      }
    }

    res.json({
      query: q,
      role: user.user_type,
      suggestions: [],
      results: results.slice(0, 30),
    });
  });

  // ─── 10. DATA BACKUP & RECOVERY (Server-Side, Owner-Only, SHA-256) ────────
  app.get('/api/backups', (req, res) => {
    const user = deps.getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT id, role, sha256, size_bytes, item_counts_json, created_at, expires_at
         FROM data_backups
         WHERE user_id = ?
         ORDER BY created_at DESC`,
      )
      .all(user.id) as Array<{
      id: string;
      role: string;
      sha256: string;
      size_bytes: number;
      item_counts_json: string;
      created_at: string;
      expires_at: string;
    }>;

    res.json({
      backups: rows.map((r) => ({
        id: r.id,
        role: r.role,
        sha256Short: r.sha256.slice(0, 16),
        sizeBytes: r.size_bytes,
        counts: JSON.parse(r.item_counts_json),
        createdAt: r.created_at,
        expiresAt: r.expires_at,
      })),
    });
  });

  app.post('/api/backups', (req, res) => {
    const user = deps.getAuthenticatedUser(req);
    if (!user || !user.user_type) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    ensureBackupsDir();
    const payload = buildUserBackupPayload(user);
    const serialized = JSON.stringify(payload);
    const checksum = sha256Hex(serialized);
    const id = crypto.randomUUID();
    const fileName = `${id}.json`;
    const filePath = resolveBackupFilePath(fileName);
    if (!filePath) {
      res.status(500).json({ error: 'Could not allocate secure backup path.' });
      return;
    }

    fs.writeFileSync(filePath, serialized, { encoding: 'utf8', mode: 0o600 });
    const sizeBytes = Buffer.byteLength(serialized, 'utf8');
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + BACKUP_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();

    db.prepare(
      `INSERT INTO data_backups (id, user_id, role, file_name, sha256, size_bytes, item_counts_json, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, user.id, user.user_type, fileName, checksum, sizeBytes, JSON.stringify(payload.counts), nowIso, expiresAt);

    pruneExcessBackups(user.id);

    res.status(201).json({
      backup: {
        id,
        role: user.user_type,
        sha256Short: checksum.slice(0, 16),
        sizeBytes,
        counts: payload.counts,
        createdAt: nowIso,
        expiresAt,
      },
    });
  });

  app.get('/api/backups/:id/verify', (req, res) => {
    const user = deps.getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const row = db
      .prepare('SELECT id, file_name, sha256, size_bytes FROM data_backups WHERE id = ? AND user_id = ?')
      .get(req.params.id, user.id) as { id: string; file_name: string; sha256: string; size_bytes: number } | undefined;
    if (!row) {
      res.status(404).json({ error: 'Backup not found.' });
      return;
    }

    const fp = resolveBackupFilePath(row.file_name);
    if (!fp || !fs.existsSync(fp)) {
      res.json({ id: row.id, verified: false, reason: 'Backup file missing from server storage.' });
      return;
    }

    const content = fs.readFileSync(fp, 'utf8');
    const actualHash = sha256Hex(content);
    const expectedBuf = Buffer.from(row.sha256, 'hex');
    const actualBuf = Buffer.from(actualHash, 'hex');
    const matches = expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);

    res.json({
      id: row.id,
      verified: matches,
      sha256Short: actualHash.slice(0, 16),
      sizeBytes: Buffer.byteLength(content, 'utf8'),
    });
  });

  app.post('/api/backups/:id/restore', (req, res) => {
    const user = deps.getAuthenticatedUser(req);
    if (!user) {
      res.status(401).json({ error: 'Please sign in.' });
      return;
    }

    const row = db
      .prepare('SELECT id, user_id, role, file_name, sha256 FROM data_backups WHERE id = ? AND user_id = ?')
      .get(req.params.id, user.id) as { id: string; user_id: string; role: string; file_name: string; sha256: string } | undefined;
    if (!row) {
      res.status(404).json({ error: 'Backup not found or unauthorized.' });
      return;
    }

    const fp = resolveBackupFilePath(row.file_name);
    if (!fp || !fs.existsSync(fp)) {
      res.status(404).json({ error: 'Backup file missing from server storage.' });
      return;
    }

    const content = fs.readFileSync(fp, 'utf8');
    const actualHash = sha256Hex(content);
    const expectedBuf = Buffer.from(row.sha256, 'hex');
    const actualBuf = Buffer.from(actualHash, 'hex');
    if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
      res.status(409).json({ error: 'Backup integrity check failed. Restore cancelled.' });
      return;
    }

    const parsed = JSON.parse(content) as {
      userId: string;
      role: string;
      data: Record<string, unknown>;
    };

    if (parsed.userId !== user.id || parsed.role !== user.user_type) {
      res.status(403).json({ error: 'Backup ownership mismatch. Restore denied.' });
      return;
    }

    let restoredCount = 0;
    db.exec('BEGIN');
    try {
      if (user.user_type === 'student') {
        const tasks = Array.isArray(parsed.data.plannerTasks) ? (parsed.data.plannerTasks as Array<Record<string, unknown>>) : [];
        const insertTask = db.prepare(
          `INSERT OR IGNORE INTO planner_tasks (
             id, user_id, task_date, title, notes, category, start_time,
             duration_minutes, is_required, is_completed, completed_at, source_type,
             sort_order, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const t of tasks) {
          if (String(t.user_id) !== user.id) continue;
          const r = insertTask.run(
            String(t.id),
            user.id,
            String(t.task_date),
            String(t.title),
            t.notes ? String(t.notes) : null,
            String(t.category),
            t.start_time ? String(t.start_time) : null,
            t.duration_minutes ? Number(t.duration_minutes) : null,
            Number(t.is_required ?? 1),
            Number(t.is_completed ?? 0),
            t.completed_at ? String(t.completed_at) : null,
            String(t.source_type ?? 'personal'),
            Number(t.sort_order ?? 0),
            String(t.created_at),
            String(t.updated_at),
          );
          restoredCount += Number(r.changes ?? 0);
        }

        const revisions = Array.isArray(parsed.data.revisionItems)
          ? (parsed.data.revisionItems as Array<Record<string, unknown>>)
          : [];
        const insertRev = db.prepare(
          `INSERT OR IGNORE INTO revision_recommendations (
             id, student_id, source_kind, source_id, subject_name, topic_name, reason,
             suggested_minutes, priority, status, due_date, student_notes, is_goal, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const rv of revisions) {
          if (String(rv.student_id) !== user.id) continue;
          const r = insertRev.run(
            String(rv.id),
            user.id,
            String(rv.source_kind),
            rv.source_id ? String(rv.source_id) : null,
            String(rv.subject_name),
            String(rv.topic_name),
            String(rv.reason),
            Number(rv.suggested_minutes ?? 40),
            String(rv.priority ?? 'normal'),
            String(rv.status ?? 'recommended'),
            rv.due_date ? String(rv.due_date) : null,
            rv.student_notes ? String(rv.student_notes) : null,
            Number(rv.is_goal ?? 0),
            String(rv.created_at),
            String(rv.updated_at),
          );
          restoredCount += Number(r.changes ?? 0);
        }
      } else if (user.user_type === 'teacher') {
        const questions = Array.isArray(parsed.data.questionBank)
          ? (parsed.data.questionBank as Array<Record<string, unknown>>)
          : [];
        const restoreStmt = db.prepare(
          'UPDATE question_bank_items SET deleted_at = NULL, updated_at = ? WHERE id = ? AND teacher_id = ? AND deleted_at IS NOT NULL',
        );
        const insertQ = db.prepare(
          `INSERT OR IGNORE INTO question_bank_items (
             id, teacher_id, subject, topic, difficulty, question_type, prompt,
             options_json, correct_options_json, allow_multiple, marks, marking_criteria,
             explanation, attachment_name, attachment_mime, attachment_data_url,
             content_hash, deleted_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
        );
        const nowIso = new Date().toISOString();
        for (const q of questions) {
          if (String(q.teacher_id) !== user.id) continue;
          const uRes = restoreStmt.run(nowIso, String(q.id), user.id);
          if (Number(uRes.changes ?? 0) > 0) {
            restoredCount += 1;
          } else {
            const iRes = insertQ.run(
              String(q.id),
              user.id,
              String(q.subject),
              String(q.topic ?? ''),
              String(q.difficulty ?? 'medium'),
              String(q.question_type ?? 'mcq'),
              String(q.prompt),
              q.options_json ? String(q.options_json) : null,
              q.correct_options_json ? String(q.correct_options_json) : null,
              Number(q.allow_multiple ?? 0),
              Number(q.marks ?? 1),
              q.marking_criteria ? String(q.marking_criteria) : null,
              q.explanation ? String(q.explanation) : null,
              q.attachment_name ? String(q.attachment_name) : null,
              q.attachment_mime ? String(q.attachment_mime) : null,
              q.attachment_data_url ? String(q.attachment_data_url) : null,
              String(q.content_hash),
              String(q.created_at),
              nowIso,
            );
            restoredCount += Number(iRes.changes ?? 0);
          }
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({ error: err instanceof Error ? err.message : 'Restore failed.' });
      return;
    }

    res.json({ restored: true, restoredCount, verifiedSha256: actualHash.slice(0, 16) });
  });
}
