import crypto from "node:crypto";
import type { AppLanguageCode, VoltChatPendingAction, VoltRole } from "./types.ts";

export type VoltActionSensitivity = "standard" | "sensitive";

export interface VoltActionDefinition {
  actionType: string;
  roles: readonly VoltRole[];
  consumesQuota: boolean;
  sensitive: VoltActionSensitivity;
  description: string;
  paramHint: string;
}

const ALL_ROLES: readonly VoltRole[] = ["student", "teacher", "parent"];
const STUDENT_ONLY: readonly VoltRole[] = ["student"];
const TEACHER_ONLY: readonly VoltRole[] = ["teacher"];
const PARENT_ONLY: readonly VoltRole[] = ["parent"];
const STUDENT_AND_TEACHER: readonly VoltRole[] = ["student", "teacher"];
const PARENT_AND_STUDENT: readonly VoltRole[] = ["parent", "student"];

/**
 * Canonical catalog of all PATH actions technically supported across
 * Student, Teacher, and Parent roles.
 * Non-existent features (standalone notes) and unsafe direct actions
 * (PATH LOCK deactivation bypass, local account wipe, backup overwrite)
 * are deliberately excluded.
 */
export const VOLT_ACTION_CATALOG: readonly VoltActionDefinition[] = [
  // Settings, Theme, Appearance, Profile, Privacy, Notifications, Sessions & Sync (All roles)
  {
    actionType: "set_theme",
    roles: ALL_ROLES,
    consumesQuota: true,
    sensitive: "standard",
    description: "Switch app theme",
    paramHint: '{"themeMode":"DARK"|"LIGHT"|"SYSTEM"}',
  },
  {
    actionType: "update_appearance",
    roles: ALL_ROLES,
    consumesQuota: true,
    sensitive: "standard",
    description: "Change contrast, density, motion, or language",
    paramHint: '{"contrast":"STANDARD"|"HIGH_CONTRAST","density":"COMFORTABLE"|"COMPACT","motion":"FULL"|"REDUCE","language":"EN"|"AR"|"FR"}',
  },
  {
    actionType: "update_settings",
    roles: ALL_ROLES,
    consumesQuota: true,
    sensitive: "standard",
    description: "Update app, sound, alert, goal, or timer settings",
    paramHint: '{"themeMode":"...","language":"...","soundEffectsEnabled":bool,"achievementSoundEnabled":bool,"focusSoundEnabled":bool,"pushNotificationsEnabled":bool,"homeworkAlertsEnabled":bool,"lowMarkAlertsEnabled":bool,"weeklyParentDigestEnabled":bool,"dailyGoalMinutes":15..720,"focusTimerMinutes":5..180,"breakTimerMinutes":1..60,"offlineModeEnabled":bool}',
  },
  {
    actionType: "update_privacy_settings",
    roles: ALL_ROLES,
    consumesQuota: true,
    sensitive: "standard",
    description: "Update privacy visibility, friend requests, or week start",
    paramHint: '{"profileVisibility":"friends"|"public"|"private","allowFriendRequests":bool,"weekStartsOn":"saturday"|"sunday"|"monday"}',
  },
  {
    actionType: "update_profile",
    roles: ALL_ROLES,
    consumesQuota: true,
    sensitive: "standard",
    description: "Update display full name or email",
    paramHint: '{"fullName":"string","email":"string"}',
  },
  {
    actionType: "update_notification_preferences",
    roles: ALL_ROLES,
    consumesQuota: true,
    sensitive: "standard",
    description: "Update detailed notification preferences and quiet hours",
    paramHint: '{"pushEnabled":bool,"inAppEnabled":bool,"homeworkAlerts":bool,"examAlerts":bool,"smartMarkReleases":bool,"challengeInvites":bool,"friendRequests":bool,"classroomChat":bool,"parentLowMarkAlerts":bool,"weeklyDigest":bool,"pathLockEvents":bool,"quietHoursEnabled":bool,"quietStart":"HH:mm","quietEnd":"HH:mm"}',
  },
  {
    actionType: "mark_notification_read",
    roles: ALL_ROLES,
    consumesQuota: true,
    sensitive: "standard",
    description: "Mark one notification as read",
    paramHint: '{"notificationId":"string","matchTitle":"string"}',
  },
  {
    actionType: "mark_all_notifications_read",
    roles: ALL_ROLES,
    consumesQuota: true,
    sensitive: "standard",
    description: "Mark all notifications as read",
    paramHint: "{}",
  },
  {
    actionType: "revoke_session",
    roles: ALL_ROLES,
    consumesQuota: true,
    sensitive: "sensitive",
    description: "Revoke a signed-in device session",
    paramHint: '{"sessionId":"string"}',
  },
  {
    actionType: "revoke_other_sessions",
    roles: ALL_ROLES,
    consumesQuota: true,
    sensitive: "sensitive",
    description: "Revoke all other device sessions",
    paramHint: "{}",
  },
  {
    actionType: "create_local_backup",
    roles: ALL_ROLES,
    consumesQuota: true,
    sensitive: "standard",
    description: "Create a verified local backup snapshot",
    paramHint: "{}",
  },
  {
    actionType: "verify_backup",
    roles: ALL_ROLES,
    consumesQuota: true,
    sensitive: "standard",
    description: "Verify SHA-256 integrity of a local backup",
    paramHint: '{"backupId":"string"}',
  },
  {
    actionType: "sync_now",
    roles: ALL_ROLES,
    consumesQuota: false,
    sensitive: "standard",
    description: "Synchronize pending changes with the cloud backend",
    paramHint: "{}",
  },
  {
    actionType: "block_user",
    roles: ALL_ROLES,
    consumesQuota: true,
    sensitive: "sensitive",
    description: "Block a user by username or ID",
    paramHint: '{"userId":"string","username":"string","reason":"string"}',
  },
  {
    actionType: "unblock_user",
    roles: ALL_ROLES,
    consumesQuota: true,
    sensitive: "standard",
    description: "Unblock a previously blocked user",
    paramHint: '{"userId":"string","username":"string"}',
  },
  {
    actionType: "clear_volt_history",
    roles: ALL_ROLES,
    consumesQuota: false,
    sensitive: "sensitive",
    description: "Clear saved VOLT conversation history (requires confirmation)",
    paramHint: "{}",
  },
  {
    actionType: "navigate_to_screen",
    roles: ALL_ROLES,
    consumesQuota: false,
    sensitive: "standard",
    description: "Open a safe in-app PATH screen or tab allowed for the user's role",
    paramHint: '{"destination":"home|insights|lock|groups|profile|settings|planner|study_plan|classrooms|challenges|notifications|search|scanner|achievements|classes|assignments|smartmark|question_bank|children|progress"}',
  },
  {
    actionType: "query_path_summary",
    roles: ALL_ROLES,
    consumesQuota: false,
    sensitive: "standard",
    description: "Read-only structured summary of real PATH data for the user's role",
    paramHint: '{"topic":"overview|notifications|settings|sync_status|tasks|focus_progress|study_plans|challenges|classrooms|friends|groups|path_lock|smartmark|question_bank|pending_grading|linked_children|low_mark_alerts|weekly_reports"}',
  },

  // Daily Planner, Task Notes, Focus Timer & Study Plans (Student)
  {
    actionType: "create_task",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Create a planner task (with optional note, date, time, duration 1-4h)",
    paramHint: '{"title":"string","subject":"string","scheduledDate":"YYYY-MM-DD","startTime":"HH:mm","durationMinutes":60|120|180|240,"isRequired":bool,"notes":"string"}',
  },
  {
    actionType: "update_task",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Edit an existing planner task or its notes",
    paramHint: '{"taskId":"string","matchTitle":"string","title":"string","subject":"string","scheduledDate":"YYYY-MM-DD","startTime":"HH:mm","durationMinutes":60|120|180|240,"isRequired":bool,"notes":"string"}',
  },
  {
    actionType: "complete_task",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Mark a planner task completed",
    paramHint: '{"taskId":"string","matchTitle":"string"}',
  },
  {
    actionType: "uncomplete_task",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Reopen a completed planner task",
    paramHint: '{"taskId":"string","matchTitle":"string"}',
  },
  {
    actionType: "delete_task",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "sensitive",
    description: "Delete a planner task",
    paramHint: '{"taskId":"string","matchTitle":"string"}',
  },
  {
    actionType: "dismiss_planner_suggestion",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Dismiss a planner suggestion",
    paramHint: '{"suggestionKey":"string"}',
  },
  {
    actionType: "claim_freedom_reward",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Claim an earned planner freedom reward",
    paramHint: '{"rewardId":"string"}',
  },
  {
    actionType: "record_focus_session",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Log a completed focus session",
    paramHint: '{"subject":"string","plannedMinutes":1..360,"completedMinutes":1..360,"completed":bool}',
  },
  {
    actionType: "start_planner_day",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Start the daily planner focus timer",
    paramHint: '{"taskId":"string","matchTitle":"string"}',
  },
  {
    actionType: "toggle_planner_timer_pause",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Pause or resume the daily planner focus timer",
    paramHint: "{}",
  },
  {
    actionType: "reset_planner_timer",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Reset the daily planner focus timer",
    paramHint: "{}",
  },
  {
    actionType: "select_focus_task",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Select which task the planner focus timer tracks",
    paramHint: '{"taskId":"string","matchTitle":"string"}',
  },
  {
    actionType: "create_study_plan",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Create a structured exam study plan",
    paramHint: '{"title":"string","examDate":"YYYY-MM-DD","subjects":["string"],"dailyMinutes":15..600}',
  },
  {
    actionType: "toggle_study_plan_item",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Toggle completion on a study plan item",
    paramHint: '{"planId":"string","itemId":"string","matchTitle":"string"}',
  },
  {
    actionType: "toggle_study_plan_topic",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Toggle completion on a study plan topic",
    paramHint: '{"topicId":"string","matchTitle":"string"}',
  },
  {
    actionType: "toggle_revision_recommendation",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Toggle completion on a revision recommendation",
    paramHint: '{"recommendationId":"string","matchTitle":"string"}',
  },

  // PATH LOCK (Student — never bypasses deactivation paragraph/countdown or permissions)
  {
    actionType: "update_app_restriction",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "sensitive",
    description: "Configure restriction rule for a managed app (cannot weaken while ACTIVE)",
    paramHint: '{"appId":"string","enabled":bool,"mode":"FULL_APP"|"SELECTIVE","blockedFeatures":["string"],"keepAllowed":bool}',
  },
  {
    actionType: "activate_path_lock",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Safely activate PATH LOCK after verifying Android permissions",
    paramHint: "{}",
  },
  {
    actionType: "update_path_lock_schedule",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Configure PATH LOCK schedule (cannot disable while ACTIVE)",
    paramHint: '{"enabled":bool,"start":"HH:mm","end":"HH:mm"}',
  },
  {
    actionType: "open_path_lock_deactivate",
    roles: STUDENT_ONLY,
    consumesQuota: false,
    sensitive: "standard",
    description: "Open the required PATH LOCK deactivation challenge screen (never bypasses countdown or paragraph)",
    paramHint: "{}",
  },
  {
    actionType: "open_path_lock_permissions",
    roles: STUDENT_ONLY,
    consumesQuota: false,
    sensitive: "standard",
    description: "Open Android Accessibility settings for PATH LOCK permission setup",
    paramHint: "{}",
  },

  // Classrooms, Homework, Exams, Chat & Social
  {
    actionType: "join_classroom_by_code",
    roles: STUDENT_AND_TEACHER,
    consumesQuota: true,
    sensitive: "standard",
    description: "Join a classroom with an invite code",
    paramHint: '{"code":"string"}',
  },
  {
    actionType: "send_classroom_message",
    roles: STUDENT_AND_TEACHER,
    consumesQuota: true,
    sensitive: "standard",
    description: "Send a message or announcement in a classroom chat (optional metadata-only attachmentName)",
    paramHint: '{"classroomId":"string","classroomName":"string","text":"string","attachmentName":"filename.pdf"}',
  },
  {
    actionType: "submit_homework",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Submit homework in a classroom (marks awarded only by teacher)",
    paramHint: '{"classroomId":"string","classroomName":"string","homeworkId":"string","homeworkTitle":"string"}',
  },
  {
    actionType: "submit_exam",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "sensitive",
    description: "Submit answers for a classroom exam",
    paramHint: '{"classroomId":"string","classroomName":"string","examId":"string","examTitle":"string","answers":{"qId":"answer"}}',
  },
  {
    actionType: "mark_rank_event_viewed",
    roles: STUDENT_AND_TEACHER,
    consumesQuota: true,
    sensitive: "standard",
    description: "Mark a classroom rank event as viewed",
    paramHint: '{"eventId":"string"}',
  },
  {
    actionType: "add_friend",
    roles: STUDENT_AND_TEACHER,
    consumesQuota: true,
    sensitive: "standard",
    description: "Send a friend request by username",
    paramHint: '{"username":"string"}',
  },
  {
    actionType: "respond_friend_request",
    roles: STUDENT_AND_TEACHER,
    consumesQuota: true,
    sensitive: "standard",
    description: "Accept or decline a pending friend request",
    paramHint: '{"userId":"string","username":"string","accept":bool}',
  },
  {
    actionType: "remove_friend",
    roles: STUDENT_AND_TEACHER,
    consumesQuota: true,
    sensitive: "sensitive",
    description: "Remove a friend",
    paramHint: '{"userId":"string","username":"string"}',
  },
  {
    actionType: "create_group",
    roles: STUDENT_AND_TEACHER,
    consumesQuota: true,
    sensitive: "standard",
    description: "Create a study group",
    paramHint: '{"name":"string","description":"string"}',
  },
  {
    actionType: "join_group_by_code",
    roles: STUDENT_AND_TEACHER,
    consumesQuota: true,
    sensitive: "standard",
    description: "Join a study group by invite code",
    paramHint: '{"code":"string"}',
  },
  {
    actionType: "regenerate_group_invite",
    roles: STUDENT_AND_TEACHER,
    consumesQuota: true,
    sensitive: "standard",
    description: "Regenerate a study group invite code",
    paramHint: '{"groupId":"string","groupName":"string"}',
  },
  {
    actionType: "create_challenge",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Create a planner challenge with friends",
    paramHint: '{"title":"string","format":"1v1"|"1v1v1"|"1v1v1v1","durationDays":1..30,"participantNames":["string"]}',
  },
  {
    actionType: "create_challenge_from_template",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Create a challenge from a built-in PATH template (tpl_sprint_1, tpl_focus_3, tpl_week_7, tpl_habit_14, tpl_month_30)",
    paramHint: '{"templateId":"string","templateTitle":"string","title":"string","participantNames":["string"]}',
  },

  // Teacher-only Classroom, Homework, Exam, SmartMark & Question Bank
  {
    actionType: "create_classroom",
    roles: TEACHER_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Create a new classroom",
    paramHint: '{"name":"string","subject":"string","gradeLevel":"string"}',
  },
  {
    actionType: "regenerate_classroom_invite",
    roles: TEACHER_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Regenerate a classroom invite code",
    paramHint: '{"classroomId":"string","classroomName":"string"}',
  },
  {
    actionType: "revoke_classroom_invite",
    roles: TEACHER_ONLY,
    consumesQuota: true,
    sensitive: "sensitive",
    description: "Revoke a classroom invitation code",
    paramHint: '{"invitationId":"string","code":"string"}',
  },
  {
    actionType: "create_homework",
    roles: TEACHER_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Assign new homework in a classroom (optional metadata-only attachmentName)",
    paramHint: '{"classroomId":"string","classroomName":"string","title":"string","description":"string","dueDate":"YYYY-MM-DD","totalMarks":1..1000,"attachmentName":"filename.pdf"}',
  },
  {
    actionType: "create_exam",
    roles: TEACHER_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Create an exam in a classroom",
    paramHint: '{"classroomId":"string","classroomName":"string","title":"string","dueDate":"YYYY-MM-DD","durationMinutes":5..300,"questions":[{"prompt":"string","options":["string"],"correctAnswer":"string","marks":1..100,"isMcq":bool}]}',
  },
  {
    actionType: "grade_exam_submission",
    roles: TEACHER_ONLY,
    consumesQuota: true,
    sensitive: "sensitive",
    description: "Grade a student exam submission",
    paramHint: '{"submissionId":"string","manualMarks":number}',
  },
  {
    actionType: "create_smartmark_assignment",
    roles: TEACHER_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Create a SmartMark assignment",
    paramHint: '{"classroomId":"string","classroomName":"string","title":"string","subject":"string","type":"MCQ"|"THEORETICAL"|"FILE_ASSIGNMENT","totalMarks":1..1000,"dueDate":"YYYY-MM-DD","markSchemeSummary":"string"}',
  },
  {
    actionType: "save_smartmark_mark_scheme",
    roles: TEACHER_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Save a SmartMark mark scheme",
    paramHint: '{"assignmentId":"string","assignmentTitle":"string","summary":"string","questions":[{"prompt":"string","expectedAnswer":"string","maxMarks":number,"isMcq":bool}]}',
  },
  {
    actionType: "run_smartmark_ai_grade",
    roles: TEACHER_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Run SmartMark AI grading on a student submission",
    paramHint: '{"assignmentId":"string","assignmentTitle":"string","submissionId":"string","studentName":"string","extractedText":"string"}',
  },
  {
    actionType: "override_smartmark_score",
    roles: TEACHER_ONLY,
    consumesQuota: true,
    sensitive: "sensitive",
    description: "Override a SmartMark submission score and teacher note",
    paramHint: '{"assignmentId":"string","assignmentTitle":"string","submissionId":"string","studentName":"string","newMarks":number,"teacherNote":"string"}',
  },
  {
    actionType: "release_smartmark_submission",
    roles: TEACHER_ONLY,
    consumesQuota: true,
    sensitive: "sensitive",
    description: "Release a graded SmartMark submission to the student",
    paramHint: '{"assignmentId":"string","assignmentTitle":"string","submissionId":"string","studentName":"string"}',
  },
  {
    actionType: "add_smartmark_submission",
    roles: STUDENT_AND_TEACHER,
    consumesQuota: true,
    sensitive: "standard",
    description: "Create a SmartMark submission record (teachers for classroom members; students for self only; optional metadata-only fileName)",
    paramHint: '{"assignmentId":"string","assignmentTitle":"string","studentId":"string","studentName":"string","fileName":"filename.pdf"}',
  },
  {
    actionType: "attach_smartmark_file_metadata",
    roles: TEACHER_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Record SmartMark file metadata (no binary upload; max 10 MB; PDF/PNG/JPG/JPEG/DOC/DOCX)",
    paramHint: '{"assignmentId":"string","assignmentTitle":"string","role":"mark_scheme|assignment_brief|question_paper|rubric|reference","fileName":"filename.pdf","mimeType":"application/pdf","sizeBytes":1..10485760}',
  },
  {
    actionType: "add_question_bank_entry",
    roles: TEACHER_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Add a question to the teacher question bank",
    paramHint: '{"subject":"string","topic":"string","difficulty":"easy"|"medium"|"hard","prompt":"string","answer":"string","marks":0.5..100}',
  },

  // Parent-Student linking & monitoring (Parents remain strictly read-only on student tasks/academics)
  {
    actionType: "create_parent_invite",
    roles: PARENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Generate a 24h invitation code to link a student account",
    paramHint: '{"studentUsername":"string"}',
  },
  {
    actionType: "approve_parent_invite",
    roles: STUDENT_ONLY,
    consumesQuota: true,
    sensitive: "sensitive",
    description: "Approve a parent linking code",
    paramHint: '{"code":"string"}',
  },
  {
    actionType: "revoke_parent_link",
    roles: PARENT_AND_STUDENT,
    consumesQuota: true,
    sensitive: "sensitive",
    description: "Revoke a parent-student monitoring link",
    paramHint: '{"linkId":"string","studentName":"string"}',
  },
  {
    actionType: "acknowledge_low_mark_alert",
    roles: PARENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Acknowledge a low-mark alert",
    paramHint: '{"alertId":"string"}',
  },
  {
    actionType: "generate_weekly_parent_report",
    roles: PARENT_ONLY,
    consumesQuota: true,
    sensitive: "standard",
    description: "Generate a weekly summary report for a linked student",
    paramHint: '{"studentId":"string"}',
  },
];

const ACTION_BY_TYPE = new Map<string, VoltActionDefinition>(
  VOLT_ACTION_CATALOG.map((d) => [d.actionType, d]),
);

const ACTION_ALIASES: Record<string, string> = {
  add_task: "create_task",
  create_planner_task: "create_task",
  planner_action: "create_task",
  change_theme: "set_theme",
  switch_theme: "set_theme",
  deactivate_path_lock: "open_path_lock_deactivate",
  disable_path_lock: "open_path_lock_deactivate",
  turn_off_path_lock: "open_path_lock_deactivate",
  mark_all_read: "mark_all_notifications_read",
  submit_smartmark: "add_smartmark_submission",
  create_smartmark_submission: "add_smartmark_submission",
  attach_smartmark_file: "attach_smartmark_file_metadata",
  clear_chat_history: "clear_volt_history",
  clear_conversation: "clear_volt_history",
  open_screen: "navigate_to_screen",
  go_to_screen: "navigate_to_screen",
  open_tab: "navigate_to_screen",
  get_summary: "query_path_summary",
  read_summary: "query_path_summary",
  launch_challenge_template: "create_challenge_from_template",
  start_challenge_template: "create_challenge_from_template",
};

export function canonicalizeActionType(raw: string): string {
  const clean = raw.trim().toLowerCase().slice(0, 64);
  return ACTION_ALIASES[clean] ?? clean;
}

export function getActionDefinition(rawActionType: string): VoltActionDefinition | null {
  return ACTION_BY_TYPE.get(canonicalizeActionType(rawActionType)) ?? null;
}

export function getAllowedActionsForRole(role: VoltRole): VoltActionDefinition[] {
  return VOLT_ACTION_CATALOG.filter((def) => def.roles.includes(role));
}

export function isActionAllowedForRole(role: VoltRole | null | undefined, rawActionType: string): boolean {
  if (role !== "student" && role !== "teacher" && role !== "parent") return false;
  const def = getActionDefinition(rawActionType);
  if (!def) return false;
  return def.roles.includes(role);
}

export function doesActionConsumeQuota(rawActionType: string): boolean {
  const def = getActionDefinition(rawActionType);
  return def ? def.consumesQuota : true;
}

export function buildCompactActionCatalogPrompt(role: VoltRole): string {
  const allowed = getAllowedActionsForRole(role);
  return allowed
    .map((a) => `- ${a.actionType}: ${a.description} params=${a.paramHint}`)
    .join("\n");
}

const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function cleanStr(val: unknown, maxLen: number): string | undefined {
  if (typeof val !== "string") return undefined;
  const trimmed = val.replace(CONTROL_CHAR_RE, " ").trim();
  return trimmed ? trimmed.slice(0, maxLen) : undefined;
}

function cleanBool(val: unknown): boolean | undefined {
  return typeof val === "boolean" ? val : undefined;
}

function cleanNum(val: unknown, min: number, max: number): number | undefined {
  const num = typeof val === "number" ? val : typeof val === "string" ? Number(val) : NaN;
  if (!Number.isFinite(num)) return undefined;
  return Math.max(min, Math.min(max, num));
}

function cleanInt(val: unknown, min: number, max: number): number | undefined {
  const n = cleanNum(val, min, max);
  return n === undefined ? undefined : Math.round(n);
}

const ALLOWED_TASK_DURATION_MINUTES = new Set([60, 120, 180, 240]);
const SMARTMARK_MAX_FILE_BYTES = 10 * 1024 * 1024;
const SMARTMARK_ALLOWED_EXTS = new Set(["pdf", "png", "jpg", "jpeg", "doc", "docx"]);
const SMARTMARK_FILE_ROLES = new Set(["mark_scheme", "assignment_brief", "question_paper", "rubric", "reference"]);
const NAV_DESTINATIONS = new Set([
  "home", "insights", "lock", "groups", "profile", "settings", "planner", "study_plan",
  "classrooms", "challenges", "notifications", "search", "scanner", "achievements",
  "classes", "assignments", "smartmark", "question_bank", "children", "progress",
]);
const QUERY_TOPICS = new Set([
  "overview", "notifications", "settings", "sync_status",
  "tasks", "focus_progress", "study_plans", "challenges", "classrooms", "friends", "groups", "path_lock",
  "smartmark", "question_bank", "pending_grading",
  "linked_children", "low_mark_alerts", "weekly_reports",
]);

function cleanSafeFileName(val: unknown, requireSmartMarkExt: boolean): string | null | undefined {
  if (val === undefined || val === null) return undefined;
  const raw = cleanStr(val, 200);
  if (!raw) return undefined;
  // Reject URLs, URI schemes, or path traversal — metadata-only names must never fake hosted files.
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw) || raw.includes(":") || raw.includes("..")) return null;
  const base = raw.split(/[\\/]/).pop()?.trim() ?? "";
  if (!base || base === "." || base === "..") return null;
  if (requireSmartMarkExt) {
    const dot = base.lastIndexOf(".");
    if (dot <= 0 || dot === base.length - 1) return null;
    const ext = base.slice(dot + 1).toLowerCase();
    if (!SMARTMARK_ALLOWED_EXTS.has(ext)) return null;
  }
  return base.slice(0, 120);
}

function cleanStrictIntInRange(val: unknown, min: number, max: number): number | null {
  if (typeof val === "boolean" || val === null || val === undefined) return null;
  if (typeof val === "string" && !val.trim()) return null;
  const num = typeof val === "number" ? val : typeof val === "string" ? Number(val.trim()) : NaN;
  if (!Number.isFinite(num) || !Number.isInteger(num)) return null;
  if (num < min || num > max) return null;
  return num;
}

function cleanStrictTaskDuration(val: unknown): number | null {
  const num = cleanStrictIntInRange(val, 60, 240);
  if (num === null) return null;
  return ALLOWED_TASK_DURATION_MINUTES.has(num) ? num : null;
}

function normalizeThemeMode(val: unknown): "DARK" | "LIGHT" | "SYSTEM" | undefined {
  if (typeof val !== "string") return undefined;
  const trimmed = val.trim();
  const upper = trimmed.toUpperCase();
  if (
    upper === "DARK" || upper === "BLACK" || upper === "NIGHT" ||
    upper === "SOMBRE" || upper === "NOIR" || upper === "NUIT" ||
    /^(ال)?(داكن|مظلم|أسود|اسود|ليلي|غامق)$/.test(trimmed)
  ) return "DARK";
  if (
    upper === "LIGHT" || upper === "WHITE" || upper === "DAY" ||
    upper === "CLAIR" || upper === "BLANC" || upper === "JOUR" ||
    /^(ال)?(فاتح|أبيض|ابيض|نهاري|مضيء|مضئ)$/.test(trimmed)
  ) return "LIGHT";
  if (
    upper === "SYSTEM" || upper === "AUTO" || upper === "DEFAULT" ||
    upper === "SYSTÈME" || upper === "SYSTEME" ||
    /^(ال)?(نظام|تلقائي|تلقائى|افتراضي|افتراضى)$/.test(trimmed)
  ) return "SYSTEM";
  return undefined;
}

function normalizeLanguageCode(val: unknown): "EN" | "AR" | "FR" | undefined {
  if (typeof val !== "string") return undefined;
  const trimmed = val.trim();
  const upper = trimmed.toUpperCase();
  if (
    upper === "EN" || upper === "ENGLISH" || upper === "ANGLAIS" ||
    /^(اللغة\s+)?(ال)?(إنجليزي|انجليزي|إنجليزية|انجليزية|إنكليزي)$/.test(trimmed)
  ) return "EN";
  if (
    upper === "AR" || upper === "ARABIC" || upper === "ARABE" ||
    /^(اللغة\s+)?(ال)?(عربي|عربى|عربية|عربيه)$/.test(trimmed)
  ) return "AR";
  if (
    upper === "FR" || upper === "FRENCH" || upper === "FRANÇAIS" || upper === "FRANCAIS" ||
    /^(اللغة\s+)?(ال)?(فرنسي|فرنسى|فرنسية|فرنسيه)$/.test(trimmed)
  ) return "FR";
  return undefined;
}

function cleanStringArray(val: unknown, maxItems: number, maxLen: number): string[] | undefined {
  if (!Array.isArray(val)) return undefined;
  const out: string[] = [];
  for (const item of val) {
    const s = cleanStr(item, maxLen);
    if (s) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

function parseRawParamsObject(rawParamsJson: unknown, fallbackTaskTitle: unknown): Record<string, unknown> {
  if (rawParamsJson && typeof rawParamsJson === "object" && !Array.isArray(rawParamsJson)) {
    return rawParamsJson as Record<string, unknown>;
  }
  if (typeof rawParamsJson === "string" && rawParamsJson.trim()) {
    const trimmed = rawParamsJson.trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        // Fallback below
      }
    }
    return { title: trimmed };
  }
  if (typeof fallbackTaskTitle === "string" && fallbackTaskTitle.trim()) {
    return { title: fallbackTaskTitle.trim() };
  }
  return {};
}

function sanitizeNormalizedParams(
  actionType: string,
  raw: Record<string, unknown>,
): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};

  switch (actionType) {
    case "set_theme": {
      const mode = normalizeThemeMode(raw.themeMode ?? raw.theme ?? raw.mode ?? raw.title);
      if (!mode) return null;
      out.themeMode = mode;
      return out;
    }
    case "update_appearance":
    case "update_settings": {
      const themeMode = normalizeThemeMode(raw.themeMode ?? raw.theme);
      if (themeMode) out.themeMode = themeMode;
      const contrast = cleanStr(raw.contrast, 24)?.toUpperCase();
      if (contrast === "STANDARD" || contrast === "HIGH_CONTRAST") out.contrast = contrast;
      const density = cleanStr(raw.density, 24)?.toUpperCase();
      if (density === "COMFORTABLE" || density === "COMPACT") out.density = density;
      const motion = cleanStr(raw.motion, 16)?.toUpperCase();
      if (motion === "FULL" || motion === "REDUCE") out.motion = motion;
      const language = normalizeLanguageCode(raw.language);
      if (language) out.language = language;
      if (actionType === "update_settings") {
        const boolKeys = [
          "soundEffectsEnabled",
          "achievementSoundEnabled",
          "focusSoundEnabled",
          "pushNotificationsEnabled",
          "homeworkAlertsEnabled",
          "lowMarkAlertsEnabled",
          "weeklyParentDigestEnabled",
          "offlineModeEnabled",
        ] as const;
        for (const k of boolKeys) {
          const b = cleanBool(raw[k]);
          if (b !== undefined) out[k] = b;
        }
        const dailyGoalMinutes = cleanInt(raw.dailyGoalMinutes, 15, 720);
        if (dailyGoalMinutes !== undefined) out.dailyGoalMinutes = dailyGoalMinutes;
        const focusTimerMinutes = cleanInt(raw.focusTimerMinutes, 5, 180);
        if (focusTimerMinutes !== undefined) out.focusTimerMinutes = focusTimerMinutes;
        const breakTimerMinutes = cleanInt(raw.breakTimerMinutes, 1, 60);
        if (breakTimerMinutes !== undefined) out.breakTimerMinutes = breakTimerMinutes;
      }
      return Object.keys(out).length > 0 ? out : null;
    }
    case "update_privacy_settings": {
      const vis = cleanStr(raw.profileVisibility, 16)?.toLowerCase();
      if (vis === "friends" || vis === "public" || vis === "private") out.profileVisibility = vis;
      const allow = cleanBool(raw.allowFriendRequests);
      if (allow !== undefined) out.allowFriendRequests = allow;
      const ws = cleanStr(raw.weekStartsOn, 16)?.toLowerCase();
      if (ws === "saturday" || ws === "sunday" || ws === "monday") out.weekStartsOn = ws;
      return Object.keys(out).length > 0 ? out : null;
    }
    case "update_profile": {
      const fullName = cleanStr(raw.fullName, 100);
      if (fullName) out.fullName = fullName;
      const email = cleanStr(raw.email, 160);
      if (email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) out.email = email;
      return Object.keys(out).length > 0 ? out : null;
    }
    case "update_notification_preferences": {
      const boolKeys = [
        "pushEnabled",
        "inAppEnabled",
        "homeworkAlerts",
        "examAlerts",
        "smartMarkReleases",
        "challengeInvites",
        "friendRequests",
        "classroomChat",
        "parentLowMarkAlerts",
        "weeklyDigest",
        "pathLockEvents",
        "quietHoursEnabled",
      ] as const;
      for (const k of boolKeys) {
        const b = cleanBool(raw[k]);
        if (b !== undefined) out[k] = b;
      }
      const qs = cleanStr(raw.quietStart, 8);
      if (qs && TIME_RE.test(qs)) out.quietStart = qs;
      const qe = cleanStr(raw.quietEnd, 8);
      if (qe && TIME_RE.test(qe)) out.quietEnd = qe;
      return Object.keys(out).length > 0 ? out : null;
    }
    case "mark_notification_read": {
      const notificationId = cleanStr(raw.notificationId, 128);
      const matchTitle = cleanStr(raw.matchTitle ?? raw.title, 120);
      if (notificationId) out.notificationId = notificationId;
      if (matchTitle) out.matchTitle = matchTitle;
      return Object.keys(out).length > 0 ? out : null;
    }
    case "revoke_session": {
      const sessionId = cleanStr(raw.sessionId, 128);
      if (!sessionId) return null;
      out.sessionId = sessionId;
      return out;
    }
    case "verify_backup": {
      const backupId = cleanStr(raw.backupId, 128);
      if (backupId) out.backupId = backupId;
      return out;
    }
    case "block_user":
    case "unblock_user": {
      const userId = cleanStr(raw.userId, 128);
      const username = cleanStr(raw.username, 64);
      if (!userId && !username) return null;
      if (userId) out.userId = userId;
      if (username) out.username = username;
      if (actionType === "block_user") {
        const reason = cleanStr(raw.reason, 160);
        if (reason) out.reason = reason;
      }
      return out;
    }
    case "create_task": {
      const title = cleanStr(raw.title, 120);
      if (!title) return null;
      out.title = title;
      const subject = cleanStr(raw.subject, 80);
      if (subject) out.subject = subject;
      const scheduledDate = cleanStr(raw.scheduledDate ?? raw.date, 16);
      if (scheduledDate && DATE_RE.test(scheduledDate)) out.scheduledDate = scheduledDate;
      const startTime = cleanStr(raw.startTime, 8);
      if (startTime && TIME_RE.test(startTime)) out.startTime = startTime;
      if (raw.durationMinutes !== undefined && raw.durationMinutes !== null) {
        const durationMinutes = cleanStrictTaskDuration(raw.durationMinutes);
        if (durationMinutes === null) return null;
        out.durationMinutes = durationMinutes;
      }
      const isRequired = cleanBool(raw.isRequired);
      if (isRequired !== undefined) out.isRequired = isRequired;
      const notes = cleanStr(raw.notes, 500);
      if (notes) out.notes = notes;
      return out;
    }
    case "update_task": {
      const taskId = cleanStr(raw.taskId, 128);
      const matchTitle = cleanStr(raw.matchTitle, 120);
      if (taskId) out.taskId = taskId;
      if (matchTitle) out.matchTitle = matchTitle;
      const title = cleanStr(raw.title, 120);
      if (title) out.title = title;
      const subject = cleanStr(raw.subject, 80);
      if (subject) out.subject = subject;
      const scheduledDate = cleanStr(raw.scheduledDate ?? raw.date, 16);
      if (scheduledDate && DATE_RE.test(scheduledDate)) out.scheduledDate = scheduledDate;
      const startTime = cleanStr(raw.startTime, 8);
      if (startTime && TIME_RE.test(startTime)) out.startTime = startTime;
      if (raw.durationMinutes !== undefined && raw.durationMinutes !== null) {
        const durationMinutes = cleanStrictTaskDuration(raw.durationMinutes);
        if (durationMinutes === null) return null;
        out.durationMinutes = durationMinutes;
      }
      const isRequired = cleanBool(raw.isRequired);
      if (isRequired !== undefined) out.isRequired = isRequired;
      if (typeof raw.notes === "string") out.notes = raw.notes.replace(CONTROL_CHAR_RE, " ").trim().slice(0, 500);
      return (taskId || matchTitle) && Object.keys(out).length > 1 ? out : null;
    }
    case "complete_task":
    case "uncomplete_task":
    case "delete_task":
    case "select_focus_task": {
      const taskId = cleanStr(raw.taskId, 128);
      const matchTitle = cleanStr(raw.matchTitle ?? raw.title, 120);
      if (!taskId && !matchTitle) return null;
      if (taskId) out.taskId = taskId;
      if (matchTitle) out.matchTitle = matchTitle;
      return out;
    }
    case "start_planner_day": {
      const taskId = cleanStr(raw.taskId, 128);
      const matchTitle = cleanStr(raw.matchTitle ?? raw.title, 120);
      if (taskId) out.taskId = taskId;
      if (matchTitle) out.matchTitle = matchTitle;
      return out;
    }
    case "dismiss_planner_suggestion": {
      const suggestionKey = cleanStr(raw.suggestionKey, 120);
      if (!suggestionKey) return null;
      out.suggestionKey = suggestionKey;
      return out;
    }
    case "claim_freedom_reward": {
      const rewardId = cleanStr(raw.rewardId, 128);
      if (rewardId) out.rewardId = rewardId;
      return out;
    }
    case "record_focus_session": {
      const subject = cleanStr(raw.subject, 80) ?? "Focus Session";
      const completedMinutes = cleanInt(raw.completedMinutes ?? raw.minutes, 1, 360);
      if (completedMinutes === undefined) return null;
      const plannedMinutes = cleanInt(raw.plannedMinutes, 1, 360) ?? completedMinutes;
      out.subject = subject;
      out.plannedMinutes = plannedMinutes;
      out.completedMinutes = completedMinutes;
      out.completed = cleanBool(raw.completed) ?? true;
      return out;
    }
    case "create_study_plan": {
      const title = cleanStr(raw.title, 120);
      if (!title) return null;
      out.title = title;
      const examDate = cleanStr(raw.examDate, 16);
      if (examDate && DATE_RE.test(examDate)) out.examDate = examDate;
      const subjects = cleanStringArray(raw.subjects, 12, 60);
      if (subjects && subjects.length > 0) out.subjects = subjects;
      const dailyMinutes = cleanInt(raw.dailyMinutes, 15, 600);
      if (dailyMinutes !== undefined) out.dailyMinutes = dailyMinutes;
      return out;
    }
    case "toggle_study_plan_item": {
      const planId = cleanStr(raw.planId, 128);
      const itemId = cleanStr(raw.itemId, 128);
      const matchTitle = cleanStr(raw.matchTitle ?? raw.title, 120);
      if (!itemId && !matchTitle) return null;
      if (planId) out.planId = planId;
      if (itemId) out.itemId = itemId;
      if (matchTitle) out.matchTitle = matchTitle;
      return out;
    }
    case "toggle_study_plan_topic": {
      const topicId = cleanStr(raw.topicId, 128);
      const matchTitle = cleanStr(raw.matchTitle ?? raw.title, 120);
      if (!topicId && !matchTitle) return null;
      if (topicId) out.topicId = topicId;
      if (matchTitle) out.matchTitle = matchTitle;
      return out;
    }
    case "toggle_revision_recommendation": {
      const recommendationId = cleanStr(raw.recommendationId, 128);
      const matchTitle = cleanStr(raw.matchTitle ?? raw.title, 120);
      if (!recommendationId && !matchTitle) return null;
      if (recommendationId) out.recommendationId = recommendationId;
      if (matchTitle) out.matchTitle = matchTitle;
      return out;
    }
    case "update_app_restriction": {
      const appId = cleanStr(raw.appId, 64)?.toLowerCase();
      if (!appId) return null;
      out.appId = appId;
      const enabled = cleanBool(raw.enabled);
      if (enabled !== undefined) out.enabled = enabled;
      const mode = cleanStr(raw.mode, 24)?.toUpperCase();
      if (mode === "FULL_APP" || mode === "SELECTIVE") out.mode = mode;
      const blockedFeatures = cleanStringArray(raw.blockedFeatures, 20, 64);
      if (blockedFeatures) out.blockedFeatures = blockedFeatures;
      const keepAllowed = cleanBool(raw.keepAllowed);
      if (keepAllowed !== undefined) out.keepAllowed = keepAllowed;
      return out;
    }
    case "update_path_lock_schedule": {
      const enabled = cleanBool(raw.enabled);
      if (enabled !== undefined) out.enabled = enabled;
      const start = cleanStr(raw.start, 8);
      if (start && TIME_RE.test(start)) out.start = start;
      const end = cleanStr(raw.end, 8);
      if (end && TIME_RE.test(end)) out.end = end;
      return Object.keys(out).length > 0 ? out : null;
    }
    case "join_classroom_by_code":
    case "join_group_by_code":
    case "approve_parent_invite": {
      const code = cleanStr(raw.code, 32)?.toUpperCase();
      if (!code) return null;
      out.code = code;
      return out;
    }
    case "send_classroom_message": {
      const text = cleanStr(raw.text ?? raw.message, 1000);
      const attachmentName = cleanSafeFileName(raw.attachmentName, false);
      if (attachmentName === null) return null;
      if (!text && !attachmentName) return null;
      const classroomId = cleanStr(raw.classroomId, 128);
      const classroomName = cleanStr(raw.classroomName, 120);
      if (!classroomId && !classroomName) return null;
      if (classroomId) out.classroomId = classroomId;
      if (classroomName) out.classroomName = classroomName;
      if (text) out.text = text;
      if (attachmentName) out.attachmentName = attachmentName;
      return out;
    }
    case "submit_homework": {
      const classroomId = cleanStr(raw.classroomId, 128);
      const classroomName = cleanStr(raw.classroomName, 120);
      const homeworkId = cleanStr(raw.homeworkId, 128);
      const homeworkTitle = cleanStr(raw.homeworkTitle ?? raw.title, 120);
      if (!homeworkId && !homeworkTitle) return null;
      if (classroomId) out.classroomId = classroomId;
      if (classroomName) out.classroomName = classroomName;
      if (homeworkId) out.homeworkId = homeworkId;
      if (homeworkTitle) out.homeworkTitle = homeworkTitle;
      // Deliberately never accept client/model-supplied earnedMarks
      return out;
    }
    case "submit_exam": {
      const classroomId = cleanStr(raw.classroomId, 128);
      const classroomName = cleanStr(raw.classroomName, 120);
      const examId = cleanStr(raw.examId, 128);
      const examTitle = cleanStr(raw.examTitle ?? raw.title, 120);
      if (!examId && !examTitle) return null;
      if (classroomId) out.classroomId = classroomId;
      if (classroomName) out.classroomName = classroomName;
      if (examId) out.examId = examId;
      if (examTitle) out.examTitle = examTitle;
      if (raw.answers && typeof raw.answers === "object" && !Array.isArray(raw.answers)) {
        const answers: Record<string, string> = {};
        let count = 0;
        for (const [k, v] of Object.entries(raw.answers as Record<string, unknown>)) {
          if (count >= 50) break;
          const ck = cleanStr(k, 64);
          const cv = cleanStr(v, 500);
          if (ck && cv !== undefined) {
            answers[ck] = cv;
            count += 1;
          }
        }
        out.answers = answers;
      }
      return out;
    }
    case "mark_rank_event_viewed": {
      const eventId = cleanStr(raw.eventId, 128);
      if (!eventId) return null;
      out.eventId = eventId;
      return out;
    }
    case "add_friend": {
      const username = cleanStr(raw.username, 64);
      if (!username) return null;
      out.username = username;
      return out;
    }
    case "respond_friend_request": {
      const userId = cleanStr(raw.userId, 128);
      const username = cleanStr(raw.username, 64);
      const accept = cleanBool(raw.accept);
      if ((!userId && !username) || accept === undefined) return null;
      if (userId) out.userId = userId;
      if (username) out.username = username;
      out.accept = accept;
      return out;
    }
    case "remove_friend": {
      const userId = cleanStr(raw.userId, 128);
      const username = cleanStr(raw.username, 64);
      if (!userId && !username) return null;
      if (userId) out.userId = userId;
      if (username) out.username = username;
      return out;
    }
    case "create_group": {
      const name = cleanStr(raw.name ?? raw.title, 100);
      if (!name) return null;
      out.name = name;
      const description = cleanStr(raw.description, 300);
      if (description) out.description = description;
      return out;
    }
    case "regenerate_group_invite": {
      const groupId = cleanStr(raw.groupId, 128);
      const groupName = cleanStr(raw.groupName ?? raw.name, 100);
      if (!groupId && !groupName) return null;
      if (groupId) out.groupId = groupId;
      if (groupName) out.groupName = groupName;
      return out;
    }
    case "create_challenge": {
      const title = cleanStr(raw.title, 120);
      if (!title) return null;
      out.title = title;
      const format = cleanStr(raw.format, 16);
      out.format = format === "1v1" || format === "1v1v1" || format === "1v1v1v1" ? format : "1v1";
      out.durationDays = cleanInt(raw.durationDays, 1, 30) ?? 7;
      const participants = cleanStringArray(raw.participantNames, 6, 80);
      if (participants) out.participantNames = participants;
      return out;
    }
    case "create_challenge_from_template": {
      const templateId = cleanStr(raw.templateId, 64);
      const templateTitle = cleanStr(raw.templateTitle, 100);
      if (!templateId && !templateTitle) return null;
      if (templateId) out.templateId = templateId;
      if (templateTitle) out.templateTitle = templateTitle;
      const title = cleanStr(raw.title, 120);
      if (title) out.title = title;
      const participants = cleanStringArray(raw.participantNames, 6, 80);
      if (participants) out.participantNames = participants;
      return out;
    }
    case "navigate_to_screen": {
      const dest = cleanStr(raw.destination ?? raw.screen, 40)?.toLowerCase().replaceAll("-", "_").replaceAll(" ", "_");
      if (!dest || !NAV_DESTINATIONS.has(dest)) return null;
      out.destination = dest;
      return out;
    }
    case "query_path_summary": {
      const topic = cleanStr(raw.topic, 40)?.toLowerCase().replaceAll("-", "_").replaceAll(" ", "_") ?? "overview";
      if (!QUERY_TOPICS.has(topic)) return null;
      out.topic = topic;
      return out;
    }
    case "add_smartmark_submission": {
      const assignmentId = cleanStr(raw.assignmentId, 128);
      const assignmentTitle = cleanStr(raw.assignmentTitle ?? raw.title, 120);
      if (!assignmentId && !assignmentTitle) return null;
      const studentId = cleanStr(raw.studentId, 128);
      if (studentId && studentId.toLowerCase().startsWith("stu_")) return null;
      const studentName = cleanStr(raw.studentName, 100);
      const fileName = cleanSafeFileName(raw.fileName, true);
      if (fileName === null) return null;
      if (assignmentId) out.assignmentId = assignmentId;
      if (assignmentTitle) out.assignmentTitle = assignmentTitle;
      if (studentId) out.studentId = studentId;
      if (studentName) out.studentName = studentName;
      if (fileName) out.fileName = fileName;
      return out;
    }
    case "attach_smartmark_file_metadata": {
      const assignmentId = cleanStr(raw.assignmentId, 128);
      const assignmentTitle = cleanStr(raw.assignmentTitle ?? raw.title, 120);
      if (!assignmentId && !assignmentTitle) return null;
      const fileName = cleanSafeFileName(raw.fileName, true);
      if (!fileName) return null;
      const role = cleanStr(raw.role, 32)?.toLowerCase() ?? "mark_scheme";
      if (!SMARTMARK_FILE_ROLES.has(role)) return null;
      const sizeBytes = cleanStrictIntInRange(raw.sizeBytes, 1, SMARTMARK_MAX_FILE_BYTES);
      if (sizeBytes === null) return null;
      const mimeType = cleanStr(raw.mimeType, 100) ?? "application/octet-stream";
      if (assignmentId) out.assignmentId = assignmentId;
      if (assignmentTitle) out.assignmentTitle = assignmentTitle;
      out.role = role;
      out.fileName = fileName;
      out.mimeType = mimeType;
      out.sizeBytes = sizeBytes;
      return out;
    }
    case "create_classroom": {
      const name = cleanStr(raw.name ?? raw.title, 100);
      if (!name) return null;
      out.name = name;
      out.subject = cleanStr(raw.subject, 80) ?? "General";
      const gradeLevel = cleanStr(raw.gradeLevel, 40);
      if (gradeLevel) out.gradeLevel = gradeLevel;
      return out;
    }
    case "regenerate_classroom_invite": {
      const classroomId = cleanStr(raw.classroomId, 128);
      const classroomName = cleanStr(raw.classroomName, 120);
      if (!classroomId && !classroomName) return null;
      if (classroomId) out.classroomId = classroomId;
      if (classroomName) out.classroomName = classroomName;
      return out;
    }
    case "revoke_classroom_invite": {
      const invitationId = cleanStr(raw.invitationId, 128);
      const code = cleanStr(raw.code, 32)?.toUpperCase();
      if (!invitationId && !code) return null;
      if (invitationId) out.invitationId = invitationId;
      if (code) out.code = code;
      return out;
    }
    case "create_homework": {
      const title = cleanStr(raw.title, 120);
      const classroomId = cleanStr(raw.classroomId, 128);
      const classroomName = cleanStr(raw.classroomName, 120);
      const attachmentName = cleanSafeFileName(raw.attachmentName, false);
      if (attachmentName === null) return null;
      if (!title || (!classroomId && !classroomName)) return null;
      if (classroomId) out.classroomId = classroomId;
      if (classroomName) out.classroomName = classroomName;
      out.title = title;
      const description = cleanStr(raw.description, 500);
      if (description) out.description = description;
      const dueDate = cleanStr(raw.dueDate, 16);
      if (dueDate && DATE_RE.test(dueDate)) out.dueDate = dueDate;
      out.totalMarks = cleanNum(raw.totalMarks, 1, 1000) ?? 100;
      if (attachmentName) out.attachmentName = attachmentName;
      return out;
    }
    case "create_exam": {
      const title = cleanStr(raw.title, 120);
      const classroomId = cleanStr(raw.classroomId, 128);
      const classroomName = cleanStr(raw.classroomName, 120);
      if (!title || (!classroomId && !classroomName)) return null;
      if (classroomId) out.classroomId = classroomId;
      if (classroomName) out.classroomName = classroomName;
      out.title = title;
      const dueDate = cleanStr(raw.dueDate, 16);
      if (dueDate && DATE_RE.test(dueDate)) out.dueDate = dueDate;
      if (raw.durationMinutes !== undefined && raw.durationMinutes !== null) {
        const duration = cleanStrictIntInRange(raw.durationMinutes, 5, 300);
        if (duration === null) return null;
        out.durationMinutes = duration;
      } else {
        out.durationMinutes = 45;
      }
      if (Array.isArray(raw.questions)) {
        const qs = raw.questions.slice(0, 30).map((q, idx) => {
          const rec = (q && typeof q === "object" ? q : {}) as Record<string, unknown>;
          const prompt = cleanStr(rec.prompt, 300);
          if (!prompt) return null;
          return {
            id: cleanStr(rec.id, 64) ?? `q${idx + 1}`,
            prompt,
            options: cleanStringArray(rec.options, 6, 120) ?? [],
            correctAnswer: cleanStr(rec.correctAnswer, 120) ?? "",
            marks: cleanNum(rec.marks, 0.5, 100) ?? 1,
            isMcq: cleanBool(rec.isMcq) ?? true,
          };
        }).filter(Boolean);
        out.questions = qs;
      }
      return out;
    }
    case "grade_exam_submission": {
      const submissionId = cleanStr(raw.submissionId, 128);
      const manualMarks = cleanNum(raw.manualMarks, 0, 1000);
      if (!submissionId || manualMarks === undefined) return null;
      out.submissionId = submissionId;
      out.manualMarks = manualMarks;
      return out;
    }
    case "create_smartmark_assignment": {
      const title = cleanStr(raw.title, 120);
      const classroomId = cleanStr(raw.classroomId, 128);
      const classroomName = cleanStr(raw.classroomName, 120);
      if (!title || (!classroomId && !classroomName)) return null;
      if (classroomId) out.classroomId = classroomId;
      if (classroomName) out.classroomName = classroomName;
      out.title = title;
      out.subject = cleanStr(raw.subject, 80) ?? "General";
      const t = cleanStr(raw.type, 24)?.toUpperCase();
      out.type = t === "MCQ" || t === "THEORETICAL" || t === "FILE_ASSIGNMENT" ? t : "THEORETICAL";
      out.totalMarks = cleanNum(raw.totalMarks, 1, 1000) ?? 100;
      const dueDate = cleanStr(raw.dueDate, 16);
      if (dueDate && DATE_RE.test(dueDate)) out.dueDate = dueDate;
      const summary = cleanStr(raw.markSchemeSummary, 500);
      if (summary) out.markSchemeSummary = summary;
      return out;
    }
    case "save_smartmark_mark_scheme": {
      const assignmentId = cleanStr(raw.assignmentId, 128);
      const assignmentTitle = cleanStr(raw.assignmentTitle ?? raw.title, 120);
      if (!assignmentId && !assignmentTitle) return null;
      if (assignmentId) out.assignmentId = assignmentId;
      if (assignmentTitle) out.assignmentTitle = assignmentTitle;
      const summary = cleanStr(raw.summary, 500) ?? "";
      out.summary = summary;
      if (Array.isArray(raw.questions)) {
        out.questions = raw.questions.slice(0, 30).map((q, idx) => {
          const rec = (q && typeof q === "object" ? q : {}) as Record<string, unknown>;
          const prompt = cleanStr(rec.prompt, 300);
          if (!prompt) return null;
          return {
            number: idx + 1,
            prompt,
            expectedAnswer: cleanStr(rec.expectedAnswer, 400) ?? "",
            maxMarks: cleanNum(rec.maxMarks, 0.5, 100) ?? 1,
            isMcq: cleanBool(rec.isMcq) ?? false,
          };
        }).filter(Boolean);
      }
      return out;
    }
    case "run_smartmark_ai_grade": {
      const assignmentId = cleanStr(raw.assignmentId, 128);
      const assignmentTitle = cleanStr(raw.assignmentTitle, 120);
      const submissionId = cleanStr(raw.submissionId, 128);
      const studentName = cleanStr(raw.studentName, 100);
      if ((!assignmentId && !assignmentTitle) || (!submissionId && !studentName)) return null;
      if (assignmentId) out.assignmentId = assignmentId;
      if (assignmentTitle) out.assignmentTitle = assignmentTitle;
      if (submissionId) out.submissionId = submissionId;
      if (studentName) out.studentName = studentName;
      const extractedText = cleanStr(raw.extractedText, 4000);
      if (extractedText) out.extractedText = extractedText;
      return out;
    }
    case "override_smartmark_score": {
      const assignmentId = cleanStr(raw.assignmentId, 128);
      const assignmentTitle = cleanStr(raw.assignmentTitle, 120);
      const submissionId = cleanStr(raw.submissionId, 128);
      const studentName = cleanStr(raw.studentName, 100);
      const newMarks = cleanNum(raw.newMarks, 0, 1000);
      if ((!assignmentId && !assignmentTitle) || (!submissionId && !studentName) || newMarks === undefined) return null;
      if (assignmentId) out.assignmentId = assignmentId;
      if (assignmentTitle) out.assignmentTitle = assignmentTitle;
      if (submissionId) out.submissionId = submissionId;
      if (studentName) out.studentName = studentName;
      out.newMarks = newMarks;
      out.teacherNote = cleanStr(raw.teacherNote, 400) ?? "";
      return out;
    }
    case "release_smartmark_submission": {
      const assignmentId = cleanStr(raw.assignmentId, 128);
      const assignmentTitle = cleanStr(raw.assignmentTitle, 120);
      const submissionId = cleanStr(raw.submissionId, 128);
      const studentName = cleanStr(raw.studentName, 100);
      if ((!assignmentId && !assignmentTitle) || (!submissionId && !studentName)) return null;
      if (assignmentId) out.assignmentId = assignmentId;
      if (assignmentTitle) out.assignmentTitle = assignmentTitle;
      if (submissionId) out.submissionId = submissionId;
      if (studentName) out.studentName = studentName;
      return out;
    }
    case "add_question_bank_entry": {
      const prompt = cleanStr(raw.prompt, 400);
      const answer = cleanStr(raw.answer, 400);
      if (!prompt || !answer) return null;
      out.subject = cleanStr(raw.subject, 80) ?? "General";
      out.topic = cleanStr(raw.topic, 80) ?? "General";
      const diff = cleanStr(raw.difficulty, 16)?.toLowerCase();
      out.difficulty = diff === "easy" || diff === "hard" ? diff : "medium";
      out.prompt = prompt;
      out.answer = answer;
      out.marks = cleanNum(raw.marks, 0.5, 100) ?? 2;
      return out;
    }
    case "create_parent_invite": {
      const studentUsername = cleanStr(raw.studentUsername ?? raw.username, 64);
      if (!studentUsername) return null;
      out.studentUsername = studentUsername;
      return out;
    }
    case "revoke_parent_link": {
      const linkId = cleanStr(raw.linkId, 128);
      const studentName = cleanStr(raw.studentName, 100);
      if (!linkId && !studentName) return null;
      if (linkId) out.linkId = linkId;
      if (studentName) out.studentName = studentName;
      return out;
    }
    case "acknowledge_low_mark_alert": {
      const alertId = cleanStr(raw.alertId, 128);
      if (!alertId) return null;
      out.alertId = alertId;
      return out;
    }
    case "generate_weekly_parent_report": {
      const studentId = cleanStr(raw.studentId, 128);
      if (studentId) out.studentId = studentId;
      return out;
    }
    // Parameterless actions
    case "mark_all_notifications_read":
    case "revoke_other_sessions":
    case "create_local_backup":
    case "sync_now":
    case "clear_volt_history":
    case "toggle_planner_timer_pause":
    case "reset_planner_timer":
    case "activate_path_lock":
    case "open_path_lock_deactivate":
    case "open_path_lock_permissions":
      return out;
    default:
      return null;
  }
}

function localizedThemeLabel(mode: string, lang: AppLanguageCode): string {
  const upper = mode.toUpperCase();
  if (lang === "ar") {
    if (upper === "DARK") return "الداكن";
    if (upper === "LIGHT") return "الفاتح";
    return "النظام";
  }
  if (lang === "fr") {
    if (upper === "DARK") return "sombre";
    if (upper === "LIGHT") return "clair";
    return "système";
  }
  return upper;
}

const ACTION_LABELS_BY_TYPE: Record<string, readonly [en: string, ar: string, fr: string]> = {
  set_theme: ["Switch app theme", "تغيير مظهر التطبيق", "Changer le thème"],
  update_appearance: ["Update appearance settings", "تحديث إعدادات المظهر", "Mettre à jour l'apparence"],
  update_settings: ["Update app settings", "تحديث إعدادات التطبيق", "Mettre à jour les paramètres"],
  update_privacy_settings: ["Update privacy settings", "تحديث إعدادات الخصوصية", "Mettre à jour la confidentialité"],
  update_profile: ["Update profile", "تحديث الملف الشخصي", "Mettre à jour le profil"],
  update_notification_preferences: ["Update notification preferences", "تحديث تفضيلات الإشعارات", "Mettre à jour les notifications"],
  mark_notification_read: ["Mark notification as read", "تحديد الإشعار كمقروء", "Marquer la notification comme lue"],
  mark_all_notifications_read: ["Mark all notifications as read", "تحديد كل الإشعارات كمقروءة", "Tout marquer comme lu"],
  revoke_session: ["Revoke device session", "إلغاء جلسة الجهاز", "Révoquer la session"],
  revoke_other_sessions: ["Revoke all other sessions", "إلغاء جميع الجلسات الأخرى", "Révoquer les autres sessions"],
  create_local_backup: ["Create local backup", "إنشاء نسخة احتياطية محلية", "Créer une sauvegarde locale"],
  verify_backup: ["Verify backup integrity", "التحقق من سلامة النسخة الاحتياطية", "Vérifier la sauvegarde"],
  sync_now: ["Sync data now", "مزامنة البيانات الآن", "Synchroniser maintenant"],
  block_user: ["Block user", "حظر مستخدم", "Bloquer l'utilisateur"],
  unblock_user: ["Unblock user", "إلغاء حظر مستخدم", "Débloquer l'utilisateur"],
  create_task: ["Add planner task", "إضافة مهمة للمخطط", "Ajouter une tâche"],
  update_task: ["Update planner task", "تعديل مهمة في المخطط", "Modifier la tâche"],
  complete_task: ["Complete planner task", "إكمال مهمة في المخطط", "Terminer la tâche"],
  uncomplete_task: ["Reopen planner task", "إعادة فتح مهمة", "Rouvrir la tâche"],
  delete_task: ["Delete planner task", "حذف مهمة من المخطط", "Supprimer la tâche"],
  dismiss_planner_suggestion: ["Dismiss planner suggestion", "تجاهل اقتراح المخطط", "Ignorer la suggestion"],
  claim_freedom_reward: ["Claim freedom reward", "استلام مكافأة الوقت الحر", "Réclamer la récompense"],
  record_focus_session: ["Log focus session", "تسجيل جلسة تركيز", "Enregistrer une session"],
  start_planner_day: ["Start daily planner timer", "بدء مؤقت المخطط اليومي", "Démarrer le minuteur"],
  toggle_planner_timer_pause: ["Pause or resume planner timer", "إيقاف/استئناف مؤقت المخطط", "Mettre en pause/reprendre"],
  reset_planner_timer: ["Reset planner timer", "إعادة ضبط مؤقت المخطط", "Réinitialiser le minuteur"],
  select_focus_task: ["Select active focus task", "اختيار مهمة التركيز الحالية", "Sélectionner la tâche active"],
  create_study_plan: ["Create study plan", "إنشاء خطة دراسية", "Créer un plan d'étude"],
  toggle_study_plan_item: ["Toggle study plan item", "تحديث عنصر في الخطة الدراسية", "Mettre à jour un élément"],
  toggle_study_plan_topic: ["Toggle study plan topic", "تحديث موضوع في الخطة الدراسية", "Mettre à jour un sujet"],
  toggle_revision_recommendation: ["Toggle revision recommendation", "تحديث توصية المراجعة", "Mettre à jour la révision"],
  update_app_restriction: ["Update app restriction", "تحديث قيود تطبيق", "Mettre à jour la restriction"],
  activate_path_lock: ["Activate PATH LOCK protection", "تفعيل حماية PATH LOCK", "Activer PATH LOCK"],
  update_path_lock_schedule: ["Update PATH LOCK schedule", "تحديث جدول PATH LOCK", "Mettre à jour le planning PATH LOCK"],
  open_path_lock_deactivate: ["Open PATH LOCK deactivation challenge (verification required)", "فتح شاشة تحدي إيقاف PATH LOCK (مطلوب التحقق)", "Ouvrir le défi de désactivation PATH LOCK"],
  open_path_lock_permissions: ["Open Android Accessibility Settings for PATH LOCK", "فتح إعدادات إمكانية الوصول لـ PATH LOCK", "Ouvrir l'accessibilité pour PATH LOCK"],
  join_classroom_by_code: ["Join classroom by code", "الانضمام إلى فصل عبر الرمز", "Rejoindre une classe"],
  send_classroom_message: ["Send classroom message", "إرسال رسالة إلى الفصل", "Envoyer un message à la classe"],
  submit_homework: ["Submit homework", "تسليم الواجب", "Rendre le devoir"],
  submit_exam: ["Submit exam", "تسليم الامتحان", "Rendre l'examen"],
  mark_rank_event_viewed: ["Mark rank event as viewed", "تحديد حدث الترتيب كمقروء", "Marquer le classement vu"],
  add_friend: ["Send friend request", "إرسال طلب صداقة", "Envoyer une demande d'ami"],
  respond_friend_request: ["Respond to friend request", "الرد على طلب صداقة", "Répondre à la demande d'ami"],
  remove_friend: ["Remove friend", "إزالة صديق", "Supprimer un ami"],
  create_group: ["Create study group", "إنشاء مجموعة دراسة", "Créer un groupe d'étude"],
  join_group_by_code: ["Join study group by code", "الانضمام لمجموعة عبر الرمز", "Rejoindre un groupe"],
  regenerate_group_invite: ["Regenerate group invite code", "تجديد رمز دعوة المجموعة", "Régénérer le code du groupe"],
  create_challenge: ["Create friend challenge", "إنشاء تحدٍ مع الأصدقاء", "Créer un défi"],
  create_classroom: ["Create classroom", "إنشاء فصل دراسي", "Créer une classe"],
  regenerate_classroom_invite: ["Regenerate classroom invite code", "تجديد رمز دعوة الفصل", "Régénérer le code de la classe"],
  revoke_classroom_invite: ["Revoke classroom invite code", "إلغاء رمز دعوة الفصل", "Révoquer le code de la classe"],
  create_homework: ["Create homework assignment", "إنشاء واجب منزلي", "Créer un devoir"],
  create_exam: ["Create classroom exam", "إنشاء امتحان", "Créer un examen"],
  grade_exam_submission: ["Grade exam submission", "تصحيح إجابة امتحان", "Noter un examen"],
  create_smartmark_assignment: ["Create SmartMark assignment", "إنشاء مهمة SmartMark", "Créer un devoir SmartMark"],
  save_smartmark_mark_scheme: ["Save SmartMark mark scheme", "حفظ نموذج إجابة SmartMark", "Enregistrer le barème"],
  run_smartmark_ai_grade: ["Run SmartMark AI grading", "تشغيل تصحيح SmartMark الذكي", "Lancer la correction SmartMark"],
  override_smartmark_score: ["Override SmartMark score", "تعديل درجة SmartMark", "Modifier la note SmartMark"],
  release_smartmark_submission: ["Release SmartMark result", "نشر نتيجة SmartMark للطالب", "Publier le résultat SmartMark"],
  add_question_bank_entry: ["Add question bank entry", "إضافة سؤال لبنك الأسئلة", "Ajouter une question"],
  create_parent_invite: ["Generate parent invite code", "إنشاء رمز ربط ولي الأمر", "Générer un code parent"],
  approve_parent_invite: ["Approve parent link code", "الموافقة على ربط ولي الأمر", "Approuver le lien parent"],
  revoke_parent_link: ["Revoke parent monitoring link", "إلغاء ربط ولي الأمر", "Révoquer le lien parent"],
  acknowledge_low_mark_alert: ["Acknowledge low-mark alert", "تأكيد الاطلاع على تنبيه الدرجة المنخفضة", "Accuser réception de l'alerte"],
  clear_volt_history: ["Clear VOLT conversation history", "مسح سجل محادثة VOLT", "Effacer l'historique VOLT"],
  navigate_to_screen: ["Open PATH screen", "فتح شاشة داخل PATH", "Ouvrir un écran PATH"],
  query_path_summary: ["Read PATH summary", "عرض ملخص بيانات PATH", "Lire le résumé PATH"],
  create_challenge_from_template: ["Start challenge from template", "بدء تحدٍ من قالب جاهز", "Lancer un défi depuis un modèle"],
  add_smartmark_submission: ["Add SmartMark submission", "إضافة تسليم SmartMark", "Ajouter une copie SmartMark"],
  attach_smartmark_file_metadata: ["Record SmartMark file metadata", "تسجيل بيانات ملف SmartMark", "Enregistrer les métadonnées du fichier"],
  generate_weekly_parent_report: ["Generate weekly parent report", "إنشاء التقرير الأسبوعي لولي الأمر", "Générer le rapport hebdomadaire"],
};

export function localizedActionSummary(
  actionType: string,
  params: Record<string, unknown>,
  lang: AppLanguageCode,
): string {
  const tx = (en: string, ar: string, fr: string) => (lang === "ar" ? ar : lang === "fr" ? fr : en);
  const s = (k: string) => (typeof params[k] === "string" ? String(params[k]).trim() : "");
  switch (actionType) {
    case "set_theme": {
      const mode = String(params.themeMode ?? "SYSTEM");
      const label = localizedThemeLabel(mode, lang);
      return tx(`Switch theme to ${label}`, `تغيير المظهر إلى ${label}`, `Passer le thème en ${label}`);
    }
    case "update_appearance":
    case "update_settings": {
      const changed = Object.keys(params);
      if (changed.length > 0) {
        return tx(
          `Update settings (${changed.join(", ")})`,
          `تحديث الإعدادات (${changed.join("، ")})`,
          `Mettre à jour les paramètres (${changed.join(", ")})`,
        );
      }
      break;
    }
    case "create_task":
      return tx(
        `Add task "${s("title") || "Study Block"}"`,
        `إضافة مهمة "${s("title") || "جلسة دراسة"}"`,
        `Ajouter la tâche « ${s("title") || "Révision"} »`,
      );
    case "update_task":
      return tx(
        `Update task "${s("title") || s("matchTitle") || s("taskId")}"`,
        `تعديل مهمة "${s("title") || s("matchTitle") || s("taskId")}"`,
        `Modifier la tâche « ${s("title") || s("matchTitle") || s("taskId")} »`,
      );
    case "complete_task":
      return tx(
        `Complete task "${s("matchTitle") || s("taskId")}"`,
        `إكمال مهمة "${s("matchTitle") || s("taskId")}"`,
        `Terminer la tâche « ${s("matchTitle") || s("taskId")} »`,
      );
    case "uncomplete_task":
      return tx(
        `Reopen task "${s("matchTitle") || s("taskId")}"`,
        `إعادة فتح مهمة "${s("matchTitle") || s("taskId")}"`,
        `Rouvrir la tâche « ${s("matchTitle") || s("taskId")} »`,
      );
    case "delete_task":
      return tx(
        `Delete task "${s("matchTitle") || s("taskId")}"`,
        `حذف مهمة "${s("matchTitle") || s("taskId")}"`,
        `Supprimer la tâche « ${s("matchTitle") || s("taskId")} »`,
      );
    case "create_classroom":
      if (s("name")) return tx(`Create classroom "${s("name")}"`, `إنشاء فصل "${s("name")}"`, `Créer la classe « ${s("name")} »`);
      break;
    case "create_group":
      if (s("name")) return tx(`Create study group "${s("name")}"`, `إنشاء مجموعة "${s("name")}"`, `Créer le groupe « ${s("name")} »`);
      break;
    case "create_homework":
      if (s("title")) return tx(`Create homework "${s("title")}"`, `إنشاء واجب "${s("title")}"`, `Créer le devoir « ${s("title")} »`);
      break;
    case "create_exam":
      if (s("title")) return tx(`Create exam "${s("title")}"`, `إنشاء امتحان "${s("title")}"`, `Créer l'examen « ${s("title")} »`);
      break;
    case "create_challenge":
      if (s("title")) return tx(`Create challenge "${s("title")}"`, `إنشاء تحدٍ "${s("title")}"`, `Créer le défi « ${s("title")} »`);
      break;
    case "add_friend":
      if (s("username")) return tx(`Send friend request to @${s("username")}`, `إرسال طلب صداقة إلى @${s("username")}`, `Demande d'ami à @${s("username")}`);
      break;
    case "block_user":
      if (s("username") || s("userId")) return tx(`Block ${s("username") ? `@${s("username")}` : s("userId")}`, `حظر ${s("username") ? `@${s("username")}` : s("userId")}`, `Bloquer ${s("username") ? `@${s("username")}` : s("userId")}`);
      break;
    case "unblock_user":
      if (s("username") || s("userId")) return tx(`Unblock ${s("username") ? `@${s("username")}` : s("userId")}`, `إلغاء حظر ${s("username") ? `@${s("username")}` : s("userId")}`, `Débloquer ${s("username") ? `@${s("username")}` : s("userId")}`);
      break;
    case "join_classroom_by_code":
      if (s("code")) return tx(`Join classroom with code ${s("code")}`, `الانضمام إلى فصل بالرمز ${s("code")}`, `Rejoindre la classe (${s("code")})`);
      break;
    case "join_group_by_code":
      if (s("code")) return tx(`Join study group with code ${s("code")}`, `الانضمام لمجموعة بالرمز ${s("code")}`, `Rejoindre le groupe (${s("code")})`);
      break;
    case "create_parent_invite":
      if (s("studentUsername")) return tx(`Generate parent invite for @${s("studentUsername")}`, `إنشاء رمز ربط لولي الأمر للطالب @${s("studentUsername")}`, `Générer un code parent pour @${s("studentUsername")}`);
      break;
    case "navigate_to_screen":
      if (s("destination")) return tx(`Open ${s("destination").replaceAll("_", " ")} screen`, `فتح شاشة ${s("destination").replaceAll("_", " ")}`, `Ouvrir l'écran ${s("destination").replaceAll("_", " ")}`);
      break;
    case "query_path_summary":
      if (s("topic")) return tx(`Check ${s("topic").replaceAll("_", " ")} summary`, `عرض ملخص ${s("topic").replaceAll("_", " ")}`, `Consulter le résumé ${s("topic").replaceAll("_", " ")}`);
      break;
    case "create_challenge_from_template":
      if (s("title") || s("templateTitle") || s("templateId")) {
        const label = s("title") || s("templateTitle") || s("templateId");
        return tx(`Start challenge from template "${label}"`, `بدء تحدٍ من قالب "${label}"`, `Lancer le défi « ${label} »`);
      }
      break;
    case "attach_smartmark_file_metadata":
      if (s("fileName")) return tx(`Record metadata for "${s("fileName")}"`, `تسجيل بيانات الملف "${s("fileName")}"`, `Enregistrer le fichier « ${s("fileName")} »`);
      break;
    case "add_smartmark_submission":
      if (s("studentName") || s("assignmentTitle") || s("assignmentId")) {
        const label = s("studentName") || s("assignmentTitle") || s("assignmentId");
        return tx(`Add SmartMark submission (${label})`, `إضافة تسليم SmartMark (${label})`, `Ajouter une copie SmartMark (${label})`);
      }
      break;
    default:
      break;
  }
  const labels = ACTION_LABELS_BY_TYPE[actionType];
  if (labels) {
    return tx(labels[0], labels[1], labels[2]);
  }
  return tx("Execute requested action", "تنفيذ الإجراء المطلوب", "Exécuter l'action demandée");
}

export type VoltActionValidationResult =
  | { ok: true; action: VoltChatPendingAction }
  | {
      ok: false;
      reason: "not_proposed" | "unknown_action" | "role_forbidden" | "quota_reached" | "invalid_params";
      canonicalType: string;
      missingHint?: string;
    };

export function buildValidatedPendingActionWithReason(params: {
  parsed: Record<string, unknown>;
  role: VoltRole;
  remainingActions: number;
  language: AppLanguageCode;
}): VoltActionValidationResult {
  if (params.parsed.hasProposedAction !== true) {
    return { ok: false, reason: "not_proposed", canonicalType: "" };
  }
  const rawType = typeof params.parsed.actionType === "string" ? params.parsed.actionType : "";
  const canonicalType = canonicalizeActionType(rawType);
  if (!canonicalType) {
    return { ok: false, reason: "unknown_action", canonicalType: "" };
  }
  const def = getActionDefinition(canonicalType);
  if (!def) {
    return { ok: false, reason: "unknown_action", canonicalType };
  }
  if (!def.roles.includes(params.role)) {
    return { ok: false, reason: "role_forbidden", canonicalType };
  }

  // Enforce daily quota strictly on quota-consuming actions; free navigation/sync actions still work.
  if (def.consumesQuota && params.remainingActions <= 0) {
    return { ok: false, reason: "quota_reached", canonicalType };
  }

  const rawParams = parseRawParamsObject(
    params.parsed.actionParamsJson,
    params.parsed.actionTaskTitle,
  );
  const sanitized = sanitizeNormalizedParams(canonicalType, rawParams);
  if (!sanitized) {
    return {
      ok: false,
      reason: "invalid_params",
      canonicalType,
      missingHint: def.paramHint && def.paramHint !== "{}" ? def.paramHint : undefined,
    };
  }

  const fallbackLabels = ACTION_LABELS_BY_TYPE[canonicalType];
  const fallbackTitle = fallbackLabels
    ? (params.language === "ar" ? fallbackLabels[1] : params.language === "fr" ? fallbackLabels[2] : fallbackLabels[0])
    : canonicalType.replaceAll("_", " ");
  const title =
    cleanStr(sanitized.title, 120) ??
    cleanStr(
      sanitized.themeMode
        ? (params.language === "ar"
            ? `المظهر ${localizedThemeLabel(String(sanitized.themeMode), "ar")}`
            : params.language === "fr"
              ? `Thème ${localizedThemeLabel(String(sanitized.themeMode), "fr")}`
              : `${String(sanitized.themeMode)} theme`)
        : undefined,
      60,
    ) ??
    cleanStr(params.parsed.actionTaskTitle, 120) ??
    fallbackTitle;
  // Always derive summary deterministically from the canonical action + sanitized params
  // so confirmation previews never display mismatched free-form LLM prose.
  const summary = localizedActionSummary(canonicalType, sanitized, params.language);

  return {
    ok: true,
    action: {
      id: `vact_${crypto.randomBytes(6).toString("hex")}`,
      actionType: canonicalType,
      title,
      summary,
      paramsJson: JSON.stringify(sanitized),
      sensitive: def.sensitive === "sensitive",
      consumesQuota: def.consumesQuota,
    },
  };
}

export function buildValidatedPendingAction(params: {
  parsed: Record<string, unknown>;
  role: VoltRole;
  remainingActions: number;
  language: AppLanguageCode;
}): VoltChatPendingAction | null {
  const res = buildValidatedPendingActionWithReason(params);
  return res.ok ? res.action : null;
}
