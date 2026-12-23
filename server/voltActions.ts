import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db } from './db.ts';
import type { UserRecord, UserType } from './db.ts';
import { createNotification, getClassroomStudentIds } from './notifications.ts';
import { getUserSettings, saveUserSettings } from './settingsRoutes.ts';
import type { AppLanguage } from './settingsRoutes.ts';
import {
  SMARTMARK_MAX_FILE_BYTES,
  sanitizeFilename,
  saveSmartMarkBuffer,
} from './smartmarkStorage.ts';
import { localizedVoltText } from './voltProvider.ts';
import { validateVoltFileMagic } from './voltAttachments.ts';
import {
  DEFAULT_STUDY_SUBJECTS,
  addDays,
  buildRuleBasedSchedule,
  buildStudyPlanQueue,
  diffDays,
  findScheduleConflicts,
  getAvailableDatesInRange,
  getWeekdayKey,
  isValidDateKey as isValidCalendarDateKey,
  isValidTimeHHMM,
  loadExistingBusyByDate,
  normalizeWeekdayKey,
  parseBlockedTimesFromCommitments,
  timeToMinutes,
} from './studyPlanRoutes.ts';
import type { BlockedTimeSpec, DraftScheduleItem, WeekdayKey } from './studyPlanRoutes.ts';

export const VOLT_ACTION_DAILY_LIMIT = 10;
const PENDING_TTL_MS = 30 * 60 * 1000; // 30 minutes
const TZ_LOCK_WINDOW_MS = 18 * 60 * 60 * 1000;
const VOLT_UPLOAD_DIR = path.resolve(process.cwd(), '.data', 'volt_uploads');

const ALLOWED_VOLT_UPLOAD_MIMES = new Map<string, string>([
  ['application/pdf', '.pdf'],
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/webp', '.webp'],
  ['text/plain', '.txt'],
  ['application/msword', '.doc'],
  [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.docx',
  ],
]);

const EXT_TO_UPLOAD_MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.txt': 'text/plain',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

export const CLASSROOM_STORAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
  'text/plain',
]);

export const SMARTMARK_UPLOAD_MIMES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

export type VoltActionStatus = 'pending' | 'executed' | 'cancelled' | 'failed' | 'expired';

export type VoltActionType =
  | 'create_planner_task'
  | 'update_planner_task'
  | 'delete_planner_task'
  | 'create_study_plan'
  | 'modify_study_plan'
  | 'update_settings'
  | 'update_notification_preferences'
  | 'mark_notifications_read'
  | 'upload_classroom_file'
  | 'create_classroom_announcement'
  | 'create_homework_assignment'
  | 'update_classroom_info'
  | 'upload_smartmark_file';

export interface VoltActionQuotaSnapshot {
  limit: number;
  used: number;
  remaining: number;
  limitReached: boolean;
  localDateKey: string;
  timezone: string;
  resetAt: string;
}

export interface VoltActionDetailItem {
  label: string;
  value: string;
}

export interface VoltTimetablePreviewItem {
  taskDate: string;
  startTime: string;
  durationMinutes: number;
  breakMinutes: number;
  subjectName: string;
  topicName: string | null;
  title: string;
  sourceKind: DraftScheduleItem['sourceKind'];
}

export interface VoltActionRecord {
  id: string;
  actionType: VoltActionType;
  title: string;
  summary: string;
  details: VoltActionDetailItem[];
  timetablePreview?: VoltTimetablePreviewItem[];
  requiresConfirmation: boolean;
  status: VoltActionStatus;
  resultMessage: string | null;
  attachmentName: string | null;
  attachmentMime: string | null;
  attachmentSize: number | null;
  refreshScopes: string[];
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface StagedVoltAttachment {
  storageKey: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
}

export interface EffectiveTimezone {
  tzName: string | null;
  tzOffsetMinutes: number;
  label: string;
}

export function getAvailableActionsForRole(role: UserType): VoltActionType[] {
  if (role === 'student') {
    return [
      'create_planner_task',
      'update_planner_task',
      'delete_planner_task',
      'create_study_plan',
      'modify_study_plan',
      'update_settings',
      'update_notification_preferences',
      'mark_notifications_read',
      'upload_classroom_file',
    ];
  }
  if (role === 'teacher') {
    return [
      'upload_classroom_file',
      'upload_smartmark_file',
      'create_classroom_announcement',
      'create_homework_assignment',
      'update_classroom_info',
      'update_settings',
      'update_notification_preferences',
      'mark_notifications_read',
    ];
  }
  return ['update_settings', 'update_notification_preferences', 'mark_notifications_read'];
}

export function validateIanaTimezone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return trimmed;
  } catch {
    return null;
  }
}

export function clampTzOffset(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  const rounded = Math.round(raw);
  if (rounded < -840 || rounded > 840) return null;
  return rounded;
}

export function getLocalDateKeyForTimezone(
  nowMs: number,
  tz: { tzName: string | null; tzOffsetMinutes: number },
): string {
  if (tz.tzName) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz.tzName,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(new Date(nowMs));
      const y = parts.find((p) => p.type === 'year')?.value;
      const m = parts.find((p) => p.type === 'month')?.value;
      const d = parts.find((p) => p.type === 'day')?.value;
      if (y && m && d) return `${y}-${m}-${d}`;
    } catch {
      // fall through to numeric offset
    }
  }
  const shifted = new Date(nowMs - tz.tzOffsetMinutes * 60_000);
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(
    2,
    '0',
  )}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
}

export function computeNextLocalMidnightIso(
  nowMs: number,
  tz: { tzName: string | null; tzOffsetMinutes: number },
): string {
  const todayKey = getLocalDateKeyForTimezone(nowMs, tz);
  let low = nowMs;
  let high = nowMs + 26 * 60 * 60 * 1000;
  // Advance high until date key definitely differs
  if (getLocalDateKeyForTimezone(high, tz) === todayKey) {
    high += 12 * 60 * 60 * 1000;
  }
  for (let i = 0; i < 24; i += 1) {
    const mid = Math.floor((low + high) / 2);
    if (getLocalDateKeyForTimezone(mid, tz) === todayKey) {
      low = mid;
    } else {
      high = mid;
    }
  }
  // Round up cleanly to nearest second
  const exact = Math.ceil(high / 1000) * 1000;
  return new Date(exact).toISOString();
}

export function resolveAndLockUserTimezone(
  userId: string,
  incomingTzName?: unknown,
  incomingTzOffset?: unknown,
  nowMs = Date.now(),
): EffectiveTimezone {
  const row = db
    .prepare(
      'SELECT volt_timezone, volt_tz_offset, volt_tz_updated_at FROM users WHERE id = ?',
    )
    .get(userId) as
    | {
        volt_timezone: string | null;
        volt_tz_offset: number | null;
        volt_tz_updated_at: string | null;
      }
    | undefined;

  const storedName = validateIanaTimezone(row?.volt_timezone);
  const storedOffset =
    typeof row?.volt_tz_offset === 'number' && Number.isFinite(row.volt_tz_offset)
      ? Math.max(-840, Math.min(840, Math.round(row.volt_tz_offset)))
      : 0;

  const validIncomingName = validateIanaTimezone(incomingTzName);
  const validIncomingOffset = clampTzOffset(incomingTzOffset);

  const recentAction = db
    .prepare(
      'SELECT MAX(created_at_ms) AS latest_ms FROM volt_action_usage WHERE user_id = ?',
    )
    .get(userId) as { latest_ms: number | null } | undefined;

  const hasRecentUsage =
    typeof recentAction?.latest_ms === 'number' &&
    nowMs - recentAction.latest_ms < TZ_LOCK_WINDOW_MS;

  const hasStoredTz = Boolean(storedName || typeof row?.volt_tz_offset === 'number');

  // If the user has recent action usage and already has a locked timezone, prevent timezone-flip resets
  if (hasStoredTz && hasRecentUsage) {
    return {
      tzName: storedName,
      tzOffsetMinutes: storedOffset,
      label: storedName || formatOffsetLabel(storedOffset),
    };
  }

  // Otherwise accept valid incoming timezone and persist it on the user record
  if (validIncomingName || validIncomingOffset !== null) {
    const nextName = validIncomingName ?? null;
    const nextOffset = validIncomingOffset ?? storedOffset;
    if (
      nextName !== storedName ||
      nextOffset !== row?.volt_tz_offset ||
      !row?.volt_tz_updated_at
    ) {
      db.prepare(
        `UPDATE users
         SET volt_timezone = ?, volt_tz_offset = ?, volt_tz_updated_at = ?
         WHERE id = ?`,
      ).run(nextName, nextOffset, new Date(nowMs).toISOString(), userId);
    }
    return {
      tzName: nextName,
      tzOffsetMinutes: nextOffset,
      label: nextName || formatOffsetLabel(nextOffset),
    };
  }

  return {
    tzName: storedName,
    tzOffsetMinutes: storedOffset,
    label: storedName || formatOffsetLabel(storedOffset),
  };
}

function formatOffsetLabel(offsetMinutes: number): string {
  const sign = offsetMinutes <= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  const h = String(Math.floor(abs / 60)).padStart(2, '0');
  const m = String(abs % 60).padStart(2, '0');
  return `UTC${sign}${h}:${m}`;
}

export function getVoltActionQuota(
  userId: string,
  tz: EffectiveTimezone,
  nowMs = Date.now(),
): VoltActionQuotaSnapshot {
  const localDateKey = getLocalDateKeyForTimezone(nowMs, tz);
  const countRow = db
    .prepare(
      `SELECT COUNT(*) AS c FROM volt_action_usage
       WHERE user_id = ? AND local_date_key = ?`,
    )
    .get(userId, localDateKey) as { c: number } | undefined;

  const used = Number(countRow?.c ?? 0);
  const remaining = Math.max(0, VOLT_ACTION_DAILY_LIMIT - used);

  return {
    limit: VOLT_ACTION_DAILY_LIMIT,
    used,
    remaining,
    limitReached: used >= VOLT_ACTION_DAILY_LIMIT,
    localDateKey,
    timezone: tz.label,
    resetAt: computeNextLocalMidnightIso(nowMs, tz),
  };
}

// ---------- Confined staged file upload helpers ----------

function ensureVoltUploadDir(): void {
  if (!fs.existsSync(VOLT_UPLOAD_DIR)) {
    fs.mkdirSync(VOLT_UPLOAD_DIR, { recursive: true });
  }
}

function resolveVoltUploadPath(storageKey: string): string | null {
  const safeKey = path.basename(storageKey || '');
  if (!safeKey || safeKey === '.' || safeKey === '..') return null;
  const resolved = path.resolve(VOLT_UPLOAD_DIR, safeKey);
  if (!resolved.startsWith(VOLT_UPLOAD_DIR + path.sep)) return null;
  return resolved;
}

export function stageVoltAttachment(
  raw: unknown,
  lang: AppLanguage,
): { ok: true; value: StagedVoltAttachment; buffer: Buffer } | { ok: false; status: number; error: string } {
  if (!raw || typeof raw !== 'object') {
    return {
      ok: false,
      status: 400,
      error: localizedVoltText(
        lang,
        'Invalid attachment payload.',
        'بيانات المرفق غير صالحة.',
        'Pièce jointe invalide.',
      ),
    };
  }
  const obj = raw as Record<string, unknown>;
  const filename = sanitizeFilename(
    typeof obj.filename === 'string' ? obj.filename : 'document',
  );
  const rawMime =
    typeof obj.mimeType === 'string' ? obj.mimeType.trim().toLowerCase() : '';
  const dataUrl = typeof obj.dataUrl === 'string' ? obj.dataUrl.trim() : '';

  const ext = path.extname(filename).toLowerCase();
  const extMime = ext ? (EXT_TO_UPLOAD_MIME[ext] ?? '') : '';
  const normalizedRawMime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  const hasExplicitRawMime =
    Boolean(normalizedRawMime) && normalizedRawMime !== 'application/octet-stream';

  let mimeType = '';
  if (hasExplicitRawMime) {
    if (!ALLOWED_VOLT_UPLOAD_MIMES.has(normalizedRawMime)) {
      return {
        ok: false,
        status: 400,
        error: localizedVoltText(
          lang,
          'Unsupported file type. Allowed: PDF, PNG, JPG, WEBP, DOC, DOCX, and TXT.',
          'نوع الملف غير مدعوم. الأنواع المسموحة: PDF, PNG, JPG, WEBP, DOC, DOCX, TXT.',
          'Type de fichier non pris en charge. Autorisés : PDF, PNG, JPG, WEBP, DOC, DOCX et TXT.',
        ),
      };
    }
    if (ext && extMime !== normalizedRawMime) {
      return {
        ok: false,
        status: 400,
        error: localizedVoltText(
          lang,
          'Filename extension does not match the declared file type.',
          'امتداد اسم الملف لا يطابق نوع الملف المعلن.',
          'L’extension du nom de fichier ne correspond pas au type déclaré.',
        ),
      };
    }
    mimeType = normalizedRawMime;
  } else {
    mimeType = extMime;
  }

  if (!mimeType || !ALLOWED_VOLT_UPLOAD_MIMES.has(mimeType)) {
    return {
      ok: false,
      status: 400,
      error: localizedVoltText(
        lang,
        'Unsupported file type. Allowed: PDF, PNG, JPG, WEBP, DOC, DOCX, and TXT.',
        'نوع الملف غير مدعوم. الأنواع المسموحة: PDF, PNG, JPG, WEBP, DOC, DOCX, TXT.',
        'Type de fichier non pris en charge. Autorisés : PDF, PNG, JPG, WEBP, DOC, DOCX et TXT.',
      ),
    };
  }

  const base64Match = /^data:([^;,]+)(?:;[^,]*)?;base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
  if (!base64Match?.[1] || !base64Match?.[2]) {
    return {
      ok: false,
      status: 400,
      error: localizedVoltText(
        lang,
        'Invalid file encoding.',
        'ترميز الملف غير صالح.',
        'Encodage du fichier invalide.',
      ),
    };
  }

  const rawDataUrlMime = base64Match[1].trim().toLowerCase();
  const dataUrlMime = rawDataUrlMime === 'image/jpg' ? 'image/jpeg' : rawDataUrlMime;
  if (dataUrlMime !== 'application/octet-stream' && dataUrlMime !== mimeType) {
    return {
      ok: false,
      status: 400,
      error: localizedVoltText(
        lang,
        'File data MIME type does not match the declared file type.',
        'نوع بيانات الملف لا يطابق نوع الملف المعلن.',
        'Le type MIME des données ne correspond pas au type de fichier déclaré.',
      ),
    };
  }

  const buffer = Buffer.from(base64Match[2].replace(/\s+/g, ''), 'base64');
  if (buffer.length === 0) {
    return {
      ok: false,
      status: 400,
      error: localizedVoltText(
        lang,
        'The uploaded file is empty.',
        'الملف المرفوع فارغ.',
        'Le fichier importé est vide.',
      ),
    };
  }
  if (buffer.length > SMARTMARK_MAX_FILE_BYTES) {
    return {
      ok: false,
      status: 413,
      error: localizedVoltText(
        lang,
        'File is too large. Maximum size is 10 MB.',
        'حجم الملف كبير جدًا. الحد الأقصى هو 10 ميجابايت.',
        'Fichier trop volumineux. La taille maximale est de 10 Mo.',
      ),
    };
  }
  if (!validateVoltFileMagic(buffer, mimeType)) {
    return {
      ok: false,
      status: 400,
      error: localizedVoltText(
        lang,
        'File contents do not match the declared file type or the file is corrupted.',
        'محتوى الملف لا يطابق نوعه المعلن أو أن الملف تالف.',
        'Le contenu du fichier ne correspond pas à son type déclaré ou le fichier est corrompu.',
      ),
    };
  }

  ensureVoltUploadDir();
  const safeExt = ALLOWED_VOLT_UPLOAD_MIMES.get(mimeType) || '.bin';
  const storageKey = `${crypto.randomUUID()}${safeExt}`;
  const fullPath = resolveVoltUploadPath(storageKey);
  if (!fullPath) {
    return { ok: false, status: 500, error: 'Invalid upload destination.' };
  }
  fs.writeFileSync(fullPath, buffer);

  return {
    ok: true,
    value: {
      storageKey,
      filename,
      mimeType,
      sizeBytes: buffer.length,
    },
    buffer,
  };
}

export function deleteStagedVoltAttachment(storageKey: string | null | undefined): void {
  if (!storageKey) return;
  const fullPath = resolveVoltUploadPath(storageKey);
  if (!fullPath) return;
  try {
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  } catch {
    // ignore cleanup error
  }
}

export function readStagedVoltAttachment(storageKey: string | null | undefined): Buffer | null {
  if (!storageKey) return null;
  const fullPath = resolveVoltUploadPath(storageKey);
  if (!fullPath || !fs.existsSync(fullPath)) return null;
  return fs.readFileSync(fullPath);
}

const ORPHAN_UPLOAD_GRACE_MS = Math.max(PENDING_TTL_MS * 2, 60 * 60 * 1000);
const STAGED_UPLOAD_FILENAME_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:pdf|png|jpg|webp|txt|doc|docx)$/i;

/**
 * Safely expires abandoned pending upload actions and deletes staged files
 * that are expired or unreferenced past the grace window. Never deletes active
 * pending uploads or unrelated files in the upload directory.
 */
export function cleanupExpiredVoltUploads(options?: {
  nowMs?: number;
  orphanGraceMs?: number;
}): { expiredActionsCleaned: number; orphanedFilesDeleted: number } {
  const nowMs = options?.nowMs ?? Date.now();
  const orphanGraceMs = Math.max(0, options?.orphanGraceMs ?? ORPHAN_UPLOAD_GRACE_MS);
  const nowIso = new Date(nowMs).toISOString();
  let expiredActionsCleaned = 0;
  let orphanedFilesDeleted = 0;

  const rows = db
    .prepare(
      `SELECT id, status, expires_at, attachment_storage_key
       FROM volt_pending_actions
       WHERE attachment_storage_key IS NOT NULL`,
    )
    .all() as Array<{
    id: string;
    status: VoltActionStatus;
    expires_at: string;
    attachment_storage_key: string;
  }>;

  const activeKeys = new Set<string>();
  const expirePendingStmt = db.prepare(
    `UPDATE volt_pending_actions
     SET status = 'expired',
         result_message = COALESCE(result_message, 'Action expired before confirmation.'),
         attachment_storage_key = NULL,
         updated_at = ?
     WHERE id = ? AND status = 'pending' AND attachment_storage_key = ?`,
  );
  const clearNonPendingStmt = db.prepare(
    `UPDATE volt_pending_actions
     SET attachment_storage_key = NULL,
         updated_at = ?
     WHERE id = ? AND status != 'pending' AND attachment_storage_key = ?`,
  );

  for (const row of rows) {
    const storageKey = row.attachment_storage_key;
    const safeKey = path.basename(storageKey || '');
    const expiresMs = Date.parse(row.expires_at);
    const isExpiredPending =
      row.status === 'pending' && Number.isFinite(expiresMs) && expiresMs < nowMs;

    if (row.status === 'pending' && !isExpiredPending) {
      if (safeKey) activeKeys.add(safeKey);
      continue;
    }

    const res = isExpiredPending
      ? expirePendingStmt.run(nowIso, row.id, storageKey)
      : clearNonPendingStmt.run(nowIso, row.id, storageKey);

    if (Number(res.changes ?? 0) === 1) {
      deleteStagedVoltAttachment(storageKey);
      expiredActionsCleaned += 1;
    } else if (safeKey && row.status === 'pending') {
      activeKeys.add(safeKey);
    }
  }

  if (fs.existsSync(VOLT_UPLOAD_DIR)) {
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(VOLT_UPLOAD_DIR);
    } catch {
      entries = [];
    }

    for (const entry of entries) {
      if (!STAGED_UPLOAD_FILENAME_RE.test(entry)) continue;
      if (activeKeys.has(entry)) continue;
      const fullPath = resolveVoltUploadPath(entry);
      if (!fullPath) continue;
      try {
        const stat = fs.lstatSync(fullPath);
        if (!stat.isFile()) continue;
        if (nowMs - stat.mtimeMs < orphanGraceMs) continue;
        fs.unlinkSync(fullPath);
        orphanedFilesDeleted += 1;
      } catch {
        // Ignore concurrent delete or transient filesystem errors
      }
    }
  }

  return { expiredActionsCleaned, orphanedFilesDeleted };
}

// ---------- Planner charge helper matching plannerRoutes.ts ----------

function recomputePlannerDailyHistory(userId: string, taskDate: string): void {
  const rows = db
    .prepare(
      'SELECT is_required, is_completed FROM planner_tasks WHERE user_id = ? AND task_date = ?',
    )
    .all(userId, taskDate) as Array<{ is_required: number; is_completed: number }>;

  let requiredTotal = 0;
  let requiredCompleted = 0;
  let optionalTotal = 0;
  let optionalCompleted = 0;
  for (const row of rows) {
    if (row.is_required === 1) {
      requiredTotal += 1;
      if (row.is_completed === 1) requiredCompleted += 1;
    } else {
      optionalTotal += 1;
      if (row.is_completed === 1) optionalCompleted += 1;
    }
  }

  let percent = 0;
  if (requiredTotal > 0) {
    percent =
      requiredCompleted === requiredTotal
        ? 100
        : Math.min(99, Math.round((requiredCompleted / requiredTotal) * 100));
  }

  db.prepare(
    `INSERT INTO planner_daily_history (
       user_id, task_date, required_total, required_completed,
       optional_total, optional_completed, charge_percent, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, task_date) DO UPDATE SET
       required_total = excluded.required_total,
       required_completed = excluded.required_completed,
       optional_total = excluded.optional_total,
       optional_completed = excluded.optional_completed,
       charge_percent = excluded.charge_percent,
       updated_at = excluded.updated_at`,
  ).run(
    userId,
    taskDate,
    requiredTotal,
    requiredCompleted,
    optionalTotal,
    optionalCompleted,
    percent,
    new Date().toISOString(),
  );
}

function isValidDateKey(val: unknown): val is string {
  return typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val.trim());
}

function isValidTimeKey(val: unknown): val is string {
  return typeof val === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(val.trim());
}

function safeStr(val: unknown, max = 200): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function findAuthorizedClassroom(
  userId: string,
  ref: { classroomId?: unknown; classroomName?: unknown },
  requireTeacher: boolean,
):
  | {
      id: string;
      name: string;
      subject: string | null;
      member_role: 'teacher' | 'student';
      allow_student_attachments: number;
    }
  | null {
  const rows = db
    .prepare(
      `SELECT c.id, c.name, c.subject, cm.role AS member_role, c.allow_student_attachments
       FROM classroom_members cm
       JOIN classrooms c ON c.id = cm.classroom_id
       WHERE cm.user_id = ? ${requireTeacher ? "AND cm.role = 'teacher'" : ''}`,
    )
    .all(userId) as Array<{
    id: string;
    name: string;
    subject: string | null;
    member_role: 'teacher' | 'student';
    allow_student_attachments: number;
  }>;

  if (typeof ref.classroomId === 'string' && ref.classroomId.trim()) {
    const targetId = ref.classroomId.trim();
    const exact = rows.find((r) => r.id === targetId);
    if (exact) return exact;
  }

  if (typeof ref.classroomName === 'string' && ref.classroomName.trim()) {
    const needle = ref.classroomName.trim().toLowerCase();
    const exactName = rows.find((r) => r.name.toLowerCase() === needle);
    if (exactName) return exactName;
    const partial = rows.filter(
      (r) =>
        r.name.toLowerCase().includes(needle) ||
        (r.subject && r.subject.toLowerCase().includes(needle)),
    );
    if (partial.length === 1) return partial[0];
  }

  return null;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ---------- Build & validate pending action ----------

interface PendingActionDraft {
  actionType: VoltActionType;
  title: string;
  summary: string;
  details: VoltActionDetailItem[];
  timetablePreview?: VoltTimetablePreviewItem[];
  payload: Record<string, unknown>;
}

interface NormalizedSubjectInput {
  subjectName: string;
  isCustom: boolean;
  topics: string[];
}

interface ScheduledStudyPlanItemPayload extends DraftScheduleItem {
  subjectIndex: number | null;
  topicIndex: number | null;
}

const DEFAULT_SUBJECT_SET = new Set(DEFAULT_STUDY_SUBJECTS.map((s) => s.toLowerCase()));

function getDefaultRevisionTopics(lang: AppLanguage, count: number): string[] {
  const pool = [
    localizedVoltText(lang, 'Core Concepts', 'المفاهيم الأساسية', 'Concepts essentiels'),
    localizedVoltText(lang, 'Practice Problems', 'تمارين وتطبيقات', 'Exercices pratiques'),
    localizedVoltText(lang, 'Active Recall & Summary', 'مراجعة نشطة وملخص', 'Rappel actif et synthèse'),
    localizedVoltText(lang, 'Past Paper Review', 'حل أسئلة امتحانات سابقة', 'Annales et révision'),
  ];
  return pool.slice(0, Math.max(1, Math.min(pool.length, count)));
}

function normalizeStudyPlanSubjectsInput(
  rawParams: Record<string, unknown>,
): NormalizedSubjectInput[] {
  const merged = new Map<string, NormalizedSubjectInput>();

  const upsert = (nameRaw: unknown, topicsRaw?: unknown, explicitCustom?: boolean) => {
    const subjectName = safeStr(nameRaw, 60);
    if (!subjectName) return;
    const key = subjectName.toLowerCase();
    const existing = merged.get(key) ?? {
      subjectName,
      isCustom: explicitCustom ?? !DEFAULT_SUBJECT_SET.has(key),
      topics: [],
    };
    if (Array.isArray(topicsRaw)) {
      const seenTopics = new Set(existing.topics.map((t) => t.toLowerCase()));
      for (const rawTopic of topicsRaw) {
        const topic = safeStr(rawTopic, 100);
        if (!topic) continue;
        const tKey = topic.toLowerCase();
        if (seenTopics.has(tKey) || existing.topics.length >= 25) continue;
        seenTopics.add(tKey);
        existing.topics.push(topic);
      }
    }
    if (!merged.has(key) && merged.size >= 10) return;
    merged.set(key, existing);
  };

  if (Array.isArray(rawParams.subjectTopics)) {
    for (const entry of rawParams.subjectTopics) {
      if (typeof entry === 'string') {
        upsert(entry);
      } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const rec = entry as Record<string, unknown>;
        upsert(rec.subjectName ?? rec.name, rec.topics, typeof rec.isCustom === 'boolean' ? rec.isCustom : undefined);
      }
    }
  }

  if (Array.isArray(rawParams.subjects)) {
    for (const entry of rawParams.subjects) {
      if (typeof entry === 'string') {
        upsert(entry);
      } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const rec = entry as Record<string, unknown>;
        upsert(rec.subjectName ?? rec.name, rec.topics, typeof rec.isCustom === 'boolean' ? rec.isCustom : undefined);
      }
    }
  }

  if (rawParams.topicsBySubject && typeof rawParams.topicsBySubject === 'object' && !Array.isArray(rawParams.topicsBySubject)) {
    for (const [subj, topicsVal] of Object.entries(rawParams.topicsBySubject as Record<string, unknown>)) {
      upsert(subj, Array.isArray(topicsVal) ? topicsVal : []);
    }
  }

  return Array.from(merged.values());
}

function normalizeAvailableDays(raw: unknown): WeekdayKey[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const days: WeekdayKey[] = [];
  for (const item of raw) {
    const key = normalizeWeekdayKey(item);
    if (key && !days.includes(key)) days.push(key);
  }
  return days.length > 0 ? days : null;
}

function normalizeBlockedTimes(raw: unknown): BlockedTimeSpec[] {
  if (!Array.isArray(raw)) return [];
  const results: BlockedTimeSpec[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    if (!isValidTimeHHMM(rec.startTime) || !isValidTimeHHMM(rec.endTime)) continue;
    if (timeToMinutes(rec.endTime) <= timeToMinutes(rec.startTime)) continue;
    const block: BlockedTimeSpec = {
      startTime: rec.startTime,
      endTime: rec.endTime,
    };
    if (isValidCalendarDateKey(rec.date)) block.date = rec.date;
    const dow = normalizeWeekdayKey(rec.dayOfWeek ?? rec.day);
    if (dow) block.dayOfWeek = dow;
    results.push(block);
    if (results.length >= 24) break;
  }
  return results;
}

function formatWeekdayLabel(lang: AppLanguage, day: WeekdayKey): string {
  const map: Record<WeekdayKey, [string, string, string]> = {
    sun: ['Sun', 'الأحد', 'Dim'],
    mon: ['Mon', 'الإثنين', 'Lun'],
    tue: ['Tue', 'الثلاثاء', 'Mar'],
    wed: ['Wed', 'الأربعاء', 'Mer'],
    thu: ['Thu', 'الخميس', 'Jeu'],
    fri: ['Fri', 'الجمعة', 'Ven'],
    sat: ['Sat', 'السبت', 'Sam'],
  };
  const entry = map[day];
  return localizedVoltText(lang, entry[0], entry[1], entry[2]);
}

function buildGeneratedScheduleForPlan(params: {
  userId: string;
  tzOffsetMinutes: number;
  language: AppLanguage;
  startDate: string;
  endDate: string;
  preferredStartTime: string;
  dailyStudyMinutes: number;
  availableDays: WeekdayKey[] | null;
  subjects: NormalizedSubjectInput[];
  includePersonalTasks: boolean;
  personalTasks: string[];
  includeClassroomTasks: boolean;
  selectedClassroomRefs: string[] | null;
  commitmentsText: string;
  blockedTimes: BlockedTimeSpec[];
}):
  | {
      ok: true;
      subjects: NormalizedSubjectInput[];
      scheduledItems: ScheduledStudyPlanItemPayload[];
      availableDates: string[];
    }
  | { ok: false; error: string } {
  const availableDates = getAvailableDatesInRange(
    params.startDate,
    params.endDate,
    params.availableDays,
  );
  if (availableDates.length === 0) {
    return {
      ok: false,
      error: localizedVoltText(
        params.language,
        'No available study days fall inside that date range. Please adjust the start/end dates or selected days.',
        'لا توجد أيام دراسة متاحة ضمن هذه الفترة. يرجى تعديل التواريخ أو الأيام المختارة.',
        'Aucun jour d’étude disponible dans cette période. Veuillez ajuster les dates ou les jours choisis.',
      ),
    };
  }

  const blockDuration = Math.max(25, Math.min(50, Math.round(params.dailyStudyMinutes) || 50));
  const sessionsPerDay = Math.max(1, Math.min(14, Math.floor(params.dailyStudyMinutes / blockDuration) || 1));
  const totalBudgetSlots = Math.min(36, availableDates.length * sessionsPerDay);

  // Fill sensible default topics only for subjects without explicit topics so StudyPlanWizardModal works immediately
  const resolvedSubjects: NormalizedSubjectInput[] = params.subjects.map((s) => {
    if (s.topics.length > 0) return s;
    const perSubject = Math.max(
      1,
      Math.min(4, Math.ceil(totalBudgetSlots / Math.max(1, params.subjects.length))),
    );
    return {
      ...s,
      topics: getDefaultRevisionTopics(params.language, perSubject),
    };
  });

  // Synthetic deterministic keys map each scheduled item cleanly back to subjectIndex / topicIndex
  const syntheticKeyMap = new Map<string, { subjectIndex: number; topicIndex: number }>();
  const syntheticSubjects = resolvedSubjects.map((sub, sIdx) => ({
    id: `sub:${sIdx}`,
    subjectName: sub.subjectName,
    topics: sub.topics.map((topicName, tIdx) => {
      const tId = `sub:${sIdx}:topic:${tIdx}`;
      syntheticKeyMap.set(tId, { subjectIndex: sIdx, topicIndex: tIdx });
      return { id: tId, topicName };
    }),
  }));

  const queue = buildStudyPlanQueue({
    userId: params.userId,
    tzOffset: params.tzOffsetMinutes,
    subjects: syntheticSubjects,
    includePersonal: params.includePersonalTasks,
    personalTasks: params.personalTasks,
    includeClassroom: params.includeClassroomTasks,
    selectedClassroomRefs: params.selectedClassroomRefs,
  });

  if (queue.length === 0) {
    return {
      ok: false,
      error: localizedVoltText(
        params.language,
        'Please tell me which subjects (and topics if you have them) or tasks you want in your study plan.',
        'يرجى تحديد المواد (والموضوعات إن وجدت) أو المهام التي تريد تضمينها في خطتك الدراسية.',
        'Veuillez indiquer les matières (et thèmes si vous en avez) ou les tâches à inclure dans votre plan.',
      ),
    };
  }

  const combinedBlocked = [
    ...params.blockedTimes,
    ...parseBlockedTimesFromCommitments(params.commitmentsText),
  ];

  const { busyByDate } = loadExistingBusyByDate(
    params.userId,
    params.startDate,
    params.endDate,
    {
      blockedTimes: combinedBlocked,
      includeUnlinkedApprovedPlanItems: true,
    },
  );

  const scheduled = buildRuleBasedSchedule({
    startDate: params.startDate,
    endDate: params.endDate,
    preferredStartTime: params.preferredStartTime,
    dailyStudyMinutes: params.dailyStudyMinutes,
    existingBusyByDate: busyByDate,
    availableDays: params.availableDays,
    queue,
  });

  if (scheduled.length === 0) {
    return {
      ok: false,
      error: localizedVoltText(
        params.language,
        'I could not fit any conflict-free study sessions into those days and times. Try wider dates or fewer blocked hours.',
        'تعذر جدولة جلسات دراسة دون تعارض في هذه الأيام والأوقات. جرّب توسيع الفترة أو تقليل الأوقات المحجوزة.',
        'Impossible de planifier des séances sans conflit sur ces jours et horaires. Élargissez la période ou libérez des créneaux.',
      ),
    };
  }

  const conflicts = findScheduleConflicts(scheduled, busyByDate);
  if (conflicts.length > 0) {
    return {
      ok: false,
      error: localizedVoltText(
        params.language,
        `Could not build a conflict-free timetable: ${conflicts[0]}`,
        `تعذر بناء جدول دون تعارض: ${conflicts[0]}`,
        `Impossible de générer un emploi du temps sans conflit : ${conflicts[0]}`,
      ),
    };
  }

  const scheduledItems: ScheduledStudyPlanItemPayload[] = scheduled.map((item) => {
    const mapped = item.topicId ? syntheticKeyMap.get(item.topicId) : undefined;
    return {
      ...item,
      subjectId: null,
      topicId: null,
      subjectIndex: mapped ? mapped.subjectIndex : null,
      topicIndex: mapped ? mapped.topicIndex : null,
    };
  });

  return {
    ok: true,
    subjects: resolvedSubjects,
    scheduledItems,
    availableDates,
  };
}

const VALID_PLANNER_CATEGORIES = new Set([
  'study',
  'homework',
  'exam',
  'goal',
  'break',
  'personal',
]);

function buildPendingActionDraft(params: {
  user: UserRecord;
  role: UserType;
  language: AppLanguage;
  actionTypeRaw: string;
  rawParams: Record<string, unknown>;
  stagedAttachment: StagedVoltAttachment | null;
  tz: EffectiveTimezone;
}): { ok: true; draft: PendingActionDraft } | { ok: false; error: string } {
  const { user, role, language, actionTypeRaw, rawParams, stagedAttachment, tz } =
    params;
  const allowed = new Set(getAvailableActionsForRole(role));
  const actionType = actionTypeRaw.trim() as VoltActionType;

  if (!allowed.has(actionType)) {
    return {
      ok: false,
      error: localizedVoltText(
        language,
        'You do not have permission to perform this action with your account role.',
        'لا تملك صلاحية تنفيذ هذا الإجراء بحسابك الحالي.',
        "Vous n'avez pas l'autorisation d'effectuer cette action avec votre rôle.",
      ),
    };
  }

  const todayKey = getLocalDateKeyForTimezone(Date.now(), tz);

  if (actionType === 'create_planner_task') {
    const title = safeStr(rawParams.title, 120);
    if (!title) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'Please tell me the task title you want to add.',
          'يرجى تحديد عنوان المهمة التي تريد إضافتها.',
          'Veuillez indiquer le titre de la tâche à ajouter.',
        ),
      };
    }
    const taskDate = isValidDateKey(rawParams.taskDate || rawParams.date)
      ? String(rawParams.taskDate || rawParams.date).trim()
      : todayKey;
    const rawCat = String(rawParams.category || 'study').toLowerCase();
    const category = VALID_PLANNER_CATEGORIES.has(rawCat) ? rawCat : 'study';
    const startTime = isValidTimeKey(rawParams.startTime)
      ? rawParams.startTime.trim()
      : null;
    const rawDur = Number(rawParams.durationMinutes);
    const durationMinutes =
      Number.isFinite(rawDur) && rawDur >= 1 && rawDur <= 720
        ? Math.round(rawDur)
        : 45;
    const isRequired = rawParams.isRequired !== false;
    const notes = safeStr(rawParams.notes, 300);

    const details: VoltActionDetailItem[] = [
      { label: localizedVoltText(language, 'Title', 'العنوان', 'Titre'), value: title },
      { label: localizedVoltText(language, 'Date', 'التاريخ', 'Date'), value: taskDate },
      { label: localizedVoltText(language, 'Category', 'الفئة', 'Catégorie'), value: category },
      {
        label: localizedVoltText(language, 'Duration', 'المدة', 'Durée'),
        value: `${durationMinutes} min`,
      },
    ];
    if (startTime) {
      details.push({
        label: localizedVoltText(language, 'Start time', 'وقت البدء', 'Heure'),
        value: startTime,
      });
    }

    return {
      ok: true,
      draft: {
        actionType,
        title: localizedVoltText(
          language,
          'Add Planner Task',
          'إضافة مهمة للمخطط',
          'Ajouter une tâche au planning',
        ),
        summary: title,
        details,
        payload: { title, taskDate, category, startTime, durationMinutes, isRequired, notes },
      },
    };
  }

  if (actionType === 'update_planner_task') {
    const taskId = safeStr(rawParams.taskId, 80);
    const matchTitle = safeStr(rawParams.matchTitle, 120);
    let taskRow:
      | { id: string; title: string; task_date: string; is_completed: number }
      | undefined;

    if (taskId) {
      taskRow = db
        .prepare(
          'SELECT id, title, task_date, is_completed FROM planner_tasks WHERE id = ? AND user_id = ?',
        )
        .get(taskId, user.id) as
        | { id: string; title: string; task_date: string; is_completed: number }
        | undefined;
    } else if (matchTitle) {
      const candidates = db
        .prepare(
          `SELECT id, title, task_date, is_completed FROM planner_tasks
           WHERE user_id = ? AND LOWER(title) LIKE ?
           ORDER BY task_date DESC LIMIT 3`,
        )
        .all(user.id, `%${matchTitle.toLowerCase()}%`) as Array<{
        id: string;
        title: string;
        task_date: string;
        is_completed: number;
      }>;
      if (candidates.length === 1) taskRow = candidates[0];
    }

    if (!taskRow) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'I could not find that unique planner task. Please specify the exact task name.',
          'لم أتمكن من العثور على هذه المهمة بدقة. يرجى تحديد اسم المهمة بالضبط.',
          "Je n'ai pas trouvé cette tâche de manière unique. Veuillez préciser son titre exact.",
        ),
      };
    }

    const updates: Record<string, unknown> = { taskId: taskRow.id };
    const details: VoltActionDetailItem[] = [
      {
        label: localizedVoltText(language, 'Task', 'المهمة', 'Tâche'),
        value: `${taskRow.title} (${taskRow.task_date})`,
      },
    ];
    if (safeStr(rawParams.title, 120)) {
      updates.title = safeStr(rawParams.title, 120);
      details.push({
        label: localizedVoltText(language, 'New title', 'العنوان الجديد', 'Nouveau titre'),
        value: String(updates.title),
      });
    }
    if (isValidDateKey(rawParams.taskDate || rawParams.date)) {
      updates.taskDate = String(rawParams.taskDate || rawParams.date).trim();
      details.push({
        label: localizedVoltText(language, 'New date', 'التاريخ الجديد', 'Nouvelle date'),
        value: String(updates.taskDate),
      });
    }
    if (isValidTimeKey(rawParams.startTime)) {
      updates.startTime = rawParams.startTime.trim();
      details.push({
        label: localizedVoltText(language, 'Start time', 'وقت البدء', 'Heure'),
        value: String(updates.startTime),
      });
    }
    if (
      rawParams.durationMinutes !== undefined &&
      Number.isFinite(Number(rawParams.durationMinutes))
    ) {
      const dur = Math.max(1, Math.min(720, Math.round(Number(rawParams.durationMinutes))));
      updates.durationMinutes = dur;
      details.push({
        label: localizedVoltText(language, 'Duration', 'المدة', 'Durée'),
        value: `${dur} min`,
      });
    }
    if (typeof rawParams.isCompleted === 'boolean') {
      updates.isCompleted = rawParams.isCompleted;
      details.push({
        label: localizedVoltText(language, 'Status', 'الحالة', 'Statut'),
        value: rawParams.isCompleted
          ? localizedVoltText(language, 'Completed', 'مكتملة', 'Terminée')
          : localizedVoltText(language, 'Incomplete', 'غير مكتملة', 'En cours'),
      });
    }
    if (
      typeof rawParams.category === 'string' &&
      VALID_PLANNER_CATEGORIES.has(rawParams.category.toLowerCase())
    ) {
      updates.category = rawParams.category.toLowerCase();
    }
    if (typeof rawParams.notes === 'string') {
      updates.notes = rawParams.notes.trim().slice(0, 300);
    }

    if (Object.keys(updates).length <= 1) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'Please tell me what you would like to change on that task.',
          'يرجى تحديد التعديل المطلوب على هذه المهمة.',
          'Veuillez indiquer la modification souhaitée pour cette tâche.',
        ),
      };
    }

    return {
      ok: true,
      draft: {
        actionType,
        title: localizedVoltText(
          language,
          'Update Planner Task',
          'تحديث مهمة في المخطط',
          'Mettre à jour la tâche',
        ),
        summary: taskRow.title,
        details,
        payload: updates,
      },
    };
  }

  if (actionType === 'delete_planner_task') {
    const taskId = safeStr(rawParams.taskId, 80);
    const matchTitle = safeStr(rawParams.matchTitle, 120);
    let taskRow: { id: string; title: string; task_date: string } | undefined;

    if (taskId) {
      taskRow = db
        .prepare('SELECT id, title, task_date FROM planner_tasks WHERE id = ? AND user_id = ?')
        .get(taskId, user.id) as { id: string; title: string; task_date: string } | undefined;
    } else if (matchTitle) {
      const candidates = db
        .prepare(
          `SELECT id, title, task_date FROM planner_tasks
           WHERE user_id = ? AND LOWER(title) LIKE ?
           ORDER BY task_date DESC LIMIT 3`,
        )
        .all(user.id, `%${matchTitle.toLowerCase()}%`) as Array<{
        id: string;
        title: string;
        task_date: string;
      }>;
      if (candidates.length === 1) taskRow = candidates[0];
    }

    if (!taskRow) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'I could not find that exact task to delete. Please clarify which task.',
          'لم أجد هذه المهمة لحذفها. يرجى توضيح أي مهمة تقصد.',
          'Je ne trouve pas cette tâche exacte à supprimer. Veuillez préciser.',
        ),
      };
    }

    return {
      ok: true,
      draft: {
        actionType,
        title: localizedVoltText(
          language,
          'Delete Planner Task',
          'حذف مهمة من المخطط',
          'Supprimer la tâche',
        ),
        summary: taskRow.title,
        details: [
          { label: localizedVoltText(language, 'Task', 'المهمة', 'Tâche'), value: taskRow.title },
          { label: localizedVoltText(language, 'Date', 'التاريخ', 'Date'), value: taskRow.task_date },
        ],
        payload: { taskId: taskRow.id },
      },
    };
  }

  if (actionType === 'create_study_plan') {
    const title =
      safeStr(rawParams.title, 80) ||
      localizedVoltText(language, 'My Study Plan', 'خطتي الدراسية', "Mon plan d'étude");
    const rawHours = Number(rawParams.dailyStudyHours);
    const rawMinutes = Number(rawParams.dailyStudyMinutes);
    const dailyStudyMinutes = Number.isFinite(rawMinutes)
      ? Math.max(30, Math.min(720, Math.round(rawMinutes)))
      : Number.isFinite(rawHours)
        ? Math.max(30, Math.min(720, Math.round(rawHours * 60)))
        : 180;
    const preferredStartTime = isValidTimeKey(rawParams.preferredStartTime)
      ? rawParams.preferredStartTime.trim()
      : '16:00';
    const startDate = isValidCalendarDateKey(rawParams.startDate)
      ? rawParams.startDate.trim()
      : todayKey;
    const rawEndDate = isValidCalendarDateKey(rawParams.endDate)
      ? rawParams.endDate.trim()
      : addDays(startDate, 6);
    const unclampedEndDate = rawEndDate < startDate ? addDays(startDate, 6) : rawEndDate;
    const endDate =
      diffDays(startDate, unclampedEndDate) > 13 ? addDays(startDate, 13) : unclampedEndDate;

    const availableDays = normalizeAvailableDays(rawParams.availableDays ?? rawParams.selectedDays);
    const includePersonalTasks = rawParams.includePersonalTasks !== false;
    const includeClassroomTasks = rawParams.includeClassroomTasks !== false;
    const personalTasks = Array.isArray(rawParams.personalTasks)
      ? Array.from(
          new Set(
            rawParams.personalTasks
              .map((t) => safeStr(t, 140))
              .filter((t): t is string => Boolean(t)),
          ),
        ).slice(0, 30)
      : [];
    const selectedClassroomRefs = Array.isArray(rawParams.selectedClassroomRefs)
      ? rawParams.selectedClassroomRefs.map((x) => String(x)).filter(Boolean)
      : null;
    const commitmentsText = safeStr(rawParams.commitmentsText, 500) || '';
    const blockedTimes = normalizeBlockedTimes(rawParams.blockedTimes);
    const subjects = normalizeStudyPlanSubjectsInput(rawParams);

    const generated = buildGeneratedScheduleForPlan({
      userId: user.id,
      tzOffsetMinutes: tz.tzOffsetMinutes,
      language,
      startDate,
      endDate,
      preferredStartTime,
      dailyStudyMinutes,
      availableDays,
      subjects,
      includePersonalTasks,
      personalTasks,
      includeClassroomTasks,
      selectedClassroomRefs,
      commitmentsText,
      blockedTimes,
    });

    if (!generated.ok) {
      return generated;
    }

    const scheduledItems = generated.scheduledItems;
    const uniqueScheduledDays = Array.from(new Set(scheduledItems.map((i) => i.taskDate))).sort();
    const timetablePreview: VoltTimetablePreviewItem[] = scheduledItems.map((i) => ({
      taskDate: i.taskDate,
      startTime: i.startTime,
      durationMinutes: i.durationMinutes,
      breakMinutes: i.breakMinutes,
      subjectName: i.subjectName,
      topicName: i.topicName,
      title: i.title,
      sourceKind: i.sourceKind,
    }));

    const details: VoltActionDetailItem[] = [
      {
        label: localizedVoltText(language, 'Daily goal', 'الهدف اليومي', 'Objectif quotidien'),
        value: `${(dailyStudyMinutes / 60).toFixed(1)}h`,
      },
      {
        label: localizedVoltText(language, 'Start time', 'وقت البدء', 'Heure de début'),
        value: preferredStartTime,
      },
      {
        label: localizedVoltText(language, 'Dates', 'الفترة', 'Période'),
        value: `${startDate} → ${endDate}`,
      },
      {
        label: localizedVoltText(language, 'Sessions', 'الجلسات', 'Séances'),
        value: localizedVoltText(
          language,
          `${scheduledItems.length} across ${uniqueScheduledDays.length} day${uniqueScheduledDays.length === 1 ? '' : 's'}`,
          `${scheduledItems.length} عبر ${uniqueScheduledDays.length} أيام`,
          `${scheduledItems.length} sur ${uniqueScheduledDays.length} jour${uniqueScheduledDays.length === 1 ? '' : 's'}`,
        ),
      },
    ];
    if (availableDays && availableDays.length > 0) {
      details.push({
        label: localizedVoltText(language, 'Study days', 'أيام الدراسة', "Jours d'étude"),
        value: availableDays.map((d) => formatWeekdayLabel(language, d)).join(', '),
      });
    }
    if (generated.subjects.length > 0) {
      details.push({
        label: localizedVoltText(language, 'Subjects', 'المواد', 'Matières'),
        value: generated.subjects.map((s) => s.subjectName).join(', '),
      });
    }
    if (commitmentsText) {
      details.push({
        label: localizedVoltText(language, 'Commitments', 'الالتزامات', 'Contraintes'),
        value: commitmentsText,
      });
    }

    return {
      ok: true,
      draft: {
        actionType,
        title: localizedVoltText(
          language,
          'Create Study Plan & Timetable',
          'إنشاء خطة وجدول دراسي',
          "Créer un plan d'étude et emploi du temps",
        ),
        summary: title,
        details,
        timetablePreview,
        payload: {
          title,
          dailyStudyMinutes,
          preferredStartTime,
          startDate,
          endDate,
          availableDays,
          includePersonalTasks,
          includeClassroomTasks,
          personalTasks,
          selectedClassroomRefs,
          commitmentsText,
          blockedTimes,
          subjects: generated.subjects,
          scheduledItems,
        },
      },
    };
  }

  if (actionType === 'modify_study_plan') {
    const planId = safeStr(rawParams.planId, 80);
    const planRow = (planId
      ? db
          .prepare('SELECT id, title, daily_study_minutes FROM study_plans WHERE id = ? AND user_id = ?')
          .get(planId, user.id)
      : db
          .prepare(
            `SELECT id, title, daily_study_minutes FROM study_plans
             WHERE user_id = ? ORDER BY CASE WHEN status = 'approved' THEN 0 ELSE 1 END, updated_at DESC LIMIT 1`,
          )
          .get(user.id)) as { id: string; title: string; daily_study_minutes: number } | undefined;

    if (!planRow) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'No active study plan found yet. Ask me to create one first!',
          'لا توجد خطة دراسية حالية بعد. اطلب مني إنشاء واحدة أولًا!',
          "Aucun plan d'étude actif trouvé. Demandez-moi d'en créer un d'abord !",
        ),
      };
    }

    const payload: Record<string, unknown> = { planId: planRow.id };
    const details: VoltActionDetailItem[] = [
      { label: localizedVoltText(language, 'Plan', 'الخطة', 'Plan'), value: planRow.title },
    ];

    if (rawParams.dailyStudyMinutes !== undefined || rawParams.dailyStudyHours !== undefined) {
      const mins =
        rawParams.dailyStudyMinutes !== undefined
          ? Math.round(Number(rawParams.dailyStudyMinutes))
          : Math.round(Number(rawParams.dailyStudyHours) * 60);
      if (Number.isFinite(mins)) {
        const clamped = Math.max(30, Math.min(720, mins));
        payload.dailyStudyMinutes = clamped;
        details.push({
          label: localizedVoltText(language, 'Daily goal', 'الهدف اليومي', 'Objectif quotidien'),
          value: `${(clamped / 60).toFixed(1)}h`,
        });
      }
    }
    if (isValidTimeKey(rawParams.preferredStartTime)) {
      payload.preferredStartTime = rawParams.preferredStartTime.trim();
      details.push({
        label: localizedVoltText(language, 'Start time', 'وقت البدء', 'Heure de début'),
        value: String(payload.preferredStartTime),
      });
    }
    if (safeStr(rawParams.title, 100)) {
      payload.title = safeStr(rawParams.title, 100);
      details.push({
        label: localizedVoltText(language, 'New title', 'العنوان الجديد', 'Nouveau titre'),
        value: String(payload.title),
      });
    }
    if (safeStr(rawParams.addSubject, 60)) {
      payload.addSubject = safeStr(rawParams.addSubject, 60);
      details.push({
        label: localizedVoltText(language, 'Add subject', 'إضافة مادة', 'Ajouter matière'),
        value: String(payload.addSubject),
      });
    }
    if (safeStr(rawParams.addTopic, 80)) {
      payload.addTopic = safeStr(rawParams.addTopic, 80);
      payload.topicSubject = safeStr(rawParams.topicSubject, 60);
      details.push({
        label: localizedVoltText(language, 'Add topic', 'إضافة موضوع', 'Ajouter sujet'),
        value: String(payload.addTopic),
      });
    }
    if (safeStr(rawParams.completeTopicId, 80)) {
      payload.completeTopicId = safeStr(rawParams.completeTopicId, 80);
      details.push({
        label: localizedVoltText(language, 'Mark topic done', 'تحديد موضوع كمكتمل', 'Marquer sujet terminé'),
        value: localizedVoltText(language, 'Yes', 'نعم', 'Oui'),
      });
    }

    if (Object.keys(payload).length <= 1) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'Please specify how you want to modify your study plan.',
          'يرجى توضيح التعديل المطلوب على خطتك الدراسية.',
          "Veuillez préciser comment modifier votre plan d'étude.",
        ),
      };
    }

    return {
      ok: true,
      draft: {
        actionType,
        title: localizedVoltText(
          language,
          'Modify Study Plan',
          'تعديل الخطة الدراسية',
          "Modifier le plan d'étude",
        ),
        summary: planRow.title,
        details,
        payload,
      },
    };
  }

  if (actionType === 'update_settings') {
    const allowedPatch: Record<string, unknown> = {};
    const details: VoltActionDetailItem[] = [];

    if (rawParams.language === 'en' || rawParams.language === 'ar' || rawParams.language === 'fr') {
      allowedPatch.language = rawParams.language;
      const langLabel =
        rawParams.language === 'ar' ? 'العربية' : rawParams.language === 'fr' ? 'Français' : 'English';
      details.push({
        label: localizedVoltText(language, 'Language', 'اللغة', 'Langue'),
        value: langLabel,
      });
    }
    if (rawParams.themeMode === 'dark' || rawParams.themeMode === 'light' || rawParams.themeMode === 'system') {
      allowedPatch.themeMode = rawParams.themeMode;
      details.push({
        label: localizedVoltText(language, 'Theme', 'المظهر', 'Thème'),
        value: rawParams.themeMode,
      });
    }
    if (rawParams.appearanceContrast === 'default' || rawParams.appearanceContrast === 'high_contrast') {
      allowedPatch.appearanceContrast = rawParams.appearanceContrast;
      details.push({
        label: localizedVoltText(language, 'Contrast', 'التباين', 'Contraste'),
        value: rawParams.appearanceContrast,
      });
    }
    if (rawParams.appearanceDensity === 'comfortable' || rawParams.appearanceDensity === 'compact') {
      allowedPatch.appearanceDensity = rawParams.appearanceDensity;
    }
    if (rawParams.appearanceMotion === 'system' || rawParams.appearanceMotion === 'normal' || rawParams.appearanceMotion === 'reduce') {
      allowedPatch.appearanceMotion = rawParams.appearanceMotion;
    }
    if (rawParams.plannerWeekStart === 'monday' || rawParams.plannerWeekStart === 'sunday') {
      allowedPatch.plannerWeekStart = rawParams.plannerWeekStart;
    }
    if (typeof rawParams.plannerReminderHour === 'number' && Number.isFinite(rawParams.plannerReminderHour)) {
      allowedPatch.plannerReminderHour = Math.max(0, Math.min(23, Math.round(rawParams.plannerReminderHour)));
    }
    if (typeof rawParams.soundVolume === 'number' && Number.isFinite(rawParams.soundVolume)) {
      allowedPatch.soundVolume = Math.max(0, Math.min(100, Math.round(rawParams.soundVolume)));
      details.push({
        label: localizedVoltText(language, 'Sound volume', 'مستوى الصوت', 'Volume'),
        value: `${allowedPatch.soundVolume}%`,
      });
    }

    const boolKeys = [
      'plannerRemindersEnabled',
      'plannerUpcomingTaskRemindersEnabled',
      'plannerDailyNotificationEnabled',
      'plannerShowCompleted',
      'plannerCompactView',
      'focusSoundEnabled',
      'focusBreakRemindersEnabled',
      'focusVibrationEnabled',
      'soundEnabled',
      'soundUiEnabled',
      'soundSummitEnabled',
      'soundVoltEnabled',
      'soundNotificationsEnabled',
    ];
    for (const k of boolKeys) {
      if (typeof rawParams[k] === 'boolean') {
        allowedPatch[k] = rawParams[k];
        if (details.length < 4) {
          details.push({ label: k, value: rawParams[k] ? 'On' : 'Off' });
        }
      }
    }

    if (Object.keys(allowedPatch).length === 0) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'No supported setting change was provided.',
          'لم يتم تحديد أي إعداد مدعوم للتغيير.',
          'Aucun paramètre pris en charge na été fourni.',
        ),
      };
    }

    return {
      ok: true,
      draft: {
        actionType,
        title: localizedVoltText(
          language,
          'Update Settings',
          'تحديث الإعدادات',
          'Mettre à jour les paramètres',
        ),
        summary: localizedVoltText(
          language,
          'Apply your selected PATH preferences',
          'تطبيق التفضيلات المختارة في PATH',
          'Appliquer vos préférences PATH',
        ),
        details,
        payload: allowedPatch,
      },
    };
  }

  if (actionType === 'update_notification_preferences') {
    const patch: Record<string, unknown> = {};
    const details: VoltActionDetailItem[] = [];
    for (const k of [
      'academic',
      'classrooms',
      'friends',
      'challenges',
      'planner',
      'pathLock',
      'inAppEnabled',
      'pushEnabled',
      'quietHoursEnabled',
    ]) {
      if (typeof rawParams[k] === 'boolean') {
        patch[k] = rawParams[k];
        if (details.length < 4) {
          details.push({ label: k, value: rawParams[k] ? 'On' : 'Off' });
        }
      }
    }
    if (isValidTimeKey(rawParams.quietHoursStart)) patch.quietHoursStart = rawParams.quietHoursStart.trim();
    if (isValidTimeKey(rawParams.quietHoursEnd)) patch.quietHoursEnd = rawParams.quietHoursEnd.trim();

    if (Object.keys(patch).length === 0) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'Please specify which notification preference to change.',
          'يرجى تحديد إعداد الإشعارات الذي تريد تغييره.',
          'Veuillez préciser la préférence de notification à modifier.',
        ),
      };
    }

    return {
      ok: true,
      draft: {
        actionType,
        title: localizedVoltText(
          language,
          'Update Notification Preferences',
          'تحديث تفضيلات الإشعارات',
          'Mettre à jour les notifications',
        ),
        summary: localizedVoltText(
          language,
          'Save your updated alert settings',
          'حفظ إعدادات التنبيهات المحدّثة',
          'Enregistrer vos préférences dalerte',
        ),
        details,
        payload: patch,
      },
    };
  }

  if (actionType === 'mark_notifications_read') {
    const unread = db
      .prepare('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND is_read = 0')
      .get(user.id) as { c: number };
    return {
      ok: true,
      draft: {
        actionType,
        title: localizedVoltText(
          language,
          'Mark All Notifications Read',
          'تحديد جميع الإشعارات كمقروءة',
          'Marquer toutes les notifications comme lues',
        ),
        summary: localizedVoltText(
          language,
          `${unread.c} unread notification(s)`,
          `${unread.c} إشعار غير مقروء`,
          `${unread.c} notification(s) non lue(s)`,
        ),
        details: [],
        payload: { scope: 'all' },
      },
    };
  }

  if (actionType === 'upload_classroom_file') {
    if (!stagedAttachment) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'Please attach a file using the paperclip button before uploading to a classroom.',
          'يرجى إرفاق ملف باستخدام زر المشبك قبل الرفع إلى الصف.',
          'Veuillez joindre un fichier avec le bouton trombone avant de lenvoyer dans une classe.',
        ),
      };
    }

    const classroom = findAuthorizedClassroom(
      user.id,
      { classroomId: rawParams.classroomId, classroomName: rawParams.classroomName },
      role === 'teacher',
    );
    if (!classroom) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'Please specify which exact classroom you want to upload this file to.',
          'يرجى تحديد الصف الذي تريد رفع هذا الملف إليه بالضبط.',
          'Veuillez préciser exactement dans quelle classe envoyer ce fichier.',
        ),
      };
    }

    if (role === 'student' && classroom.allow_student_attachments !== 1) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'This classroom does not allow student file uploads.',
          'هذا الصف لا يسمح للطلاب برفع الملفات.',
          "Cette classe n'autorise pas les élèves à importer des fichiers.",
        ),
      };
    }

    if (!CLASSROOM_STORAGE_MIMES.has(stagedAttachment.mimeType)) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'Classroom stream uploads support PDF, PNG, JPG, WEBP, and TXT files. For DOC/DOCX, attach to a SmartMark assignment.',
          'يدعم بث الصف ملفات PDF وPNG وJPG وWEBP وTXT. لملفات DOC/DOCX استخدم مهام SmartMark.',
          'Le flux de classe accepte PDF, PNG, JPG, WEBP et TXT. Pour DOC/DOCX, utilisez SmartMark.',
        ),
      };
    }

    if (stagedAttachment.sizeBytes > 600_000) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'Classroom stream attachments must be under 600 KB. For larger PDF/DOC/image files (up to 10 MB), upload to a SmartMark assignment.',
          'يجب أن تكون مرفقات بث الصف أقل من 600 كيلوبايت. للملفات الأكبر (حتى 10 ميجابايت)، ارفعها إلى مهمة SmartMark.',
          'Les pièces jointes du flux de classe doivent faire moins de 600 Ko. Pour les fichiers plus volumineux (jusqu’à 10 Mo), utilisez SmartMark.',
        ),
      };
    }

    const messageText =
      safeStr(rawParams.message, 500) ||
      localizedVoltText(
        language,
        `Uploaded file: ${stagedAttachment.filename}`,
        `تم رفع الملف: ${stagedAttachment.filename}`,
        `Fichier importé : ${stagedAttachment.filename}`,
      );
    const isAnnouncement = role === 'teacher' && Boolean(rawParams.isAnnouncement);

    return {
      ok: true,
      draft: {
        actionType,
        title: localizedVoltText(
          language,
          'Upload File to Classroom',
          'رفع ملف إلى الصف',
          'Importer un fichier dans la classe',
        ),
        summary: `${stagedAttachment.filename} → ${classroom.name}`,
        details: [
          {
            label: localizedVoltText(language, 'Classroom', 'الصف', 'Classe'),
            value: classroom.name,
          },
          {
            label: localizedVoltText(language, 'File', 'الملف', 'Fichier'),
            value: `${stagedAttachment.filename} (${formatFileSize(stagedAttachment.sizeBytes)})`,
          },
          {
            label: localizedVoltText(language, 'Message', 'الرسالة', 'Message'),
            value: messageText,
          },
        ],
        payload: {
          classroomId: classroom.id,
          classroomName: classroom.name,
          message: messageText,
          isAnnouncement,
        },
      },
    };
  }

  if (actionType === 'upload_smartmark_file') {
    if (role !== 'teacher') {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'Only teachers can attach files to SmartMark assignments.',
          'فقط المعلمون يمكنهم إرفاق الملفات بمهام SmartMark.',
          'Seuls les enseignants peuvent joindre des fichiers à SmartMark.',
        ),
      };
    }
    if (!stagedAttachment) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'Please attach the exam or document file first.',
          'يرجى إرفاق ملف الامتحان أو المستند أولًا.',
          'Veuillez d’abord joindre le fichier d’examen ou le document.',
        ),
      };
    }
    if (!SMARTMARK_UPLOAD_MIMES.has(stagedAttachment.mimeType)) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'SmartMark supports PDF, PNG, JPG, DOC, and DOCX files.',
          'يدعم SmartMark ملفات PDF وPNG وJPG وDOC وDOCX.',
          'SmartMark prend en charge PDF, PNG, JPG, DOC et DOCX.',
        ),
      };
    }

    const assignmentId = safeStr(rawParams.assignmentId, 80);
    const assignmentTitle = safeStr(rawParams.assignmentTitle, 120);
    let assignment: { id: string; title: string; classroom_id: string } | undefined;

    if (assignmentId) {
      assignment = db
        .prepare(
          `SELECT sa.id, sa.title, sa.classroom_id
           FROM smartmark_assignments sa
           JOIN classroom_members cm ON cm.classroom_id = sa.classroom_id AND cm.user_id = ? AND cm.role = 'teacher'
           WHERE sa.id = ?`,
        )
        .get(user.id, assignmentId) as
        | { id: string; title: string; classroom_id: string }
        | undefined;
    } else if (assignmentTitle) {
      const list = db
        .prepare(
          `SELECT sa.id, sa.title, sa.classroom_id
           FROM smartmark_assignments sa
           JOIN classroom_members cm ON cm.classroom_id = sa.classroom_id AND cm.user_id = ? AND cm.role = 'teacher'
           WHERE LOWER(sa.title) LIKE ?
           LIMIT 3`,
        )
        .all(user.id, `%${assignmentTitle.toLowerCase()}%`) as Array<{
        id: string;
        title: string;
        classroom_id: string;
      }>;
      if (list.length === 1) assignment = list[0];
    }

    if (!assignment) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'Please specify the exact SmartMark assignment to upload this file to.',
          'يرجى تحديد مهمة SmartMark التي تريد رفع الملف إليها.',
          'Veuillez préciser exactement le devoir SmartMark cible.',
        ),
      };
    }

    const validPurposes = new Set([
      'question_paper',
      'mark_scheme',
      'supporting_material',
      'attachment',
    ]);
    const purpose = validPurposes.has(String(rawParams.purpose))
      ? String(rawParams.purpose)
      : 'question_paper';

    return {
      ok: true,
      draft: {
        actionType,
        title: localizedVoltText(
          language,
          'Upload Exam / File to SmartMark',
          'رفع امتحان أو ملف إلى SmartMark',
          'Importer un examen dans SmartMark',
        ),
        summary: `${stagedAttachment.filename} → ${assignment.title}`,
        details: [
          {
            label: localizedVoltText(language, 'Assignment', 'المهمة', 'Devoir'),
            value: assignment.title,
          },
          {
            label: localizedVoltText(language, 'Purpose', 'النوع', 'Type'),
            value: purpose.replace('_', ' '),
          },
          {
            label: localizedVoltText(language, 'File', 'الملف', 'Fichier'),
            value: `${stagedAttachment.filename} (${formatFileSize(stagedAttachment.sizeBytes)})`,
          },
        ],
        payload: {
          assignmentId: assignment.id,
          classroomId: assignment.classroom_id,
          assignmentTitle: assignment.title,
          purpose,
        },
      },
    };
  }

  if (actionType === 'create_classroom_announcement') {
    const classroom = findAuthorizedClassroom(
      user.id,
      { classroomId: rawParams.classroomId, classroomName: rawParams.classroomName },
      true,
    );
    if (!classroom) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'Please specify which classroom to post this announcement in.',
          'يرجى تحديد الصف الذي تريد نشر الإعلان فيه.',
          'Veuillez préciser la classe pour cette annonce.',
        ),
      };
    }
    const body = safeStr(rawParams.body || rawParams.message, 1000);
    if (!body) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'Announcement message cannot be empty.',
          'لا يمكن أن يكون نص الإعلان فارغًا.',
          "Le message d'annonce ne peut pas être vide.",
        ),
      };
    }
    const isPinned = Boolean(rawParams.isPinned);

    return {
      ok: true,
      draft: {
        actionType,
        title: localizedVoltText(
          language,
          'Post Classroom Announcement',
          'نشر إعلان في الصف',
          'Publier une annonce de classe',
        ),
        summary: classroom.name,
        details: [
          { label: localizedVoltText(language, 'Classroom', 'الصف', 'Classe'), value: classroom.name },
          { label: localizedVoltText(language, 'Announcement', 'الإعلان', 'Annonce'), value: body },
        ],
        payload: { classroomId: classroom.id, classroomName: classroom.name, body, isPinned },
      },
    };
  }

  if (actionType === 'create_homework_assignment') {
    const classroom = findAuthorizedClassroom(
      user.id,
      { classroomId: rawParams.classroomId, classroomName: rawParams.classroomName },
      true,
    );
    if (!classroom) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'Please specify which classroom to create this homework in.',
          'يرجى تحديد الصف لإنشاء هذا الواجب فيه.',
          'Veuillez préciser la classe pour ce devoir.',
        ),
      };
    }
    const title = safeStr(rawParams.title, 120);
    const instructions = safeStr(rawParams.instructions, 1500) || title;
    if (!title || !instructions) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'Homework title is required.',
          'عنوان الواجب مطلوب.',
          'Le titre du devoir est requis.',
        ),
      };
    }
    const rawMarks = Number(rawParams.maxMarks);
    const maxMarks = Number.isFinite(rawMarks) && rawMarks > 0 && rawMarks <= 1000 ? rawMarks : null;
    const dueAt = isValidDateKey(rawParams.dueDate)
      ? `${rawParams.dueDate.trim()}T23:59:00.000Z`
      : null;

    return {
      ok: true,
      draft: {
        actionType,
        title: localizedVoltText(
          language,
          'Create Homework Assignment',
          'إنشاء واجب منزلي',
          'Créer un devoir',
        ),
        summary: `${title} (${classroom.name})`,
        details: [
          { label: localizedVoltText(language, 'Classroom', 'الصف', 'Classe'), value: classroom.name },
          { label: localizedVoltText(language, 'Title', 'العنوان', 'Titre'), value: title },
          ...(dueAt
            ? [{ label: localizedVoltText(language, 'Due date', 'الموعد', 'Échéance'), value: dueAt.slice(0, 10) }]
            : []),
          ...(maxMarks !== null
            ? [{ label: localizedVoltText(language, 'Max marks', 'الدرجة', 'Note max'), value: String(maxMarks) }]
            : []),
        ],
        payload: {
          classroomId: classroom.id,
          classroomName: classroom.name,
          title,
          instructions,
          maxMarks,
          dueAt,
        },
      },
    };
  }

  if (actionType === 'update_classroom_info') {
    const classroom = findAuthorizedClassroom(
      user.id,
      { classroomId: rawParams.classroomId, classroomName: rawParams.classroomName },
      true,
    );
    if (!classroom) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'Please specify which classroom you want to update.',
          'يرجى تحديد الصف الذي تريد تحديثه.',
          'Veuillez préciser quelle classe mettre à jour.',
        ),
      };
    }
    const patch: Record<string, unknown> = { classroomId: classroom.id };
    const details: VoltActionDetailItem[] = [
      { label: localizedVoltText(language, 'Classroom', 'الصف', 'Classe'), value: classroom.name },
    ];
    if (safeStr(rawParams.name, 80)) {
      patch.name = safeStr(rawParams.name, 80);
      details.push({ label: localizedVoltText(language, 'New name', 'الاسم الجديد', 'Nouveau nom'), value: String(patch.name) });
    }
    if (typeof rawParams.subject === 'string') {
      patch.subject = rawParams.subject.trim().slice(0, 80) || null;
      details.push({ label: localizedVoltText(language, 'Subject', 'المادة', 'Matière'), value: String(patch.subject || '—') });
    }
    if (typeof rawParams.description === 'string') {
      patch.description = rawParams.description.trim().slice(0, 500) || null;
      details.push({
        label: localizedVoltText(language, 'Description', 'الوصف', 'Description'),
        value: String(patch.description || '—'),
      });
    }
    if (typeof rawParams.allowStudentMessages === 'boolean') {
      patch.allowStudentMessages = rawParams.allowStudentMessages;
    }
    if (typeof rawParams.allowStudentAttachments === 'boolean') {
      patch.allowStudentAttachments = rawParams.allowStudentAttachments;
    }
    if (Object.keys(patch).length <= 1) {
      return {
        ok: false,
        error: localizedVoltText(
          language,
          'Please specify what classroom information should be updated.',
          'يرجى تحديد المعلومات المطلوب تحديثها في الصف.',
          'Veuillez préciser quelles informations de classe mettre à jour.',
        ),
      };
    }
    return {
      ok: true,
      draft: {
        actionType,
        title: localizedVoltText(
          language,
          'Update Classroom Info',
          'تحديث معلومات الصف',
          'Mettre à jour la classe',
        ),
        summary: classroom.name,
        details,
        payload: patch,
      },
    };
  }

  return { ok: false, error: 'Unsupported action type.' };
}

export function createPendingVoltAction(params: {
  user: UserRecord;
  role: UserType;
  language: AppLanguage;
  actionTypeRaw: string;
  paramsJson: string;
  stagedAttachment: StagedVoltAttachment | null;
  tz: EffectiveTimezone;
}): { ok: true; record: VoltActionRecord } | { ok: false; error: string } {
  let rawParams: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(params.paramsJson || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      rawParams = parsed as Record<string, unknown>;
    }
  } catch {
    return {
      ok: false,
      error: localizedVoltText(
        params.language,
        'Could not parse action parameters. Please try phrasing your request more clearly.',
        'تعذر قراءة تفاصيل الإجراء. يرجى إعادة صياغة طلبك بوضوح.',
        "Impossible d'analyser les paramètres de l'action. Veuillez reformuler.",
      ),
    };
  }

  const built = buildPendingActionDraft({
    user: params.user,
    role: params.role,
    language: params.language,
    actionTypeRaw: params.actionTypeRaw,
    rawParams,
    stagedAttachment: params.stagedAttachment,
    tz: params.tz,
  });

  if (!built.ok) {
    return built;
  }

  const { draft } = built;
  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + PENDING_TTL_MS).toISOString();

  const storedPayload = {
    params: draft.payload,
    details: draft.details,
    ...(draft.timetablePreview ? { timetablePreview: draft.timetablePreview } : {}),
  };

  db.prepare(
    `INSERT INTO volt_pending_actions (
       id, user_id, role, action_type, title, summary, payload_json,
       requires_confirmation, status, attachment_storage_key, attachment_name,
       attachment_mime, attachment_size, expires_at, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'pending', ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    params.user.id,
    params.role,
    draft.actionType,
    draft.title,
    draft.summary,
    JSON.stringify(storedPayload),
    params.stagedAttachment?.storageKey ?? null,
    params.stagedAttachment?.filename ?? null,
    params.stagedAttachment?.mimeType ?? null,
    params.stagedAttachment?.sizeBytes ?? null,
    expiresAt,
    nowIso,
    nowIso,
  );

  return {
    ok: true,
    record: {
      id,
      actionType: draft.actionType,
      title: draft.title,
      summary: draft.summary,
      details: draft.details,
      ...(draft.timetablePreview ? { timetablePreview: draft.timetablePreview } : {}),
      requiresConfirmation: true,
      status: 'pending',
      resultMessage: null,
      attachmentName: params.stagedAttachment?.filename ?? null,
      attachmentMime: params.stagedAttachment?.mimeType ?? null,
      attachmentSize: params.stagedAttachment?.sizeBytes ?? null,
      refreshScopes: [],
      expiresAt,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  };
}

interface PendingActionDbRow {
  id: string;
  user_id: string;
  role: string;
  action_type: string;
  title: string;
  summary: string;
  payload_json: string;
  requires_confirmation: number;
  status: VoltActionStatus;
  result_message: string | null;
  result_json: string | null;
  attachment_storage_key: string | null;
  attachment_name: string | null;
  attachment_mime: string | null;
  attachment_size: number | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export function mapPendingActionRow(row: PendingActionDbRow): VoltActionRecord {
  let details: VoltActionDetailItem[] = [];
  let timetablePreview: VoltTimetablePreviewItem[] | undefined;
  let refreshScopes: string[] = [];
  try {
    const parsed = JSON.parse(row.payload_json) as {
      details?: VoltActionDetailItem[];
      timetablePreview?: VoltTimetablePreviewItem[];
    };
    if (Array.isArray(parsed?.details)) details = parsed.details;
    if (Array.isArray(parsed?.timetablePreview) && parsed.timetablePreview.length > 0) {
      timetablePreview = parsed.timetablePreview;
    }
  } catch {
    // ignore
  }
  try {
    if (row.result_json) {
      const parsed = JSON.parse(row.result_json) as { refreshScopes?: string[] };
      if (Array.isArray(parsed?.refreshScopes)) refreshScopes = parsed.refreshScopes;
    }
  } catch {
    // ignore
  }

  let effectiveStatus = row.status;
  if (effectiveStatus === 'pending' && Date.parse(row.expires_at) < Date.now()) {
    effectiveStatus = 'expired';
  }

  return {
    id: row.id,
    actionType: row.action_type as VoltActionType,
    title: row.title,
    summary: row.summary,
    details,
    ...(timetablePreview ? { timetablePreview } : {}),
    requiresConfirmation: row.requires_confirmation !== 0,
    status: effectiveStatus,
    resultMessage: row.result_message,
    attachmentName: row.attachment_name,
    attachmentMime: row.attachment_mime,
    attachmentSize: row.attachment_size,
    refreshScopes,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function getUserVoltActionsMap(userId: string): Map<string, VoltActionRecord> {
  const rows = db
    .prepare(
      `SELECT * FROM volt_pending_actions
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT 60`,
    )
    .all(userId) as unknown as PendingActionDbRow[];
  const map = new Map<string, VoltActionRecord>();
  for (const r of rows) {
    map.set(r.id, mapPendingActionRow(r));
  }
  return map;
}

export function cancelPendingVoltAction(
  userId: string,
  actionId: string,
  lang: AppLanguage,
): { ok: true; action: VoltActionRecord } | { ok: false; status: number; error: string } {
  const row = db
    .prepare('SELECT * FROM volt_pending_actions WHERE id = ? AND user_id = ?')
    .get(actionId, userId) as unknown as PendingActionDbRow | undefined;

  if (!row) {
    return {
      ok: false,
      status: 404,
      error: localizedVoltText(lang, 'Action not found.', 'الإجراء غير موجود.', 'Action introuvable.'),
    };
  }
  if (row.status !== 'pending') {
    return {
      ok: false,
      status: 409,
      error: localizedVoltText(
        lang,
        'This action is no longer pending.',
        'هذا الإجراء لم يعد معلقًا.',
        "Cette action n'est plus en attente.",
      ),
    };
  }

  deleteStagedVoltAttachment(row.attachment_storage_key);
  const nowIso = new Date().toISOString();
  const msg = localizedVoltText(
    lang,
    'Cancelled — no changes were made and no action credit was used.',
    'تم الإلغاء — لم يتم إجراء أي تغييرات ولم يُخصم أي رصيد.',
    "Annulé — aucune modification effectuée et aucun crédit utilisé.",
  );

  db.prepare(
    `UPDATE volt_pending_actions
     SET status = 'cancelled', result_message = ?, attachment_storage_key = NULL, updated_at = ?
     WHERE id = ? AND user_id = ?`,
  ).run(msg, nowIso, actionId, userId);

  const updated = db
    .prepare('SELECT * FROM volt_pending_actions WHERE id = ? AND user_id = ?')
    .get(actionId, userId) as unknown as PendingActionDbRow;

  return { ok: true, action: mapPendingActionRow(updated) };
}

// ---------- Execute real DB/storage action inside BEGIN IMMEDIATE ----------

function executeActionOperation(
  user: UserRecord,
  role: UserType,
  row: PendingActionDbRow,
  params: Record<string, unknown>,
  lang: AppLanguage,
): {
  resultMessage: string;
  refreshScopes: string[];
  extra?: Record<string, unknown>;
} {
  const nowIso = new Date().toISOString();
  const actionType = row.action_type as VoltActionType;

  if (actionType === 'create_planner_task') {
    const title = String(params.title || '').trim();
    const taskDate = String(params.taskDate || '').trim();
    const category = String(params.category || 'study');
    const startTime = typeof params.startTime === 'string' ? params.startTime : null;
    const durationMinutes = Number(params.durationMinutes) || 45;
    const isRequired = params.isRequired === false ? 0 : 1;
    const notes = typeof params.notes === 'string' ? params.notes : null;

    // Duplicate prevention check
    const existing = db
      .prepare(
        `SELECT id FROM planner_tasks
         WHERE user_id = ? AND task_date = ? AND LOWER(title) = LOWER(?) AND COALESCE(start_time, '') = COALESCE(?, '')
         LIMIT 1`,
      )
      .get(user.id, taskDate, title, startTime) as { id: string } | undefined;

    if (existing) {
      throw new Error(
        localizedVoltText(
          lang,
          'A matching task already exists on that date in your planner.',
          'توجد مهمة مطابقة بالفعل في هذا التاريخ في مخططك.',
          'Une tâche identique existe déjà à cette date dans votre planning.',
        ),
      );
    }

    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO planner_tasks (
         id, user_id, task_date, title, notes, category, start_time,
         duration_minutes, is_required, is_completed, source_type, sort_order, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'personal', 0, ?, ?)`,
    ).run(id, user.id, taskDate, title, notes, category, startTime, durationMinutes, isRequired, nowIso, nowIso);
    recomputePlannerDailyHistory(user.id, taskDate);

    return {
      resultMessage: localizedVoltText(
        lang,
        `Added "${title}" to your planner on ${taskDate}.`,
        `تمت إضافة "${title}" إلى مخططك بتاريخ ${taskDate}.`,
        `« ${title} » ajouté à votre planning le ${taskDate}.`,
      ),
      refreshScopes: ['planner'],
      extra: { taskId: id, taskDate },
    };
  }

  if (actionType === 'update_planner_task') {
    const taskId = String(params.taskId || '');
    const current = db
      .prepare('SELECT * FROM planner_tasks WHERE id = ? AND user_id = ?')
      .get(taskId, user.id) as
      | {
          id: string;
          title: string;
          task_date: string;
          category: string;
          start_time: string | null;
          duration_minutes: number | null;
          is_completed: number;
          notes: string | null;
        }
      | undefined;
    if (!current) {
      throw new Error(localizedVoltText(lang, 'Planner task no longer exists.', 'المهمة لم تعد موجودة.', "La tâche n'existe plus."));
    }

    const nextTitle = typeof params.title === 'string' ? params.title : current.title;
    const nextDate = typeof params.taskDate === 'string' ? params.taskDate : current.task_date;
    const nextTime = typeof params.startTime === 'string' ? params.startTime : current.start_time;
    const nextDuration =
      typeof params.durationMinutes === 'number' ? params.durationMinutes : current.duration_minutes;
    const nextCategory = typeof params.category === 'string' ? params.category : current.category;
    const nextNotes = typeof params.notes === 'string' ? params.notes : current.notes;
    const nextCompleted =
      typeof params.isCompleted === 'boolean'
        ? params.isCompleted
          ? 1
          : 0
        : current.is_completed;
    const completedAt = nextCompleted === 1 ? nowIso : null;

    db.prepare(
      `UPDATE planner_tasks
       SET title = ?, task_date = ?, start_time = ?, duration_minutes = ?,
           category = ?, notes = ?, is_completed = ?, completed_at = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(nextTitle, nextDate, nextTime, nextDuration, nextCategory, nextNotes, nextCompleted, completedAt, nowIso, taskId, user.id);

    recomputePlannerDailyHistory(user.id, current.task_date);
    if (nextDate !== current.task_date) {
      recomputePlannerDailyHistory(user.id, nextDate);
    }

    return {
      resultMessage: localizedVoltText(
        lang,
        `Updated "${nextTitle}" in your planner.`,
        `تم تحديث "${nextTitle}" في مخططك.`,
        `« ${nextTitle} » mis à jour dans votre planning.`,
      ),
      refreshScopes: ['planner'],
      extra: { taskId },
    };
  }

  if (actionType === 'delete_planner_task') {
    const taskId = String(params.taskId || '');
    const current = db
      .prepare('SELECT id, title, task_date FROM planner_tasks WHERE id = ? AND user_id = ?')
      .get(taskId, user.id) as { id: string; title: string; task_date: string } | undefined;
    if (!current) {
      throw new Error(localizedVoltText(lang, 'Planner task not found.', 'المهمة غير موجودة.', 'Tâche introuvable.'));
    }
    db.prepare('DELETE FROM planner_tasks WHERE id = ? AND user_id = ?').run(taskId, user.id);
    recomputePlannerDailyHistory(user.id, current.task_date);
    return {
      resultMessage: localizedVoltText(
        lang,
        `Deleted "${current.title}" from your planner.`,
        `تم حذف "${current.title}" من مخططك.`,
        `« ${current.title} » supprimé de votre planning.`,
      ),
      refreshScopes: ['planner'],
    };
  }

  if (actionType === 'create_study_plan') {
    if (role !== 'student') {
      throw new Error(
        localizedVoltText(
          lang,
          'Study plans are available for Student accounts only.',
          'الخطط الدراسية متاحة لحسابات الطلاب فقط.',
          "Les plans d'étude sont réservés aux comptes élèves.",
        ),
      );
    }

    const id = crypto.randomUUID();
    const title = safeStr(params.title, 80) || localizedVoltText(lang, 'My Study Plan', 'خطتي الدراسية', "Mon plan d'étude");
    const dailyStudyMinutes = Math.max(30, Math.min(720, Math.round(Number(params.dailyStudyMinutes) || 180)));
    const preferredStartTime = isValidTimeHHMM(params.preferredStartTime)
      ? params.preferredStartTime
      : '16:00';
    const startDate = isValidCalendarDateKey(params.startDate)
      ? params.startDate
      : new Date().toISOString().slice(0, 10);
    const rawEnd = isValidCalendarDateKey(params.endDate)
      ? params.endDate
      : addDays(startDate, 6);
    const unclampedEnd = rawEnd < startDate ? addDays(startDate, 6) : rawEnd;
    const endDate = diffDays(startDate, unclampedEnd) > 13 ? addDays(startDate, 13) : unclampedEnd;

    const includePersonalTasks = params.includePersonalTasks !== false;
    const includeClassroomTasks = params.includeClassroomTasks !== false;
    const personalTasks = Array.isArray(params.personalTasks)
      ? params.personalTasks
          .map((t) => safeStr(t, 140))
          .filter((t): t is string => Boolean(t))
          .slice(0, 30)
      : [];
    const selectedClassroomRefs = Array.isArray(params.selectedClassroomRefs)
      ? params.selectedClassroomRefs.map((x) => String(x)).filter(Boolean)
      : null;
    const commitmentsText = safeStr(params.commitmentsText, 500) || '';
    const availableDays = normalizeAvailableDays(params.availableDays);
    const blockedTimes = normalizeBlockedTimes(params.blockedTimes);

    let normalizedSubjects = normalizeStudyPlanSubjectsInput({
      subjects: params.subjects,
      subjectTopics: params.subjectTopics,
      topicsBySubject: params.topicsBySubject,
    });

    let scheduledItems: ScheduledStudyPlanItemPayload[] = Array.isArray(params.scheduledItems)
      ? (params.scheduledItems as ScheduledStudyPlanItemPayload[])
      : [];

    // Backwards compatibility for any pending card created before timetable previews were added
    if (scheduledItems.length === 0) {
      const tzRow = db
        .prepare('SELECT volt_tz_offset FROM users WHERE id = ?')
        .get(user.id) as { volt_tz_offset: number | null } | undefined;
      const tzOffsetMinutes = Number.isFinite(Number(tzRow?.volt_tz_offset))
        ? Math.max(-840, Math.min(840, Math.round(Number(tzRow?.volt_tz_offset))))
        : 0;
      const fallback = buildGeneratedScheduleForPlan({
        userId: user.id,
        tzOffsetMinutes,
        language: lang,
        startDate,
        endDate,
        preferredStartTime,
        dailyStudyMinutes,
        availableDays,
        subjects: normalizedSubjects,
        includePersonalTasks,
        personalTasks,
        includeClassroomTasks,
        selectedClassroomRefs,
        commitmentsText,
        blockedTimes,
      });
      if (!fallback.ok) {
        throw new Error(fallback.error);
      }
      normalizedSubjects = fallback.subjects;
      scheduledItems = fallback.scheduledItems;
    }

    if (scheduledItems.length === 0) {
      throw new Error(
        localizedVoltText(
          lang,
          'No study sessions could be generated for this plan. Nothing was saved.',
          'لم يتم إنشاء أي جلسات دراسية لهذه الخطة. لم يُحفظ أي شيء.',
          "Aucune séance n'a pu être générée pour ce plan. Rien n'a été enregistré.",
        ),
      );
    }

    // Re-check live conflicts & permissions immediately before committing inside the transaction
    const combinedBlocked = [
      ...blockedTimes,
      ...parseBlockedTimesFromCommitments(commitmentsText),
    ];
    const { busyByDate } = loadExistingBusyByDate(user.id, startDate, endDate, {
      blockedTimes: combinedBlocked,
      includeUnlinkedApprovedPlanItems: true,
    });
    const conflicts = findScheduleConflicts(scheduledItems, busyByDate);
    if (conflicts.length > 0) {
      throw new Error(
        localizedVoltText(
          lang,
          `Your schedule changed before confirmation (${conflicts[0]}). Please ask me to regenerate your study plan.`,
          `تغيّر جدولك قبل التأكيد (${conflicts[0]}). يرجى الطلب مني إعادة إنشاء الخطة.`,
          `Votre emploi du temps a changé avant confirmation (${conflicts[0]}). Demandez-moi de régénérer le plan.`,
        ),
      );
    }

    if (availableDays && availableDays.length > 0) {
      const allowedSet = new Set(availableDays);
      for (const item of scheduledItems) {
        if (!allowedSet.has(getWeekdayKey(item.taskDate))) {
          throw new Error(
            localizedVoltText(
              lang,
              'One of the scheduled sessions falls outside your selected study days. Please regenerate the plan.',
              'تقع إحدى الجلسات خارج أيام الدراسة المحددة. يرجى إعادة إنشاء الخطة.',
              'Une séance tombe en dehors de vos jours d’étude sélectionnés. Veuillez régénérer le plan.',
            ),
          );
        }
      }
    }

    const classroomMembershipStmt = db.prepare(
      'SELECT 1 FROM classroom_members WHERE classroom_id = ? AND user_id = ? LIMIT 1',
    );
    for (const item of scheduledItems) {
      if (item.classroomId && !classroomMembershipStmt.get(item.classroomId, user.id)) {
        throw new Error(
          localizedVoltText(
            lang,
            'You no longer have access to one of the classrooms in this study plan. Please regenerate it.',
            'لم يعد لديك وصول إلى أحد الصفوف في هذه الخطة الدراسية. يرجى إعادة إنشائها.',
            "Vous n'avez plus accès à une des classes de ce plan. Veuillez le régénérer.",
          ),
        );
      }
    }

    const timetableNotice = localizedVoltText(
      lang,
      'Created by AI Volt with a balanced 50/10 draft timetable. Review or edit any session here, then confirm to add it to your Daily Planner.',
      'تم إنشاؤها بواسطة AI Volt مع جدول مبدئي متوازن بنظام 50/10. يمكنك مراجعة أو تعديل أي جلسة هنا ثم تأكيد إضافتها إلى مخططك اليومي.',
      'Créé par AI Volt avec un emploi du temps équilibré 50/10. Vérifiez ou modifiez vos séances ici, puis confirmez pour les ajouter au planning.',
    );

    const uniqueDates = Array.from(new Set(scheduledItems.map((i) => i.taskDate))).sort();

    // Savepoint guarantees zero partial rows even though confirmAndExecuteVoltAction commits status='failed' on throw
    db.exec('SAVEPOINT volt_create_study_plan');
    try {
      db.prepare(
        `INSERT INTO study_plans (
           id, user_id, title, include_personal_tasks, include_classroom_tasks,
           daily_study_minutes, preferred_start_time, commitments_text,
           start_date, end_date, personal_tasks_json, status,
           timetable_source, timetable_notice, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', 'rule_based', ?, ?, ?)`,
      ).run(
        id,
        user.id,
        title,
        includePersonalTasks ? 1 : 0,
        includeClassroomTasks ? 1 : 0,
        dailyStudyMinutes,
        preferredStartTime,
        commitmentsText,
        startDate,
        endDate,
        JSON.stringify(personalTasks),
        timetableNotice,
        nowIso,
        nowIso,
      );

      const insSub = db.prepare(
        `INSERT INTO study_plan_subjects (id, plan_id, user_id, subject_name, is_custom, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      const insTopic = db.prepare(
        `INSERT INTO study_plan_topics (id, plan_id, subject_id, user_id, topic_name, is_completed, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
      );
      const insItem = db.prepare(
        `INSERT INTO study_plan_items (
           id, plan_id, user_id, subject_id, topic_id, subject_name, topic_name,
           title, notes, task_date, start_time, duration_minutes, break_minutes,
           source_kind, classroom_ref_id, classroom_id, is_required, status,
           planner_task_id, sort_order, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'suggested', NULL, ?, ?, ?)`,
      );

      const subjectIds: string[] = [];
      const topicIdsBySubject: string[][] = [];

      normalizedSubjects.forEach((sub, sIdx) => {
        const subId = crypto.randomUUID();
        subjectIds.push(subId);
        insSub.run(subId, id, user.id, sub.subjectName, sub.isCustom ? 1 : 0, sIdx, nowIso);
        const tIds: string[] = [];
        sub.topics.forEach((topicName, tIdx) => {
          const topicId = crypto.randomUUID();
          tIds.push(topicId);
          insTopic.run(topicId, id, subId, user.id, topicName, tIdx, nowIso);
        });
        topicIdsBySubject.push(tIds);
      });

      const validSourceKinds = new Set([
        'topic',
        'personal',
        'classroom_homework',
        'classroom_exam',
        'classroom_smartmark',
      ]);

      scheduledItems.forEach((item, idx) => {
        const subIdx =
          typeof item.subjectIndex === 'number' &&
          Number.isInteger(item.subjectIndex) &&
          item.subjectIndex >= 0 &&
          item.subjectIndex < subjectIds.length
            ? item.subjectIndex
            : null;
        const topicList = subIdx !== null ? topicIdsBySubject[subIdx] : null;
        const topicIdx =
          topicList &&
          typeof item.topicIndex === 'number' &&
          Number.isInteger(item.topicIndex) &&
          item.topicIndex >= 0 &&
          item.topicIndex < topicList.length
            ? item.topicIndex
            : null;

        const subjectId = subIdx !== null ? subjectIds[subIdx] : null;
        const topicId = topicList && topicIdx !== null ? topicList[topicIdx] : null;
        const sourceKind = validSourceKinds.has(item.sourceKind) ? item.sourceKind : 'personal';
        const durationMinutes = Math.max(10, Math.min(240, Math.round(item.durationMinutes)));
        const breakMinutes = Math.max(0, Math.min(60, Math.round(item.breakMinutes)));
        const safeTitle = safeStr(item.title, 140) || 'Study Session';
        const safeNotes = typeof item.notes === 'string' ? item.notes.trim().slice(0, 400) : '';
        const safeSubjectName = safeStr(item.subjectName, 60) || 'Personal Study';
        const safeTopicName = safeStr(item.topicName, 100);

        insItem.run(
          crypto.randomUUID(),
          id,
          user.id,
          subjectId,
          topicId,
          safeSubjectName,
          safeTopicName,
          safeTitle,
          safeNotes,
          item.taskDate,
          item.startTime,
          durationMinutes,
          breakMinutes,
          sourceKind,
          item.classroomRefId ?? null,
          item.classroomId ?? null,
          item.isRequired === false ? 0 : 1,
          idx,
          nowIso,
          nowIso,
        );
      });

      db.exec('RELEASE volt_create_study_plan');
    } catch (innerErr) {
      try {
        db.exec('ROLLBACK TO volt_create_study_plan');
        db.exec('RELEASE volt_create_study_plan');
      } catch {
        // outer catch handles rollback
      }
      throw innerErr;
    }

    return {
      resultMessage: localizedVoltText(
        lang,
        `Created study plan "${title}" with ${scheduledItems.length} scheduled sessions across ${uniqueDates.length} day${uniqueDates.length === 1 ? '' : 's'} (${(dailyStudyMinutes / 60).toFixed(1)}h/day). Open "Create My Study Plan" in your Planner to review or add them to your Daily Planner.`,
        `تم إنشاء الخطة الدراسية "${title}" مع ${scheduledItems.length} جلسة مجدولة عبر ${uniqueDates.length} أيام (${(dailyStudyMinutes / 60).toFixed(1)} ساعة/يوم). افتح "إنشاء خطتي الدراسية" في المخطط لمراجعتها أو إضافتها لمخططك اليومي.`,
        `Plan d'étude « ${title} » créé avec ${scheduledItems.length} séance${scheduledItems.length === 1 ? '' : 's'} sur ${uniqueDates.length} jour${uniqueDates.length === 1 ? '' : 's'} (${(dailyStudyMinutes / 60).toFixed(1)}h/jour). Ouvrez « Créer mon plan d'étude » dans le planning pour vérifier ou ajouter les séances.`,
      ),
      refreshScopes: ['planner', 'study_plan'],
      extra: { planId: id, itemCount: scheduledItems.length, affectedDates: uniqueDates },
    };
  }

  if (actionType === 'modify_study_plan') {
    const planId = String(params.planId || '');
    const plan = db
      .prepare('SELECT id, title, daily_study_minutes, preferred_start_time FROM study_plans WHERE id = ? AND user_id = ?')
      .get(planId, user.id) as
      | { id: string; title: string; daily_study_minutes: number; preferred_start_time: string }
      | undefined;
    if (!plan) {
      throw new Error(localizedVoltText(lang, 'Study plan not found.', 'الخطة الدراسية غير موجودة.', "Plan d'étude introuvable."));
    }

    const nextTitle = typeof params.title === 'string' ? params.title : plan.title;
    const nextMins =
      typeof params.dailyStudyMinutes === 'number'
        ? Math.max(30, Math.min(720, Math.round(params.dailyStudyMinutes)))
        : plan.daily_study_minutes;
    const nextStart =
      typeof params.preferredStartTime === 'string'
        ? params.preferredStartTime
        : plan.preferred_start_time;

    db.prepare(
      `UPDATE study_plans SET title = ?, daily_study_minutes = ?, preferred_start_time = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(nextTitle, nextMins, nextStart, nowIso, planId, user.id);

    if (typeof params.addSubject === 'string' && params.addSubject.trim()) {
      const subjectName = params.addSubject.trim().slice(0, 60);
      const exists = db
        .prepare('SELECT id FROM study_plan_subjects WHERE plan_id = ? AND LOWER(subject_name) = LOWER(?)')
        .get(planId, subjectName) as { id: string } | undefined;
      if (!exists) {
        const count = db
          .prepare('SELECT COUNT(*) AS c FROM study_plan_subjects WHERE plan_id = ?')
          .get(planId) as { c: number };
        db.prepare(
          `INSERT INTO study_plan_subjects (id, plan_id, user_id, subject_name, is_custom, sort_order, created_at)
           VALUES (?, ?, ?, ?, 1, ?, ?)`,
        ).run(crypto.randomUUID(), planId, user.id, subjectName, count.c, nowIso);
      }
    }

    if (typeof params.addTopic === 'string' && params.addTopic.trim()) {
      const topicName = params.addTopic.trim().slice(0, 80);
      let subjectRow: { id: string } | undefined;
      if (typeof params.topicSubject === 'string' && params.topicSubject.trim()) {
        subjectRow = db
          .prepare(
            'SELECT id FROM study_plan_subjects WHERE plan_id = ? AND LOWER(subject_name) = LOWER(?) LIMIT 1',
          )
          .get(planId, params.topicSubject.trim()) as { id: string } | undefined;
        if (!subjectRow) {
          const newSubId = crypto.randomUUID();
          db.prepare(
            `INSERT INTO study_plan_subjects (id, plan_id, user_id, subject_name, is_custom, sort_order, created_at)
             VALUES (?, ?, ?, ?, 1, 99, ?)`,
          ).run(newSubId, planId, user.id, params.topicSubject.trim().slice(0, 60), nowIso);
          subjectRow = { id: newSubId };
        }
      } else {
        subjectRow = db
          .prepare('SELECT id FROM study_plan_subjects WHERE plan_id = ? ORDER BY sort_order ASC LIMIT 1')
          .get(planId) as { id: string } | undefined;
      }
      if (!subjectRow) {
        const newSubId = crypto.randomUUID();
        db.prepare(
          `INSERT INTO study_plan_subjects (id, plan_id, user_id, subject_name, is_custom, sort_order, created_at)
           VALUES (?, ?, ?, 'General', 1, 0, ?)`,
        ).run(newSubId, planId, user.id, nowIso);
        subjectRow = { id: newSubId };
      }
      db.prepare(
        `INSERT INTO study_plan_topics (id, plan_id, subject_id, user_id, topic_name, is_completed, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, 0, 0, ?)`,
      ).run(crypto.randomUUID(), planId, subjectRow.id, user.id, topicName, nowIso);
    }

    if (typeof params.completeTopicId === 'string' && params.completeTopicId.trim()) {
      db.prepare(
        `UPDATE study_plan_topics SET is_completed = 1, completed_at = ?
         WHERE id = ? AND plan_id = ? AND user_id = ?`,
      ).run(nowIso, params.completeTopicId.trim(), planId, user.id);
    }

    return {
      resultMessage: localizedVoltText(
        lang,
        `Updated your study plan "${nextTitle}".`,
        `تم تحديث خطتك الدراسية "${nextTitle}".`,
        `Votre plan d'étude « ${nextTitle} » a été mis à jour.`,
      ),
      refreshScopes: ['planner', 'study_plan'],
    };
  }

  if (actionType === 'update_settings') {
    const current = getUserSettings(user.id, role);
    const saved = saveUserSettings(user.id, role, {
      plannerWeekStart:
        params.plannerWeekStart === 'sunday' || params.plannerWeekStart === 'monday'
          ? params.plannerWeekStart
          : current.plannerWeekStart,
      plannerRemindersEnabled:
        typeof params.plannerRemindersEnabled === 'boolean'
          ? params.plannerRemindersEnabled
          : current.plannerRemindersEnabled,
      plannerUpcomingTaskRemindersEnabled:
        typeof params.plannerUpcomingTaskRemindersEnabled === 'boolean'
          ? params.plannerUpcomingTaskRemindersEnabled
          : current.plannerUpcomingTaskRemindersEnabled,
      plannerDailyNotificationEnabled:
        typeof params.plannerDailyNotificationEnabled === 'boolean'
          ? params.plannerDailyNotificationEnabled
          : current.plannerDailyNotificationEnabled,
      plannerReminderHour:
        typeof params.plannerReminderHour === 'number'
          ? Math.max(0, Math.min(23, Math.round(params.plannerReminderHour)))
          : current.plannerReminderHour,
      plannerShowCompleted:
        typeof params.plannerShowCompleted === 'boolean'
          ? params.plannerShowCompleted
          : current.plannerShowCompleted,
      plannerCompactView:
        typeof params.plannerCompactView === 'boolean'
          ? params.plannerCompactView
          : current.plannerCompactView,
      focusSoundEnabled:
        typeof params.focusSoundEnabled === 'boolean'
          ? params.focusSoundEnabled
          : current.focusSoundEnabled,
      focusBreakRemindersEnabled:
        typeof params.focusBreakRemindersEnabled === 'boolean'
          ? params.focusBreakRemindersEnabled
          : current.focusBreakRemindersEnabled,
      focusVibrationEnabled:
        typeof params.focusVibrationEnabled === 'boolean'
          ? params.focusVibrationEnabled
          : current.focusVibrationEnabled,
      soundEnabled:
        typeof params.soundEnabled === 'boolean'
          ? params.soundEnabled
          : current.soundEnabled,
      soundUiEnabled:
        typeof params.soundUiEnabled === 'boolean'
          ? params.soundUiEnabled
          : current.soundUiEnabled,
      soundSummitEnabled:
        typeof params.soundSummitEnabled === 'boolean'
          ? params.soundSummitEnabled
          : current.soundSummitEnabled,
      soundVoltEnabled:
        typeof params.soundVoltEnabled === 'boolean'
          ? params.soundVoltEnabled
          : current.soundVoltEnabled,
      soundNotificationsEnabled:
        typeof params.soundNotificationsEnabled === 'boolean'
          ? params.soundNotificationsEnabled
          : current.soundNotificationsEnabled,
      soundVolume:
        typeof params.soundVolume === 'number'
          ? Math.max(0, Math.min(100, Math.round(params.soundVolume)))
          : current.soundVolume,
      pathLockAutoActivate: current.pathLockAutoActivate,
      themeMode:
        params.themeMode === 'dark' || params.themeMode === 'light' || params.themeMode === 'system'
          ? params.themeMode
          : current.themeMode,
      appearanceContrast:
        params.appearanceContrast === 'default' || params.appearanceContrast === 'high_contrast'
          ? params.appearanceContrast
          : current.appearanceContrast,
      appearanceDensity:
        params.appearanceDensity === 'comfortable' || params.appearanceDensity === 'compact'
          ? params.appearanceDensity
          : current.appearanceDensity,
      appearanceMotion:
        params.appearanceMotion === 'system' ||
        params.appearanceMotion === 'normal' ||
        params.appearanceMotion === 'reduce'
          ? params.appearanceMotion
          : current.appearanceMotion,
      language:
        params.language === 'en' || params.language === 'ar' || params.language === 'fr'
          ? params.language
          : current.language,
      rawRoleNotifPrefs: current.roleNotifPrefs,
    });

    const outLang = saved.language;
    return {
      resultMessage: localizedVoltText(
        outLang,
        'Your PATH settings have been updated.',
        'تم تحديث إعدادات PATH الخاصة بك.',
        'Vos paramètres PATH ont été mis à jour.',
      ),
      refreshScopes: ['settings'],
      extra: { settings: saved },
    };
  }

  if (actionType === 'update_notification_preferences') {
    const existing = db
      .prepare('SELECT * FROM notification_preferences WHERE user_id = ?')
      .get(user.id) as Record<string, unknown> | undefined;
    const academic = typeof params.academic === 'boolean' ? (params.academic ? 1 : 0) : Number(existing?.academic_enabled ?? 1);
    const classrooms = typeof params.classrooms === 'boolean' ? (params.classrooms ? 1 : 0) : Number(existing?.classrooms_enabled ?? 1);
    const friends = typeof params.friends === 'boolean' ? (params.friends ? 1 : 0) : Number(existing?.friends_enabled ?? 1);
    const challenges = typeof params.challenges === 'boolean' ? (params.challenges ? 1 : 0) : Number(existing?.challenges_enabled ?? 1);
    const planner = typeof params.planner === 'boolean' ? (params.planner ? 1 : 0) : Number(existing?.planner_enabled ?? 1);
    const pathLock = typeof params.pathLock === 'boolean' ? (params.pathLock ? 1 : 0) : Number(existing?.path_lock_enabled ?? 1);
    const inApp = typeof params.inAppEnabled === 'boolean' ? (params.inAppEnabled ? 1 : 0) : Number(existing?.in_app_enabled ?? 1);
    const push = typeof params.pushEnabled === 'boolean' ? (params.pushEnabled ? 1 : 0) : Number(existing?.push_enabled ?? 0);
    const quiet = typeof params.quietHoursEnabled === 'boolean' ? (params.quietHoursEnabled ? 1 : 0) : Number(existing?.quiet_hours_enabled ?? 0);
    const quietStart = typeof params.quietHoursStart === 'string' ? params.quietHoursStart : String(existing?.quiet_hours_start ?? '22:00');
    const quietEnd = typeof params.quietHoursEnd === 'string' ? params.quietHoursEnd : String(existing?.quiet_hours_end ?? '07:00');

    db.prepare(
      `INSERT INTO notification_preferences (
         user_id, academic_enabled, classrooms_enabled, friends_enabled, challenges_enabled,
         planner_enabled, path_lock_enabled, security_enabled, push_enabled, in_app_enabled,
         quiet_hours_enabled, quiet_hours_start, quiet_hours_end, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         academic_enabled = excluded.academic_enabled,
         classrooms_enabled = excluded.classrooms_enabled,
         friends_enabled = excluded.friends_enabled,
         challenges_enabled = excluded.challenges_enabled,
         planner_enabled = excluded.planner_enabled,
         path_lock_enabled = excluded.path_lock_enabled,
         push_enabled = excluded.push_enabled,
         in_app_enabled = excluded.in_app_enabled,
         quiet_hours_enabled = excluded.quiet_hours_enabled,
         quiet_hours_start = excluded.quiet_hours_start,
         quiet_hours_end = excluded.quiet_hours_end,
         updated_at = excluded.updated_at`,
    ).run(user.id, academic, classrooms, friends, challenges, planner, pathLock, push, inApp, quiet, quietStart, quietEnd, nowIso);

    return {
      resultMessage: localizedVoltText(
        lang,
        'Your notification preferences were saved.',
        'تم حفظ تفضيلات الإشعارات بنجاح.',
        'Vos préférences de notification ont été enregistrées.',
      ),
      refreshScopes: ['settings', 'notifications'],
    };
  }

  if (actionType === 'mark_notifications_read') {
    const info = db
      .prepare(
        `UPDATE notifications SET is_read = 1, read_at = ?
         WHERE user_id = ? AND is_read = 0`,
      )
      .run(nowIso, user.id);
    return {
      resultMessage: localizedVoltText(
        lang,
        `Marked ${Number(info.changes || 0)} notification(s) as read.`,
        `تم تحديد ${Number(info.changes || 0)} إشعار كمقروء.`,
        `${Number(info.changes || 0)} notification(s) marquée(s) comme lue(s).`,
      ),
      refreshScopes: ['notifications'],
    };
  }

  if (actionType === 'upload_classroom_file') {
    const classroomId = String(params.classroomId || '');
    const cls = db
      .prepare(
        `SELECT c.id, c.name, c.allow_student_attachments, cm.role AS member_role
         FROM classroom_members cm
         JOIN classrooms c ON c.id = cm.classroom_id
         WHERE cm.classroom_id = ? AND cm.user_id = ?`,
      )
      .get(classroomId, user.id) as
      | { id: string; name: string; allow_student_attachments: number; member_role: string }
      | undefined;

    if (!cls) {
      throw new Error(localizedVoltText(lang, 'You no longer have access to this classroom.', 'لم يعد لديك وصول إلى هذا الصف.', "Vous n'avez plus accès à cette classe."));
    }
    if (cls.member_role === 'student' && cls.allow_student_attachments !== 1) {
      throw new Error(localizedVoltText(lang, 'Student uploads are disabled in this classroom.', 'رفع الملفات للطلاب معطل في هذا الصف.', 'Les imports élèves sont désactivés.'));
    }

    const buffer = readStagedVoltAttachment(row.attachment_storage_key);
    if (!buffer || !row.attachment_name || !row.attachment_mime) {
      throw new Error(localizedVoltText(lang, 'Staged upload file is missing or expired.', 'الملف المرفق مفقود أو منتهي الصلاحية.', 'Le fichier en attente est manquant ou expiré.'));
    }
    if (!CLASSROOM_STORAGE_MIMES.has(row.attachment_mime) || buffer.length > 600_000) {
      throw new Error(localizedVoltText(lang, 'Attachment is incompatible with classroom stream limits.', 'المرفق لا يتوافق مع حدود بث الصف.', 'Le fichier dépasse les limites du flux de classe.'));
    }

    const messageId = crypto.randomUUID();
    const msgBody = String(params.message || row.attachment_name).slice(0, 1000);
    const isAnnouncement = cls.member_role === 'teacher' && Boolean(params.isAnnouncement) ? 1 : 0;
    const dataUrl = `data:${row.attachment_mime};base64,${buffer.toString('base64')}`;

    db.prepare(
      `INSERT INTO classroom_messages (id, classroom_id, sender_id, body, is_announcement, is_pinned, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`,
    ).run(messageId, cls.id, user.id, msgBody, isAnnouncement, nowIso);

    db.prepare(
      `INSERT INTO storage_attachments (id, owner_id, scope_type, scope_id, filename, mime_type, size_bytes, data_url, created_at)
       VALUES (?, ?, 'classroom_message', ?, ?, ?, ?, ?, ?)`,
    ).run(crypto.randomUUID(), user.id, messageId, row.attachment_name, row.attachment_mime, buffer.length, dataUrl, nowIso);

    db.prepare('UPDATE classrooms SET updated_at = ? WHERE id = ?').run(nowIso, cls.id);

    return {
      resultMessage: localizedVoltText(
        lang,
        `Uploaded "${row.attachment_name}" to ${cls.name}.`,
        `تم رفع "${row.attachment_name}" إلى ${cls.name}.`,
        `« ${row.attachment_name} » importé dans ${cls.name}.`,
      ),
      refreshScopes: ['classrooms'],
      extra: { classroomId: cls.id, messageId },
    };
  }

  if (actionType === 'upload_smartmark_file') {
    if (role !== 'teacher') {
      throw new Error(localizedVoltText(lang, 'Only teachers can upload to SmartMark.', 'المعلمون فقط يمكنهم الرفع إلى SmartMark.', 'Réservé aux enseignants.'));
    }
    const assignmentId = String(params.assignmentId || '');
    const assignment = db
      .prepare(
        `SELECT sa.id, sa.title, sa.classroom_id
         FROM smartmark_assignments sa
         JOIN classroom_members cm ON cm.classroom_id = sa.classroom_id AND cm.user_id = ? AND cm.role = 'teacher'
         WHERE sa.id = ?`,
      )
      .get(user.id, assignmentId) as { id: string; title: string; classroom_id: string } | undefined;

    if (!assignment) {
      throw new Error(localizedVoltText(lang, 'SmartMark assignment not found or not authorized.', 'مهمة SmartMark غير موجودة أو غير مصرح بها.', 'Devoir SmartMark introuvable ou non autorisé.'));
    }

    const buffer = readStagedVoltAttachment(row.attachment_storage_key);
    if (!buffer || !row.attachment_name || !row.attachment_mime) {
      throw new Error(localizedVoltText(lang, 'Staged upload file is missing or expired.', 'الملف المرفق مفقود أو منتهي الصلاحية.', 'Le fichier en attente est manquant ou expiré.'));
    }

    const storageKey = saveSmartMarkBuffer(buffer, row.attachment_name);
    const fileId = crypto.randomUUID();
    const purpose = String(params.purpose || 'question_paper');

    db.prepare(
      `INSERT INTO smartmark_files (
         id, assignment_id, uploader_id, purpose, original_name, mime_type,
         size_bytes, storage_key, submission_id, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    ).run(fileId, assignment.id, user.id, purpose, row.attachment_name, row.attachment_mime, buffer.length, storageKey, nowIso);

    db.prepare('UPDATE smartmark_assignments SET updated_at = ? WHERE id = ?').run(nowIso, assignment.id);

    return {
      resultMessage: localizedVoltText(
        lang,
        `Uploaded "${row.attachment_name}" to SmartMark assignment "${assignment.title}".`,
        `تم رفع "${row.attachment_name}" إلى مهمة SmartMark "${assignment.title}".`,
        `« ${row.attachment_name} » importé dans le devoir SmartMark « ${assignment.title} ».`,
      ),
      refreshScopes: ['classrooms', 'smartmark'],
      extra: { assignmentId: assignment.id, fileId },
    };
  }

  if (actionType === 'create_classroom_announcement') {
    const classroomId = String(params.classroomId || '');
    const cls = db
      .prepare(
        `SELECT c.id, c.name FROM classroom_members cm
         JOIN classrooms c ON c.id = cm.classroom_id
         WHERE cm.classroom_id = ? AND cm.user_id = ? AND cm.role = 'teacher'`,
      )
      .get(classroomId, user.id) as { id: string; name: string } | undefined;
    if (!cls) {
      throw new Error(localizedVoltText(lang, 'You are not a teacher in this classroom.', 'لست معلمًا في هذا الصف.', "Vous n'êtes pas enseignant dans cette classe."));
    }
    const body = String(params.body || '').trim();
    const msgId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO classroom_messages (id, classroom_id, sender_id, body, is_announcement, is_pinned, created_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`,
    ).run(msgId, cls.id, user.id, body, params.isPinned ? 1 : 0, nowIso);
    db.prepare('UPDATE classrooms SET updated_at = ? WHERE id = ?').run(nowIso, cls.id);

    const students = getClassroomStudentIds(cls.id);
    for (const studentId of students) {
      createNotification({
        userId: studentId,
        category: 'classrooms',
        title: `New announcement in ${cls.name}`,
        message: body.slice(0, 140),
        refType: 'classroom_message',
        refId: msgId,
        classroomId: cls.id,
        targetScreen: 'classrooms',
      });
    }

    return {
      resultMessage: localizedVoltText(
        lang,
        `Posted announcement to ${cls.name}.`,
        `تم نشر الإعلان في ${cls.name}.`,
        `Annonce publiée dans ${cls.name}.`,
      ),
      refreshScopes: ['classrooms'],
    };
  }

  if (actionType === 'create_homework_assignment') {
    const classroomId = String(params.classroomId || '');
    const cls = db
      .prepare(
        `SELECT c.id, c.name FROM classroom_members cm
         JOIN classrooms c ON c.id = cm.classroom_id
         WHERE cm.classroom_id = ? AND cm.user_id = ? AND cm.role = 'teacher'`,
      )
      .get(classroomId, user.id) as { id: string; name: string } | undefined;
    if (!cls) {
      throw new Error(localizedVoltText(lang, 'You are not a teacher in this classroom.', 'لست معلمًا في هذا الصف.', "Vous n'êtes pas enseignant dans cette classe."));
    }
    const hwId = crypto.randomUUID();
    const title = String(params.title || '').trim();
    const instructions = String(params.instructions || title).trim();
    const maxMarks = typeof params.maxMarks === 'number' ? params.maxMarks : null;
    const dueAt = typeof params.dueAt === 'string' ? params.dueAt : null;

    db.prepare(
      `INSERT INTO homework_assignments (id, classroom_id, created_by, title, instructions, max_marks, due_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(hwId, cls.id, user.id, title, instructions, maxMarks, dueAt, nowIso, nowIso);
    db.prepare('UPDATE classrooms SET updated_at = ? WHERE id = ?').run(nowIso, cls.id);

    const students = getClassroomStudentIds(cls.id);
    for (const studentId of students) {
      createNotification({
        userId: studentId,
        category: 'academic',
        title: `New homework in ${cls.name}`,
        message: title.slice(0, 140),
        refType: 'homework_assignment',
        refId: hwId,
        classroomId: cls.id,
        targetScreen: 'classrooms',
      });
    }

    return {
      resultMessage: localizedVoltText(
        lang,
        `Created homework "${title}" in ${cls.name}.`,
        `تم إنشاء الواجب "${title}" في ${cls.name}.`,
        `Devoir « ${title} » créé dans ${cls.name}.`,
      ),
      refreshScopes: ['classrooms'],
      extra: { homeworkId: hwId },
    };
  }

  if (actionType === 'update_classroom_info') {
    const classroomId = String(params.classroomId || '');
    const cls = db
      .prepare(
        `SELECT c.* FROM classroom_members cm
         JOIN classrooms c ON c.id = cm.classroom_id
         WHERE cm.classroom_id = ? AND cm.user_id = ? AND cm.role = 'teacher'`,
      )
      .get(classroomId, user.id) as
      | {
          id: string;
          name: string;
          subject: string | null;
          description: string | null;
          allow_student_messages: number;
          allow_student_attachments: number;
        }
      | undefined;
    if (!cls) {
      throw new Error(localizedVoltText(lang, 'You are not a teacher in this classroom.', 'لست معلمًا في هذا الصف.', "Vous n'êtes pas enseignant dans cette classe."));
    }

    const nextName = typeof params.name === 'string' ? params.name : cls.name;
    const nextSubject = params.subject !== undefined ? (params.subject as string | null) : cls.subject;
    const nextDesc =
      params.description !== undefined ? (params.description as string | null) : cls.description;
    const nextAllowMsg =
      typeof params.allowStudentMessages === 'boolean'
        ? params.allowStudentMessages
          ? 1
          : 0
        : cls.allow_student_messages;
    const nextAllowAtt =
      typeof params.allowStudentAttachments === 'boolean'
        ? params.allowStudentAttachments
          ? 1
          : 0
        : cls.allow_student_attachments;

    db.prepare(
      `UPDATE classrooms
       SET name = ?, subject = ?, description = ?, allow_student_messages = ?, allow_student_attachments = ?, updated_at = ?
       WHERE id = ?`,
    ).run(nextName, nextSubject, nextDesc, nextAllowMsg, nextAllowAtt, nowIso, cls.id);

    return {
      resultMessage: localizedVoltText(
        lang,
        `Updated classroom "${nextName}".`,
        `تم تحديث الصف "${nextName}".`,
        `Classe « ${nextName} » mise à jour.`,
      ),
      refreshScopes: ['classrooms'],
    };
  }

  throw new Error('Unsupported action type.');
}

export function confirmAndExecuteVoltAction(params: {
  user: UserRecord;
  role: UserType;
  actionId: string;
  language: AppLanguage;
  tz: EffectiveTimezone;
}):
  | {
      ok: true;
      action: VoltActionRecord;
      quota: VoltActionQuotaSnapshot;
      refreshScopes: string[];
      extra?: Record<string, unknown>;
    }
  | {
      ok: false;
      status: number;
      error: string;
      limitReached?: boolean;
      action?: VoltActionRecord;
      quota: VoltActionQuotaSnapshot;
    } {
  const { user, role, actionId, language, tz } = params;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  db.exec('BEGIN IMMEDIATE');
  let stagedKeyToClean: string | null = null;
  try {
    const row = db
      .prepare('SELECT * FROM volt_pending_actions WHERE id = ? AND user_id = ?')
      .get(actionId, user.id) as unknown as PendingActionDbRow | undefined;

    if (!row) {
      db.exec('ROLLBACK');
      return {
        ok: false,
        status: 404,
        error: localizedVoltText(language, 'Action not found.', 'الإجراء غير موجود.', 'Action introuvable.'),
        quota: getVoltActionQuota(user.id, tz, nowMs),
      };
    }

    if (row.status !== 'pending') {
      db.exec('ROLLBACK');
      return {
        ok: false,
        status: 409,
        error: localizedVoltText(
          language,
          'This action has already been handled.',
          'تمت معالجة هذا الإجراء بالفعل.',
          'Cette action a déjà été traitée.',
        ),
        action: mapPendingActionRow(row),
        quota: getVoltActionQuota(user.id, tz, nowMs),
      };
    }

    if (Date.parse(row.expires_at) < nowMs) {
      stagedKeyToClean = row.attachment_storage_key;
      db.prepare(
        `UPDATE volt_pending_actions SET status = 'expired', result_message = ?, attachment_storage_key = NULL, updated_at = ?
         WHERE id = ? AND user_id = ?`,
      ).run(
        localizedVoltText(language, 'Action expired before confirmation.', 'انتهت صلاحية الإجراء قبل التأكيد.', "L'action a expiré avant confirmation."),
        nowIso,
        actionId,
        user.id,
      );
      db.exec('COMMIT');
      deleteStagedVoltAttachment(stagedKeyToClean);
      const expiredRow = db
        .prepare('SELECT * FROM volt_pending_actions WHERE id = ?')
        .get(actionId) as unknown as PendingActionDbRow;
      return {
        ok: false,
        status: 410,
        error: localizedVoltText(
          language,
          'This action confirmation expired. No credit was used — please ask again.',
          'انتهت صلاحية هذا التأكيد. لم يُخصم أي رصيد — يرجى الطلب مرة أخرى.',
          "Cette confirmation a expiré. Aucun crédit n'a été utilisé.",
        ),
        action: mapPendingActionRow(expiredRow),
        quota: getVoltActionQuota(user.id, tz, nowMs),
      };
    }

    const quota = getVoltActionQuota(user.id, tz, nowMs);
    if (quota.limitReached) {
      db.exec('ROLLBACK');
      return {
        ok: false,
        status: 429,
        limitReached: true,
        error: localizedVoltText(
          language,
          'You have used all 10 AI Volt actions for today. Your quota resets at midnight! You can still ask questions and get explanations freely in this chat.',
          'لقد استخدمت جميع إجراءات AI Volt العشرة لهذا اليوم. يتجدد الرصيد عند منتصف الليل! لا يزال بإمكانك طرح الأسئلة والحصول على الشروحات بحرية في هذه المحادثة.',
          'Vous avez utilisé vos 10 actions AI Volt pour aujourd’hui. Renouvellement à minuit ! Vous pouvez toujours poser des questions et obtenir des explications librement.',
        ),
        action: mapPendingActionRow(row),
        quota,
      };
    }

    const allowedRoles = new Set(getAvailableActionsForRole(role));
    if (!allowedRoles.has(row.action_type as VoltActionType)) {
      db.prepare(
        `UPDATE volt_pending_actions SET status = 'failed', result_message = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
      ).run(
        localizedVoltText(language, 'Permission denied for your account role.', 'تم رفض الصلاحية لدور حسابك.', 'Permission refusée pour votre rôle.'),
        nowIso,
        actionId,
        user.id,
      );
      db.exec('COMMIT');
      const deniedRow = db
        .prepare('SELECT * FROM volt_pending_actions WHERE id = ?')
        .get(actionId) as unknown as PendingActionDbRow;
      return {
        ok: false,
        status: 403,
        error: deniedRow.result_message || 'Permission denied.',
        action: mapPendingActionRow(deniedRow),
        quota: getVoltActionQuota(user.id, tz, nowMs),
      };
    }

    let storedParams: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(row.payload_json) as { params?: Record<string, unknown> };
      storedParams = parsed?.params ?? {};
    } catch {
      storedParams = {};
    }

    stagedKeyToClean = row.attachment_storage_key;
    let execResult: { resultMessage: string; refreshScopes: string[]; extra?: Record<string, unknown> };
    try {
      execResult = executeActionOperation(user, role, row, storedParams, language);
    } catch (opErr) {
      const errMsg =
        opErr instanceof Error && opErr.message
          ? opErr.message
          : localizedVoltText(
              language,
              'Action failed. No credit was used.',
              'فشل تنفيذ الإجراء. لم يُخصم أي رصيد.',
              "L'action a échoué. Aucun crédit n'a été utilisé.",
            );
      db.prepare(
        `UPDATE volt_pending_actions SET status = 'failed', result_message = ?, attachment_storage_key = NULL, updated_at = ?
         WHERE id = ? AND user_id = ?`,
      ).run(errMsg, nowIso, actionId, user.id);
      db.exec('COMMIT');
      deleteStagedVoltAttachment(stagedKeyToClean);
      const failedRow = db
        .prepare('SELECT * FROM volt_pending_actions WHERE id = ?')
        .get(actionId) as unknown as PendingActionDbRow;
      return {
        ok: false,
        status: 400,
        error: errMsg,
        action: mapPendingActionRow(failedRow),
        quota: getVoltActionQuota(user.id, tz, nowMs),
      };
    }

    // ONLY deduct 1 daily action credit after real execution succeeded!
    db.prepare(
      `INSERT INTO volt_action_usage (id, user_id, action_id, local_date_key, tz_offset_minutes, tz_name, created_at, created_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      crypto.randomUUID(),
      user.id,
      actionId,
      quota.localDateKey,
      tz.tzOffsetMinutes,
      tz.tzName,
      nowIso,
      nowMs,
    );

    db.prepare(
      `UPDATE volt_pending_actions
       SET status = 'executed', result_message = ?, result_json = ?, attachment_storage_key = NULL, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(
      execResult.resultMessage,
      JSON.stringify({ refreshScopes: execResult.refreshScopes }),
      nowIso,
      actionId,
      user.id,
    );

    db.exec('COMMIT');
    deleteStagedVoltAttachment(stagedKeyToClean);

    const updatedRow = db
      .prepare('SELECT * FROM volt_pending_actions WHERE id = ?')
      .get(actionId) as unknown as PendingActionDbRow;

    return {
      ok: true,
      action: mapPendingActionRow(updatedRow),
      quota: getVoltActionQuota(user.id, tz, nowMs),
      refreshScopes: execResult.refreshScopes,
      extra: execResult.extra,
    };
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    const errMsg =
      err instanceof Error && err.message
        ? err.message
        : localizedVoltText(language, 'Database error while executing action.', 'خطأ في قاعدة البيانات أثناء التنفيذ.', "Erreur lors de l'exécution.");
    return {
      ok: false,
      status: 500,
      error: errMsg,
      quota: getVoltActionQuota(user.id, tz, nowMs),
    };
  }
}
