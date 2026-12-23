import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  parseStoredDiscoverySource,
  parseStoredGoals,
  parseStoredPermissionStatus,
  parseStoredStep,
} from './personalization.ts';
import type {
  DiscoverySourceId,
  PersonalGoalId,
  PersonalizationStep,
  ScreenTimePermissionStatus,
} from './personalization.ts';

export type ProfileVisibility = 'everyone' | 'friends' | 'private';
export type FriendRequestPrivacy = 'everyone' | 'nobody';
export type UserType = 'student' | 'teacher' | 'parent';

export interface UserRecord {
  id: string;
  username: string;
  username_lower: string;
  display_name: string | null;
  avatar_url: string | null;
  password_hash: string;
  password_salt: string;
  recovery_email: string | null;
  recovery_email_lower: string | null;
  user_type: UserType | null;
  personal_goals_json: string | null;
  discovery_source: string | null;
  estimated_screen_time_minutes: number | null;
  actual_screen_time_minutes: number | null;
  screen_time_period: string | null;
  screen_time_permission_status: string | null;
  personalization_step: string | null;
  search_visible: number;
  global_leaderboard_visible: number;
  profile_visibility: string | null;
  friend_request_privacy: string | null;
  score: number | null;
  last_active_at?: string | null;
  presence_offline_at?: string | null;
  volt_timezone?: string | null;
  volt_tz_offset?: number | null;
  volt_tz_updated_at?: string | null;
  created_at: string;
}

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  hasRecoveryEmail: boolean;
  userType: UserType | null;
  personalGoals: PersonalGoalId[];
  discoverySource: DiscoverySourceId | null;
  estimatedScreenTimeMinutes: number | null;
  actualScreenTimeMinutes: number | null;
  screenTimePeriod: string | null;
  screenTimePermissionStatus: ScreenTimePermissionStatus;
  personalizationStep: PersonalizationStep;
  searchVisible: boolean;
  globalLeaderboardVisible: boolean;
  profileVisibility: ProfileVisibility;
  friendRequestPrivacy: FriendRequestPrivacy;
  score: number | null;
  language: 'en' | 'ar' | 'fr' | null;
  createdAt: string;
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'path.sqlite');
export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    username_lower TEXT NOT NULL UNIQUE,
    display_name TEXT,
    avatar_url TEXT,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    recovery_email TEXT,
    recovery_email_lower TEXT,
    user_type TEXT CHECK (user_type IN ('student', 'teacher', 'parent')),
    personal_goals_json TEXT,
    discovery_source TEXT,
    estimated_screen_time_minutes INTEGER CHECK (estimated_screen_time_minutes IS NULL OR (estimated_screen_time_minutes >= 0 AND estimated_screen_time_minutes <= 1440)),
    actual_screen_time_minutes INTEGER CHECK (actual_screen_time_minutes IS NULL OR (actual_screen_time_minutes >= 0 AND actual_screen_time_minutes <= 1440)),
    screen_time_period TEXT,
    screen_time_permission_status TEXT DEFAULT 'not_requested',
    personalization_step TEXT DEFAULT 'language',
    search_visible INTEGER NOT NULL DEFAULT 1,
    global_leaderboard_visible INTEGER NOT NULL DEFAULT 0,
    score INTEGER DEFAULT NULL,
    created_at TEXT NOT NULL,
    profile_visibility TEXT NOT NULL DEFAULT 'everyone',
    friend_request_privacy TEXT NOT NULL DEFAULT 'everyone'
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    user_agent TEXT,
    last_active_at TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS mobile_auth_sessions (
    id TEXT PRIMARY KEY,
    family_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    access_token_hash TEXT NOT NULL UNIQUE,
    refresh_token_hash TEXT NOT NULL UNIQUE,
    access_expires_at TEXT NOT NULL,
    refresh_expires_at TEXT NOT NULL,
    family_expires_at TEXT NOT NULL,
    replaced_by_id TEXT,
    revoked_at TEXT,
    revoke_reason TEXT,
    device_label TEXT,
    user_agent TEXT,
    created_at TEXT NOT NULL,
    last_active_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_mobile_auth_sessions_user ON mobile_auth_sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_mobile_auth_sessions_family ON mobile_auth_sessions(family_id);

  CREATE TABLE IF NOT EXISTS password_resets (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS blocked_users (
    blocker_id TEXT NOT NULL,
    blocked_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id),
    CHECK (blocker_id != blocked_id),
    FOREIGN KEY (blocker_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (blocked_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS friendships (
    id TEXT PRIMARY KEY,
    requester_id TEXT NOT NULL,
    recipient_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'accepted')),
    created_at TEXT NOT NULL,
    responded_at TEXT,
    UNIQUE (requester_id, recipient_id),
    CHECK (requester_id != recipient_id),
    FOREIGN KEY (requester_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (recipient_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    avatar_url TEXT,
    avatar_style TEXT NOT NULL DEFAULT 'gold',
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS group_members (
    group_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
    joined_at TEXT NOT NULL,
    PRIMARY KEY (group_id, user_id),
    FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS group_invitations (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL,
    code TEXT NOT NULL UNIQUE,
    token TEXT NOT NULL UNIQUE,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT,
    revoked_at TEXT,
    FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS classrooms (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    subject TEXT,
    description TEXT,
    avatar_url TEXT,
    avatar_style TEXT NOT NULL DEFAULT 'gold',
    created_by TEXT NOT NULL,
    allow_student_messages INTEGER NOT NULL DEFAULT 1,
    allow_student_attachments INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS classroom_members (
    classroom_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('teacher', 'student')),
    last_read_at TEXT,
    joined_at TEXT NOT NULL,
    PRIMARY KEY (classroom_id, user_id),
    FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS classroom_invitations (
    id TEXT PRIMARY KEY,
    classroom_id TEXT NOT NULL,
    code TEXT NOT NULL UNIQUE,
    token TEXT NOT NULL UNIQUE,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT,
    revoked_at TEXT,
    FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS classroom_messages (
    id TEXT PRIMARY KEY,
    classroom_id TEXT NOT NULL,
    sender_id TEXT NOT NULL,
    body TEXT NOT NULL,
    is_announcement INTEGER NOT NULL DEFAULT 0,
    is_pinned INTEGER NOT NULL DEFAULT 0,
    reply_to_id TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE,
    FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (reply_to_id) REFERENCES classroom_messages(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS homework_assignments (
    id TEXT PRIMARY KEY,
    classroom_id TEXT NOT NULL,
    created_by TEXT NOT NULL,
    title TEXT NOT NULL,
    instructions TEXT NOT NULL,
    max_marks REAL,
    due_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS homework_submissions (
    id TEXT PRIMARY KEY,
    assignment_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    answer_text TEXT,
    status TEXT NOT NULL CHECK (status IN ('in_progress', 'submitted', 'under_review', 'marked')),
    marks_awarded REAL,
    feedback TEXT,
    submitted_at TEXT,
    graded_at TEXT,
    returned_at TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE (assignment_id, student_id),
    FOREIGN KEY (assignment_id) REFERENCES homework_assignments(id) ON DELETE CASCADE,
    FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS exams (
    id TEXT PRIMARY KEY,
    classroom_id TEXT NOT NULL,
    created_by TEXT NOT NULL,
    title TEXT NOT NULL,
    subject TEXT,
    instructions TEXT,
    total_marks REAL NOT NULL DEFAULT 0,
    starts_at TEXT,
    ends_at TEXT,
    time_limit_minutes INTEGER,
    results_released INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS exam_questions (
    id TEXT PRIMARY KEY,
    exam_id TEXT NOT NULL,
    order_index INTEGER NOT NULL,
    question_type TEXT NOT NULL CHECK (question_type IN ('multiple_choice', 'true_false', 'short_answer', 'written')),
    prompt TEXT NOT NULL,
    options_json TEXT,
    correct_answer TEXT,
    marks REAL NOT NULL DEFAULT 1,
    FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS exam_submissions (
    id TEXT PRIMARY KEY,
    exam_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    answers_json TEXT NOT NULL,
    question_marks_json TEXT,
    auto_marks REAL,
    manual_marks REAL,
    total_marks_awarded REAL,
    feedback TEXT,
    status TEXT NOT NULL CHECK (status IN ('submitted', 'graded')),
    submitted_at TEXT NOT NULL,
    graded_at TEXT,
    UNIQUE (exam_id, student_id),
    FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE,
    FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS storage_attachments (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    scope_type TEXT NOT NULL CHECK (scope_type IN ('classroom_message', 'homework_assignment', 'homework_submission')),
    scope_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp', 'application/pdf', 'text/plain')),
    size_bytes INTEGER NOT NULL,
    data_url TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS challenge_templates (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    duration_days INTEGER NOT NULL,
    category TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS challenges (
    id TEXT PRIMARY KEY,
    template_id TEXT NOT NULL,
    created_by TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'completed', 'cancelled')),
    started_at TEXT,
    completed_at TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (template_id) REFERENCES challenge_templates(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS challenge_participants (
    challenge_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    invite_status TEXT NOT NULL CHECK (invite_status IN ('accepted', 'invited', 'declined')),
    completed INTEGER NOT NULL DEFAULT 0,
    completed_at TEXT,
    joined_at TEXT NOT NULL,
    PRIMARY KEY (challenge_id, user_id),
    FOREIGN KEY (challenge_id) REFERENCES challenges(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS planner_challenges (
    id TEXT PRIMARY KEY,
    initiator_id TEXT NOT NULL,
    format TEXT NOT NULL CHECK (format IN ('1v1', '1v1v1', '1v1v1v1')),
    duration_days INTEGER NOT NULL CHECK (duration_days >= 1 AND duration_days <= 365),
    status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'completed', 'cancelled')),
    started_at TEXT,
    ends_at TEXT,
    completed_at TEXT,
    winner_user_id TEXT,
    is_tie INTEGER NOT NULL DEFAULT 0,
    final_rankings_json TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (initiator_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (winner_user_id) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS planner_challenge_participants (
    challenge_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    invite_status TEXT NOT NULL CHECK (invite_status IN ('accepted', 'invited', 'declined')),
    completion_percent REAL,
    consistency_percent REAL,
    days_evaluated INTEGER NOT NULL DEFAULT 0,
    rank INTEGER,
    is_winner INTEGER NOT NULL DEFAULT 0,
    responded_at TEXT,
    joined_at TEXT NOT NULL,
    PRIMARY KEY (challenge_id, user_id),
    FOREIGN KEY (challenge_id) REFERENCES planner_challenges(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS challenge_daily_progress (
    challenge_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    progress_date TEXT NOT NULL,
    completion_percent REAL NOT NULL,
    consistency_on_schedule INTEGER,
    evaluated_at TEXT NOT NULL,
    PRIMARY KEY (challenge_id, user_id, progress_date),
    FOREIGN KEY (challenge_id) REFERENCES planner_challenges(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS planner_tasks (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    task_date TEXT NOT NULL,
    title TEXT NOT NULL,
    notes TEXT,
    category TEXT NOT NULL CHECK (category IN ('study', 'homework', 'exam', 'goal', 'break', 'personal')),
    start_time TEXT,
    duration_minutes INTEGER CHECK (duration_minutes IS NULL OR (duration_minutes >= 1 AND duration_minutes <= 720)),
    is_required INTEGER NOT NULL DEFAULT 1,
    is_completed INTEGER NOT NULL DEFAULT 0,
    completed_at TEXT,
    source_type TEXT NOT NULL DEFAULT 'personal' CHECK (source_type IN ('personal', 'classroom_homework', 'classroom_exam', 'classroom_announcement', 'smart_suggestion')),
    source_id TEXT,
    classroom_id TEXT,
    goal_id TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS planner_daily_history (
    user_id TEXT NOT NULL,
    task_date TEXT NOT NULL,
    required_total INTEGER NOT NULL DEFAULT 0,
    required_completed INTEGER NOT NULL DEFAULT 0,
    optional_total INTEGER NOT NULL DEFAULT 0,
    optional_completed INTEGER NOT NULL DEFAULT 0,
    charge_percent INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, task_date),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS planner_dismissed_suggestions (
    user_id TEXT NOT NULL,
    suggestion_key TEXT NOT NULL,
    dismissed_at TEXT NOT NULL,
    PRIMARY KEY (user_id, suggestion_key),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS planner_freedom_rewards (
    user_id TEXT NOT NULL,
    reward_date TEXT NOT NULL,
    activated_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    tz_offset_minutes INTEGER NOT NULL DEFAULT 0,
    required_completed INTEGER NOT NULL,
    required_total INTEGER NOT NULL,
    PRIMARY KEY (user_id, reward_date),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS notification_preferences (
    user_id TEXT PRIMARY KEY,
    academic_enabled INTEGER NOT NULL DEFAULT 1,
    classrooms_enabled INTEGER NOT NULL DEFAULT 1,
    friends_enabled INTEGER NOT NULL DEFAULT 1,
    challenges_enabled INTEGER NOT NULL DEFAULT 1,
    planner_enabled INTEGER NOT NULL DEFAULT 1,
    path_lock_enabled INTEGER NOT NULL DEFAULT 1,
    security_enabled INTEGER NOT NULL DEFAULT 1,
    push_enabled INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    in_app_enabled INTEGER NOT NULL DEFAULT 1,
    quiet_hours_enabled INTEGER NOT NULL DEFAULT 0,
    quiet_hours_start TEXT NOT NULL DEFAULT '22:00',
    quiet_hours_end TEXT NOT NULL DEFAULT '07:00',
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN (
      'academic', 'classrooms', 'friends', 'challenges', 'planner', 'path_lock', 'security'
    )),
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    is_read INTEGER NOT NULL DEFAULT 0,
    read_at TEXT,
    dedupe_key TEXT,
    ref_type TEXT,
    ref_id TEXT,
    classroom_id TEXT,
    target_screen TEXT,
    target_section TEXT,
    target_subtab TEXT,
    target_item_id TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS push_device_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    platform TEXT NOT NULL CHECK (platform IN ('web', 'android', 'ios')),
    provider TEXT NOT NULL CHECK (provider IN ('webpush', 'fcm', 'apns')),
    token TEXT NOT NULL,
    endpoint TEXT,
    p256dh TEXT,
    auth_secret TEXT,
    device_label TEXT,
    created_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL,
    UNIQUE (user_id, token),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS user_settings (
    user_id TEXT PRIMARY KEY,
    planner_week_start TEXT NOT NULL DEFAULT 'monday' CHECK (planner_week_start IN ('monday', 'sunday')),
    planner_reminders_enabled INTEGER NOT NULL DEFAULT 1,
    planner_daily_notification_enabled INTEGER NOT NULL DEFAULT 1,
    planner_reminder_hour INTEGER NOT NULL DEFAULT 9 CHECK (planner_reminder_hour >= 0 AND planner_reminder_hour <= 23),
    planner_show_completed INTEGER NOT NULL DEFAULT 1,
    planner_compact_view INTEGER NOT NULL DEFAULT 0,
    path_lock_auto_activate INTEGER NOT NULL DEFAULT 0,
    appearance_contrast TEXT NOT NULL DEFAULT 'default' CHECK (appearance_contrast IN ('default', 'high_contrast')),
    appearance_density TEXT NOT NULL DEFAULT 'comfortable' CHECK (appearance_density IN ('comfortable', 'compact')),
    appearance_motion TEXT NOT NULL DEFAULT 'system' CHECK (appearance_motion IN ('system', 'normal', 'reduce')),
    theme_mode TEXT NOT NULL DEFAULT 'dark' CHECK (theme_mode IN ('dark', 'light', 'system')),
    planner_upcoming_task_reminders_enabled INTEGER NOT NULL DEFAULT 1,
    focus_sound_enabled INTEGER NOT NULL DEFAULT 1,
    focus_break_reminders_enabled INTEGER NOT NULL DEFAULT 1,
    focus_vibration_enabled INTEGER NOT NULL DEFAULT 1,
    sound_enabled INTEGER NOT NULL DEFAULT 1,
    sound_ui_enabled INTEGER NOT NULL DEFAULT 1,
    sound_summit_enabled INTEGER NOT NULL DEFAULT 1,
    sound_volt_enabled INTEGER NOT NULL DEFAULT 1,
    sound_notifications_enabled INTEGER NOT NULL DEFAULT 1,
    sound_volume INTEGER NOT NULL DEFAULT 75 CHECK (sound_volume >= 0 AND sound_volume <= 100),
    role_notif_prefs_json TEXT,
    language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'ar', 'fr')),
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- PATH SmartMark tables
  CREATE TABLE IF NOT EXISTS smartmark_assignments (
    id TEXT PRIMARY KEY,
    classroom_id TEXT NOT NULL,
    created_by TEXT NOT NULL,
    assignment_type TEXT NOT NULL CHECK (assignment_type IN ('mcq', 'theoretical', 'file_assignment')),
    title TEXT NOT NULL,
    instructions TEXT,
    total_marks REAL NOT NULL DEFAULT 0,
    starts_at TEXT,
    due_at TEXT,
    time_limit_minutes INTEGER,
    auto_mark_enabled INTEGER NOT NULL DEFAULT 1,
    mark_scheme_text TEXT,
    mark_scheme_json TEXT,
    mark_scheme_status TEXT NOT NULL DEFAULT 'not_set',
    mark_scheme_issues_json TEXT,
    mark_scheme_analyzed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS smartmark_questions (
    id TEXT PRIMARY KEY,
    assignment_id TEXT NOT NULL,
    order_index INTEGER NOT NULL,
    prompt TEXT NOT NULL,
    options_json TEXT NOT NULL,
    correct_options_json TEXT NOT NULL,
    allow_multiple INTEGER NOT NULL DEFAULT 0,
    marks REAL NOT NULL DEFAULT 1,
    explanation TEXT,
    FOREIGN KEY (assignment_id) REFERENCES smartmark_assignments(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS smartmark_files (
    id TEXT PRIMARY KEY,
    assignment_id TEXT NOT NULL,
    uploader_id TEXT NOT NULL,
    purpose TEXT NOT NULL CHECK (purpose IN ('question_paper', 'mark_scheme', 'supporting_material', 'attachment', 'student_submission')),
    original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    storage_key TEXT NOT NULL,
    submission_id TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (assignment_id) REFERENCES smartmark_assignments(id) ON DELETE CASCADE,
    FOREIGN KEY (uploader_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS smartmark_submissions (
    id TEXT PRIMARY KEY,
    assignment_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    mcq_answers_json TEXT,
    written_answer TEXT,
    handwriting_transcript_json TEXT,
    status TEXT NOT NULL CHECK (status IN ('auto_marked', 'provisional', 'teacher_reviewed')),
    auto_total_marks REAL,
    official_total_marks REAL,
    max_marks REAL NOT NULL DEFAULT 0,
    percentage REAL,
    is_provisional INTEGER NOT NULL DEFAULT 0,
    pending_review_count INTEGER NOT NULL DEFAULT 0,
    marking_note TEXT,
    overall_feedback TEXT NOT NULL DEFAULT '',
    original_ai_snapshot_json TEXT,
    submitted_at TEXT NOT NULL,
    last_edited_at TEXT,
    last_edited_by_name TEXT,
    UNIQUE (assignment_id, student_id),
    FOREIGN KEY (assignment_id) REFERENCES smartmark_assignments(id) ON DELETE CASCADE,
    FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS smartmark_question_results (
    id TEXT PRIMARY KEY,
    submission_id TEXT NOT NULL,
    question_key TEXT NOT NULL,
    question_label TEXT NOT NULL,
    order_index INTEGER NOT NULL DEFAULT 0,
    max_marks REAL NOT NULL DEFAULT 0,
    auto_marks_awarded REAL,
    official_marks_awarded REAL,
    is_correct INTEGER,
    student_response_summary TEXT NOT NULL DEFAULT '',
    correct_answer_summary TEXT,
    marking_criterion_text TEXT,
    criteria_breakdown_json TEXT,
    confidence TEXT,
    needs_manual_review INTEGER NOT NULL DEFAULT 0,
    flag_reason TEXT,
    auto_feedback TEXT,
    official_feedback TEXT NOT NULL DEFAULT '',
    FOREIGN KEY (submission_id) REFERENCES smartmark_submissions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS smartmark_audit_log (
    id TEXT PRIMARY KEY,
    submission_id TEXT NOT NULL,
    actor_id TEXT,
    actor_name TEXT NOT NULL,
    action TEXT NOT NULL,
    note TEXT,
    changes_json TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (submission_id) REFERENCES smartmark_submissions(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS smartmark_scan_originals (
    id TEXT PRIMARY KEY,
    file_id TEXT NOT NULL,
    page_index INTEGER NOT NULL DEFAULT 0,
    original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    storage_key TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (file_id) REFERENCES smartmark_files(id) ON DELETE CASCADE
  );

  -- PATH Smart Planning & Focus Timer tables (Student-only)
  CREATE TABLE IF NOT EXISTS study_plans (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    title TEXT NOT NULL,
    include_personal_tasks INTEGER NOT NULL DEFAULT 1,
    include_classroom_tasks INTEGER NOT NULL DEFAULT 1,
    daily_study_minutes INTEGER NOT NULL DEFAULT 180 CHECK (daily_study_minutes >= 30 AND daily_study_minutes <= 720),
    preferred_start_time TEXT NOT NULL DEFAULT '16:00',
    commitments_text TEXT,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    personal_tasks_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'archived')),
    timetable_source TEXT CHECK (timetable_source IS NULL OR timetable_source IN ('ai', 'rule_based')),
    timetable_notice TEXT,
    approved_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS study_plan_subjects (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    subject_name TEXT NOT NULL,
    is_custom INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    FOREIGN KEY (plan_id) REFERENCES study_plans(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS study_plan_topics (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    topic_name TEXT NOT NULL,
    is_completed INTEGER NOT NULL DEFAULT 0,
    completed_at TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    FOREIGN KEY (plan_id) REFERENCES study_plans(id) ON DELETE CASCADE,
    FOREIGN KEY (subject_id) REFERENCES study_plan_subjects(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS study_plan_items (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    subject_id TEXT,
    topic_id TEXT,
    subject_name TEXT,
    topic_name TEXT,
    title TEXT NOT NULL,
    notes TEXT,
    task_date TEXT NOT NULL,
    start_time TEXT NOT NULL,
    duration_minutes INTEGER NOT NULL DEFAULT 50 CHECK (duration_minutes >= 10 AND duration_minutes <= 240),
    break_minutes INTEGER NOT NULL DEFAULT 10 CHECK (break_minutes >= 0 AND break_minutes <= 60),
    source_kind TEXT NOT NULL DEFAULT 'topic' CHECK (source_kind IN ('topic', 'personal', 'classroom_homework', 'classroom_exam', 'classroom_smartmark')),
    classroom_ref_id TEXT,
    classroom_id TEXT,
    is_required INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'suggested' CHECK (status IN ('suggested', 'approved', 'rejected')),
    planner_task_id TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (plan_id) REFERENCES study_plans(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (subject_id) REFERENCES study_plan_subjects(id) ON DELETE SET NULL,
    FOREIGN KEY (topic_id) REFERENCES study_plan_topics(id) ON DELETE SET NULL,
    FOREIGN KEY (planner_task_id) REFERENCES planner_tasks(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS study_focus_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    plan_id TEXT,
    plan_item_id TEXT,
    planner_task_id TEXT,
    subject_name TEXT NOT NULL,
    topic_name TEXT,
    session_date TEXT NOT NULL,
    phase TEXT NOT NULL DEFAULT 'focus' CHECK (phase IN ('focus', 'break')),
    target_focus_minutes INTEGER NOT NULL DEFAULT 50 CHECK (target_focus_minutes >= 1 AND target_focus_minutes <= 180),
    target_break_minutes INTEGER NOT NULL DEFAULT 10 CHECK (target_break_minutes >= 1 AND target_break_minutes <= 60),
    cycle_number INTEGER NOT NULL DEFAULT 1,
    actual_focus_seconds INTEGER NOT NULL DEFAULT 0 CHECK (actual_focus_seconds >= 0),
    actual_break_seconds INTEGER NOT NULL DEFAULT 0 CHECK (actual_break_seconds >= 0),
    status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'paused', 'completed', 'interrupted')),
    activity_confirmed INTEGER NOT NULL DEFAULT 0,
    activity_confirmed_at TEXT,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    interrupted_reason TEXT,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (plan_id) REFERENCES study_plans(id) ON DELETE SET NULL,
    FOREIGN KEY (plan_item_id) REFERENCES study_plan_items(id) ON DELETE SET NULL,
    FOREIGN KEY (planner_task_id) REFERENCES planner_tasks(id) ON DELETE SET NULL
  );

  -- PATH Classroom Summit rank tracking (genuine rank changes & one-time animation tracking)
  CREATE TABLE IF NOT EXISTS classroom_rank_snapshots (
    classroom_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    last_rank INTEGER,
    last_points REAL NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (classroom_id, user_id),
    FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS classroom_rank_events (
    id TEXT PRIMARY KEY,
    classroom_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    from_rank INTEGER,
    to_rank INTEGER NOT NULL,
    points REAL NOT NULL,
    event_type TEXT NOT NULL CHECK (event_type IN ('climbed', 'summit', 'overtaken')),
    event_seq INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS classroom_rank_event_views (
    event_id TEXT NOT NULL,
    viewer_id TEXT NOT NULL,
    viewed_at TEXT NOT NULL,
    PRIMARY KEY (event_id, viewer_id),
    FOREIGN KEY (event_id) REFERENCES classroom_rank_events(id) ON DELETE CASCADE,
    FOREIGN KEY (viewer_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- PATH AutoPoints & First Submission Bonus tables (server-authoritative only)
  CREATE TABLE IF NOT EXISTS first_submission_bonuses (
    assignment_kind TEXT NOT NULL CHECK (assignment_kind IN ('homework', 'exam', 'smartmark')),
    assignment_id TEXT NOT NULL,
    classroom_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    submission_id TEXT,
    bonus_points REAL NOT NULL DEFAULT 10,
    submitted_at TEXT NOT NULL,
    awarded_at TEXT NOT NULL,
    PRIMARY KEY (assignment_kind, assignment_id),
    FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE,
    FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS student_point_ledger (
    id TEXT PRIMARY KEY,
    student_id TEXT NOT NULL,
    classroom_id TEXT NOT NULL,
    assignment_kind TEXT NOT NULL CHECK (assignment_kind IN ('homework', 'exam', 'smartmark')),
    assignment_id TEXT NOT NULL,
    academic_points REAL NOT NULL DEFAULT 0,
    bonus_points REAL NOT NULL DEFAULT 0,
    total_points REAL NOT NULL DEFAULT 0,
    marks_earned REAL,
    total_marks REAL,
    submission_timestamp TEXT,
    calculated_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (student_id, assignment_kind, assignment_id),
    FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS student_point_audit (
    id TEXT PRIMARY KEY,
    ledger_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    classroom_id TEXT NOT NULL,
    assignment_kind TEXT NOT NULL,
    assignment_id TEXT NOT NULL,
    event_type TEXT NOT NULL CHECK (event_type IN ('bonus_awarded', 'grade_awarded', 'grade_corrected')),
    prev_academic_points REAL,
    new_academic_points REAL NOT NULL,
    prev_bonus_points REAL,
    new_bonus_points REAL NOT NULL,
    prev_total_points REAL,
    new_total_points REAL NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (ledger_id) REFERENCES student_point_ledger(id) ON DELETE CASCADE,
    FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- PATH Parent Dashboard & Academic Monitoring tables
  CREATE TABLE IF NOT EXISTS parent_student_invitations (
    id TEXT PRIMARY KEY,
    student_id TEXT NOT NULL,
    code TEXT NOT NULL UNIQUE,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    used_count INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS parent_student_links (
    id TEXT PRIMARY KEY,
    parent_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'revoked')),
    initiated_by TEXT NOT NULL CHECK (initiated_by IN ('qr', 'code', 'username')),
    invitation_id TEXT,
    requested_at TEXT NOT NULL,
    responded_at TEXT,
    revoked_at TEXT,
    revoked_by TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE (parent_id, student_id),
    CHECK (parent_id != student_id),
    FOREIGN KEY (parent_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (invitation_id) REFERENCES parent_student_invitations(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS parent_connection_audit (
    id TEXT PRIMARY KEY,
    link_id TEXT,
    parent_id TEXT,
    student_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    event_type TEXT NOT NULL CHECK (event_type IN ('invite_created', 'invite_revoked', 'requested', 'approved', 'rejected', 'revoked')),
    method TEXT,
    note TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS parent_low_mark_alerts (
    id TEXT PRIMARY KEY,
    parent_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    classroom_id TEXT NOT NULL,
    assignment_kind TEXT NOT NULL CHECK (assignment_kind IN ('homework', 'exam', 'smartmark')),
    assignment_id TEXT NOT NULL,
    submission_id TEXT,
    marks_awarded REAL NOT NULL,
    max_marks REAL NOT NULL,
    percentage REAL NOT NULL,
    is_below_threshold INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    UNIQUE (parent_id, student_id, assignment_kind, assignment_id),
    FOREIGN KEY (parent_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS parent_top_three_achievements (
    id TEXT PRIMARY KEY,
    parent_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    leaderboard_scope TEXT NOT NULL CHECK (leaderboard_scope IN ('classroom_summit', 'global_path')),
    classroom_id TEXT,
    leaderboard_name TEXT NOT NULL,
    rank_position INTEGER NOT NULL CHECK (rank_position IN (1, 2, 3)),
    points REAL NOT NULL DEFAULT 0,
    event_id TEXT NOT NULL,
    achieved_at TEXT NOT NULL,
    UNIQUE (parent_id, student_id, leaderboard_scope, event_id),
    FOREIGN KEY (parent_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS volt_messages (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    mood TEXT NOT NULL DEFAULT 'idle' CHECK (mood IN ('idle', 'greeting', 'thinking', 'responding', 'excited', 'celebrating')),
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS volt_usage_events (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS volt_action_usage (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    action_id TEXT NOT NULL UNIQUE,
    local_date_key TEXT NOT NULL,
    tz_offset_minutes INTEGER NOT NULL DEFAULT 0,
    tz_name TEXT,
    created_at TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS volt_pending_actions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL,
    action_type TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    requires_confirmation INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'executed', 'cancelled', 'failed', 'expired')),
    result_message TEXT,
    result_json TEXT,
    attachment_storage_key TEXT,
    attachment_name TEXT,
    attachment_mime TEXT,
    attachment_size INTEGER,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- PATH Productivity, Intelligence & Platform Expansion tables
  CREATE TABLE IF NOT EXISTS revision_recommendations (
    id TEXT PRIMARY KEY,
    student_id TEXT NOT NULL,
    source_kind TEXT NOT NULL CHECK (source_kind IN ('smartmark', 'exam', 'homework', 'study_plan', 'student_goal')),
    source_id TEXT,
    subject_name TEXT NOT NULL,
    topic_name TEXT NOT NULL,
    reason TEXT NOT NULL,
    suggested_minutes INTEGER NOT NULL DEFAULT 40 CHECK (suggested_minutes >= 10 AND suggested_minutes <= 240),
    priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('high', 'normal', 'low')),
    status TEXT NOT NULL DEFAULT 'recommended' CHECK (status IN ('recommended', 'accepted', 'rejected', 'completed')),
    planner_task_id TEXT,
    due_date TEXT,
    student_notes TEXT,
    is_goal INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (planner_task_id) REFERENCES planner_tasks(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS question_bank_items (
    id TEXT PRIMARY KEY,
    teacher_id TEXT NOT NULL,
    subject TEXT NOT NULL,
    topic TEXT NOT NULL DEFAULT '',
    difficulty TEXT NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy', 'medium', 'hard')),
    question_type TEXT NOT NULL CHECK (question_type IN ('mcq', 'theoretical', 'file')),
    prompt TEXT NOT NULL,
    options_json TEXT,
    correct_options_json TEXT,
    allow_multiple INTEGER NOT NULL DEFAULT 0,
    marks REAL NOT NULL DEFAULT 1 CHECK (marks > 0 AND marks <= 1000),
    marking_criteria TEXT,
    explanation TEXT,
    attachment_name TEXT,
    attachment_mime TEXT,
    attachment_data_url TEXT,
    content_hash TEXT NOT NULL,
    deleted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (teacher_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS parent_weekly_reports (
    id TEXT PRIMARY KEY,
    parent_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    week_start TEXT NOT NULL,
    week_end TEXT NOT NULL,
    snapshot_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (parent_id, student_id, week_start),
    FOREIGN KEY (parent_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS user_achievements (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    achievement_code TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('student', 'teacher', 'parent')),
    category TEXT NOT NULL CHECK (category IN ('study', 'academic', 'classroom', 'teacher', 'parent')),
    title_en TEXT NOT NULL,
    title_ar TEXT NOT NULL,
    description_en TEXT NOT NULL,
    description_ar TEXT NOT NULL,
    icon_name TEXT NOT NULL,
    unlocked_at TEXT NOT NULL,
    meta_json TEXT,
    UNIQUE (user_id, achievement_code),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS data_backups (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('student', 'teacher', 'parent')),
    file_name TEXT NOT NULL UNIQUE,
    sha256 TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    item_counts_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS offline_sync_receipts (
    user_id TEXT NOT NULL,
    client_op_id TEXT NOT NULL,
    op_type TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, client_op_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_blocked_users_blocked ON blocked_users(blocked_id);
  CREATE INDEX IF NOT EXISTS idx_challenge_participants_user ON challenge_participants(user_id);
  CREATE INDEX IF NOT EXISTS idx_challenges_created_by ON challenges(created_by);
  CREATE INDEX IF NOT EXISTS idx_classroom_invitations_classroom ON classroom_invitations(classroom_id);
  CREATE INDEX IF NOT EXISTS idx_classroom_members_user ON classroom_members(user_id);
  CREATE INDEX IF NOT EXISTS idx_classroom_messages_classroom ON classroom_messages(classroom_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_exam_questions_exam ON exam_questions(exam_id, order_index);
  CREATE INDEX IF NOT EXISTS idx_exam_submissions_exam ON exam_submissions(exam_id);
  CREATE INDEX IF NOT EXISTS idx_exams_classroom ON exams(classroom_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_friendships_recipient ON friendships(recipient_id);
  CREATE INDEX IF NOT EXISTS idx_friendships_requester ON friendships(requester_id);
  CREATE INDEX IF NOT EXISTS idx_group_invitations_group ON group_invitations(group_id);
  CREATE INDEX IF NOT EXISTS idx_group_members_user ON group_members(user_id);
  CREATE INDEX IF NOT EXISTS idx_homework_assignments_classroom ON homework_assignments(classroom_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_homework_submissions_assignment ON homework_submissions(assignment_id);
  CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications(user_id, created_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_user_dedupe ON notifications(user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_password_resets_expires_at ON password_resets(expires_at);
  CREATE INDEX IF NOT EXISTS idx_planner_challenge_participants_user ON planner_challenge_participants(user_id);
  CREATE INDEX IF NOT EXISTS idx_planner_challenges_status ON planner_challenges(status, ends_at);
  CREATE INDEX IF NOT EXISTS idx_planner_tasks_user_date ON planner_tasks(user_id, task_date);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_planner_tasks_user_source ON planner_tasks(user_id, source_type, source_id) WHERE source_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_push_tokens_user ON push_device_tokens(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
  CREATE INDEX IF NOT EXISTS idx_storage_attachments_owner ON storage_attachments(owner_id);
  CREATE INDEX IF NOT EXISTS idx_storage_attachments_scope ON storage_attachments(scope_type, scope_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_recovery_email_lower ON users(recovery_email_lower) WHERE recovery_email_lower IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_smartmark_assignments_classroom ON smartmark_assignments(classroom_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_smartmark_questions_assignment ON smartmark_questions(assignment_id, order_index);
  CREATE INDEX IF NOT EXISTS idx_smartmark_files_assignment ON smartmark_files(assignment_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_smartmark_submissions_assignment ON smartmark_submissions(assignment_id);
  CREATE INDEX IF NOT EXISTS idx_smartmark_qresults_submission ON smartmark_question_results(submission_id, order_index);
  CREATE INDEX IF NOT EXISTS idx_smartmark_audit_submission ON smartmark_audit_log(submission_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_smartmark_originals_file ON smartmark_scan_originals(file_id, page_index ASC);
  CREATE INDEX IF NOT EXISTS idx_study_plans_user_updated ON study_plans(user_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_study_plan_subjects_plan ON study_plan_subjects(plan_id, sort_order ASC);
  CREATE INDEX IF NOT EXISTS idx_study_plan_topics_subject ON study_plan_topics(subject_id, sort_order ASC);
  CREATE INDEX IF NOT EXISTS idx_study_plan_items_plan_date ON study_plan_items(plan_id, task_date, start_time);
  CREATE INDEX IF NOT EXISTS idx_study_focus_sessions_user_date ON study_focus_sessions(user_id, session_date DESC, started_at DESC);
  CREATE INDEX IF NOT EXISTS idx_study_focus_sessions_user_status ON study_focus_sessions(user_id, status);
  CREATE INDEX IF NOT EXISTS idx_classroom_rank_events_cls_seq ON classroom_rank_events(classroom_id, event_seq DESC);
  CREATE INDEX IF NOT EXISTS idx_student_point_ledger_student ON student_point_ledger(student_id);
  CREATE INDEX IF NOT EXISTS idx_student_point_ledger_cls_student ON student_point_ledger(classroom_id, student_id);
  CREATE INDEX IF NOT EXISTS idx_student_point_audit_student ON student_point_audit(student_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_parent_invitations_student ON parent_student_invitations(student_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_parent_links_parent ON parent_student_links(parent_id, status);
  CREATE INDEX IF NOT EXISTS idx_parent_links_student ON parent_student_links(student_id, status);
  CREATE INDEX IF NOT EXISTS idx_parent_audit_student ON parent_connection_audit(student_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_parent_low_mark_parent ON parent_low_mark_alerts(parent_id, is_below_threshold, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_parent_achievements_parent ON parent_top_three_achievements(parent_id, achieved_at DESC);
  CREATE INDEX IF NOT EXISTS idx_parent_achievements_student ON parent_top_three_achievements(student_id, achieved_at DESC);
  CREATE INDEX IF NOT EXISTS idx_volt_messages_user_created ON volt_messages(user_id, created_at ASC);
  CREATE INDEX IF NOT EXISTS idx_volt_usage_user_ms ON volt_usage_events(user_id, created_at_ms DESC);
  CREATE INDEX IF NOT EXISTS idx_volt_action_usage_user_date ON volt_action_usage(user_id, local_date_key);
  CREATE INDEX IF NOT EXISTS idx_volt_action_usage_user_ms ON volt_action_usage(user_id, created_at_ms DESC);
  CREATE INDEX IF NOT EXISTS idx_volt_pending_actions_user_created ON volt_pending_actions(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_revision_recs_student_status ON revision_recommendations(student_id, status, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_question_bank_teacher ON question_bank_items(teacher_id, deleted_at, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_question_bank_hash ON question_bank_items(teacher_id, content_hash);
  CREATE INDEX IF NOT EXISTS idx_parent_weekly_reports_lookup ON parent_weekly_reports(parent_id, student_id, week_start DESC);
  CREATE INDEX IF NOT EXISTS idx_user_achievements_user ON user_achievements(user_id, unlocked_at DESC);
  CREATE INDEX IF NOT EXISTS idx_data_backups_user ON data_backups(user_id, created_at DESC);
`);

function ensureColumn(table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

// Idempotent upgrades for existing .data/path.sqlite files
ensureColumn('smartmark_assignments', 'mark_scheme_json', 'TEXT');
ensureColumn('smartmark_assignments', 'mark_scheme_status', "TEXT NOT NULL DEFAULT 'not_set'");
ensureColumn('smartmark_assignments', 'mark_scheme_issues_json', 'TEXT');
ensureColumn('smartmark_assignments', 'mark_scheme_analyzed_at', 'TEXT');

ensureColumn('smartmark_submissions', 'handwriting_transcript_json', 'TEXT');
ensureColumn('smartmark_submissions', 'original_ai_snapshot_json', 'TEXT');
ensureColumn('smartmark_submissions', 'last_edited_by_name', 'TEXT');

ensureColumn('smartmark_question_results', 'marking_criterion_text', 'TEXT');
ensureColumn('smartmark_question_results', 'criteria_breakdown_json', 'TEXT');
ensureColumn('smartmark_question_results', 'confidence', 'TEXT');
ensureColumn('smartmark_question_results', 'auto_feedback', 'TEXT');

ensureColumn('smartmark_audit_log', 'changes_json', 'TEXT');

ensureColumn('user_settings', 'theme_mode', "TEXT NOT NULL DEFAULT 'dark'");
ensureColumn('user_settings', 'planner_upcoming_task_reminders_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('user_settings', 'focus_sound_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('user_settings', 'focus_break_reminders_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('user_settings', 'focus_vibration_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('user_settings', 'sound_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('user_settings', 'sound_ui_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('user_settings', 'sound_summit_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('user_settings', 'sound_volt_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('user_settings', 'sound_notifications_enabled', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('user_settings', 'sound_volume', 'INTEGER NOT NULL DEFAULT 75');
ensureColumn('user_settings', 'role_notif_prefs_json', 'TEXT');

ensureColumn('users', 'last_active_at', 'TEXT');
ensureColumn('users', 'presence_offline_at', 'TEXT');
ensureColumn('users', 'volt_timezone', 'TEXT');
ensureColumn('users', 'volt_tz_offset', 'INTEGER');
ensureColumn('users', 'volt_tz_updated_at', 'TEXT');

ensureColumn('volt_messages', 'mode', "TEXT NOT NULL DEFAULT 'chat'");
ensureColumn('volt_messages', 'action_id', 'TEXT');
ensureColumn('volt_messages', 'metadata_json', 'TEXT');

ensureColumn('study_focus_sessions', 'break_kind', "TEXT NOT NULL DEFAULT 'standard'");
ensureColumn('study_focus_sessions', 'extended_breaks_completed', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('study_focus_sessions', 'extended_break_ready', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('study_focus_sessions', 'planned_goal_minutes', 'INTEGER NOT NULL DEFAULT 50');
ensureColumn('study_focus_sessions', 'phase_elapsed_seconds', 'INTEGER NOT NULL DEFAULT 0');

// Idempotent migration to allow 'parent' in users.user_type CHECK constraint on existing DB files
const usersTableMeta = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
  .get() as { sql?: string } | undefined;

if (usersTableMeta?.sql && !usersTableMeta.sql.includes("'parent'")) {
  db.exec(`
    PRAGMA foreign_keys = OFF;
    BEGIN;
    CREATE TABLE users_new (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      username_lower TEXT NOT NULL UNIQUE,
      display_name TEXT,
      avatar_url TEXT,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      recovery_email TEXT,
      recovery_email_lower TEXT,
      user_type TEXT CHECK (user_type IN ('student', 'teacher', 'parent')),
      personal_goals_json TEXT,
      discovery_source TEXT,
      estimated_screen_time_minutes INTEGER CHECK (estimated_screen_time_minutes IS NULL OR (estimated_screen_time_minutes >= 0 AND estimated_screen_time_minutes <= 1440)),
      actual_screen_time_minutes INTEGER CHECK (actual_screen_time_minutes IS NULL OR (actual_screen_time_minutes >= 0 AND actual_screen_time_minutes <= 1440)),
      screen_time_period TEXT,
      screen_time_permission_status TEXT DEFAULT 'not_requested',
      personalization_step TEXT DEFAULT 'q1',
      search_visible INTEGER NOT NULL DEFAULT 1,
      global_leaderboard_visible INTEGER NOT NULL DEFAULT 0,
      score INTEGER DEFAULT NULL,
      created_at TEXT NOT NULL,
      profile_visibility TEXT NOT NULL DEFAULT 'everyone',
      friend_request_privacy TEXT NOT NULL DEFAULT 'everyone'
    );
    INSERT INTO users_new (
      id, username, username_lower, display_name, avatar_url,
      password_hash, password_salt, recovery_email, recovery_email_lower,
      user_type, personal_goals_json, discovery_source,
      estimated_screen_time_minutes, actual_screen_time_minutes,
      screen_time_period, screen_time_permission_status, personalization_step,
      search_visible, global_leaderboard_visible, score, created_at,
      profile_visibility, friend_request_privacy
    )
    SELECT
      id, username, username_lower, display_name, avatar_url,
      password_hash, password_salt, recovery_email, recovery_email_lower,
      user_type, personal_goals_json, discovery_source,
      estimated_screen_time_minutes, actual_screen_time_minutes,
      screen_time_period, screen_time_permission_status, personalization_step,
      search_visible, global_leaderboard_visible, score, created_at,
      profile_visibility, friend_request_privacy
    FROM users;
    DROP TABLE users;
    ALTER TABLE users_new RENAME TO users;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_recovery_email_lower
      ON users(recovery_email_lower)
      WHERE recovery_email_lower IS NOT NULL;
    COMMIT;
    PRAGMA foreign_keys = ON;
  `);
}

// Idempotent migration to allow 'fr' in user_settings.language CHECK constraint on existing DB files
const userSettingsMeta = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'user_settings'")
  .get() as { sql?: string } | undefined;

if (userSettingsMeta?.sql && !userSettingsMeta.sql.includes("'fr'")) {
  db.exec(`
    PRAGMA foreign_keys = OFF;
    BEGIN;
    CREATE TABLE user_settings_new (
      user_id TEXT PRIMARY KEY,
      planner_week_start TEXT NOT NULL DEFAULT 'monday' CHECK (planner_week_start IN ('monday', 'sunday')),
      planner_reminders_enabled INTEGER NOT NULL DEFAULT 1,
      planner_daily_notification_enabled INTEGER NOT NULL DEFAULT 1,
      planner_reminder_hour INTEGER NOT NULL DEFAULT 9 CHECK (planner_reminder_hour >= 0 AND planner_reminder_hour <= 23),
      planner_show_completed INTEGER NOT NULL DEFAULT 1,
      planner_compact_view INTEGER NOT NULL DEFAULT 0,
      path_lock_auto_activate INTEGER NOT NULL DEFAULT 0,
      appearance_contrast TEXT NOT NULL DEFAULT 'default' CHECK (appearance_contrast IN ('default', 'high_contrast')),
      appearance_density TEXT NOT NULL DEFAULT 'comfortable' CHECK (appearance_density IN ('comfortable', 'compact')),
      appearance_motion TEXT NOT NULL DEFAULT 'system' CHECK (appearance_motion IN ('system', 'normal', 'reduce')),
      theme_mode TEXT NOT NULL DEFAULT 'dark' CHECK (theme_mode IN ('dark', 'light', 'system')),
      planner_upcoming_task_reminders_enabled INTEGER NOT NULL DEFAULT 1,
      focus_sound_enabled INTEGER NOT NULL DEFAULT 1,
      focus_break_reminders_enabled INTEGER NOT NULL DEFAULT 1,
      focus_vibration_enabled INTEGER NOT NULL DEFAULT 1,
      sound_enabled INTEGER NOT NULL DEFAULT 1,
      sound_ui_enabled INTEGER NOT NULL DEFAULT 1,
      sound_summit_enabled INTEGER NOT NULL DEFAULT 1,
      sound_volt_enabled INTEGER NOT NULL DEFAULT 1,
      sound_notifications_enabled INTEGER NOT NULL DEFAULT 1,
      sound_volume INTEGER NOT NULL DEFAULT 75 CHECK (sound_volume >= 0 AND sound_volume <= 100),
      role_notif_prefs_json TEXT,
      language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'ar', 'fr')),
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    INSERT INTO user_settings_new (
      user_id, planner_week_start, planner_reminders_enabled,
      planner_daily_notification_enabled, planner_reminder_hour,
      planner_show_completed, planner_compact_view, path_lock_auto_activate,
      appearance_contrast, appearance_density, appearance_motion, theme_mode,
      planner_upcoming_task_reminders_enabled, focus_sound_enabled,
      focus_break_reminders_enabled, focus_vibration_enabled,
      sound_enabled, sound_ui_enabled, sound_summit_enabled,
      sound_volt_enabled, sound_notifications_enabled, sound_volume,
      role_notif_prefs_json, language, updated_at
    )
    SELECT
      user_id, planner_week_start, planner_reminders_enabled,
      planner_daily_notification_enabled, planner_reminder_hour,
      planner_show_completed, planner_compact_view, path_lock_auto_activate,
      appearance_contrast, appearance_density, appearance_motion, theme_mode,
      planner_upcoming_task_reminders_enabled, focus_sound_enabled,
      focus_break_reminders_enabled, focus_vibration_enabled,
      sound_enabled, sound_ui_enabled, sound_summit_enabled,
      sound_volt_enabled, sound_notifications_enabled, sound_volume,
      role_notif_prefs_json, language, updated_at
    FROM user_settings;
    DROP TABLE user_settings;
    ALTER TABLE user_settings_new RENAME TO user_settings;
    COMMIT;
    PRAGMA foreign_keys = ON;
  `);
}

// Ensure default challenge templates exist when running on a fresh database
const templateCount = db
  .prepare('SELECT COUNT(*) AS c FROM challenge_templates')
  .get() as { c: number } | undefined;

if (!templateCount || Number(templateCount.c) === 0) {
  const now = new Date().toISOString();
  const insertTemplate = db.prepare(
    `INSERT OR IGNORE INTO challenge_templates (id, title, description, duration_days, category, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  insertTemplate.run('tpl-focus-7', '7-Day Deep Focus', 'Complete your required daily plan for 7 consecutive days.', 7, 'focus', now);
  insertTemplate.run('tpl-study-14', '14-Day Study Streak', 'Stay consistent with your study blocks for two full weeks.', 14, 'study', now);
  insertTemplate.run('tpl-reset-3', '3-Day Screen Reset', 'Cut distracting screen time and hit your daily targets for 3 days.', 3, 'habits', now);
  insertTemplate.run('tpl-momentum-30', '30-Day Momentum', 'Build lasting focus habits over an entire month.', 30, 'consistency', now);
}

export function parseProfileVisibility(raw: unknown): ProfileVisibility {
  if (raw === 'friends' || raw === 'private' || raw === 'everyone') {
    return raw;
  }
  return 'everyone';
}

export function parseFriendRequestPrivacy(raw: unknown): FriendRequestPrivacy {
  if (raw === 'nobody' || raw === 'everyone') {
    return raw;
  }
  return 'everyone';
}

export function findUserById(id: string): UserRecord | null {
  const row = db
    .prepare('SELECT * FROM users WHERE id = ?')
    .get(id) as unknown as UserRecord | undefined;
  return row ?? null;
}

export function findUserByUsernameLower(usernameLower: string): UserRecord | null {
  const row = db
    .prepare('SELECT * FROM users WHERE username_lower = ?')
    .get(usernameLower) as unknown as UserRecord | undefined;
  return row ?? null;
}

export function findUsersByRecoveryEmailLower(emailLower: string): UserRecord[] {
  return db
    .prepare('SELECT * FROM users WHERE recovery_email_lower = ?')
    .all(emailLower) as unknown as UserRecord[];
}

export function toPublicUser(user: UserRecord): PublicUser {
  const settingsRow = db
    .prepare('SELECT language FROM user_settings WHERE user_id = ?')
    .get(user.id) as { language?: string } | undefined;
  const savedLanguage: 'en' | 'ar' | 'fr' | null =
    settingsRow?.language === 'ar'
      ? 'ar'
      : settingsRow?.language === 'fr'
        ? 'fr'
        : settingsRow?.language === 'en'
          ? 'en'
          : null;

  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name || user.username,
    avatarUrl: user.avatar_url ?? null,
    hasRecoveryEmail: Boolean(user.recovery_email),
    userType:
      user.user_type === 'student' ||
      user.user_type === 'teacher' ||
      user.user_type === 'parent'
        ? user.user_type
        : null,
    personalGoals: parseStoredGoals(user.personal_goals_json),
    discoverySource: parseStoredDiscoverySource(user.discovery_source),
    estimatedScreenTimeMinutes:
      typeof user.estimated_screen_time_minutes === 'number'
        ? user.estimated_screen_time_minutes
        : null,
    actualScreenTimeMinutes:
      typeof user.actual_screen_time_minutes === 'number'
        ? user.actual_screen_time_minutes
        : null,
    screenTimePeriod: user.screen_time_period ?? null,
    screenTimePermissionStatus: parseStoredPermissionStatus(user.screen_time_permission_status),
    personalizationStep: parseStoredStep({
      user_type: user.user_type,
      personal_goals_json: user.personal_goals_json,
      discovery_source: user.discovery_source,
      estimated_screen_time_minutes: user.estimated_screen_time_minutes,
      personalization_step: user.personalization_step,
    }),
    searchVisible: Boolean(user.search_visible),
    globalLeaderboardVisible: Boolean(user.global_leaderboard_visible),
    profileVisibility: parseProfileVisibility(user.profile_visibility),
    friendRequestPrivacy: parseFriendRequestPrivacy(user.friend_request_privacy),
    score: typeof user.score === 'number' ? user.score : null,
    language: savedLanguage,
    createdAt: user.created_at,
  };
}
