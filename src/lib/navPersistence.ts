export type PersistableScreen =
  | 'welcome'
  | 'auth-options'
  | 'register'
  | 'login'
  | 'forgot-password'
  | 'personalization-q1'
  | 'personalization-language'
  | 'personalization-q2'
  | 'personalization-q3'
  | 'personalization-q4'
  | 'screen-time-intro'
  | 'screen-time-reveal'
  | 'signed-in'
  | 'teacher-classrooms';

export type StudentContentTab = 'home' | 'insights' | 'groups' | 'lock' | 'planner';
export type TeacherContentTab = 'home' | 'classes' | 'assignments' | 'profile';
export type ParentContentTab = 'home' | 'children' | 'progress' | 'notifications' | 'profile';

const SCREEN_STORAGE_KEY = 'path_nav_screen';
const STUDENT_VIEW_STORAGE_KEY = 'path_nav_student_view';
const TEACHER_VIEW_STORAGE_KEY = 'path_nav_teacher_view';
const PARENT_VIEW_STORAGE_KEY = 'path_nav_parent_view';

const VALID_SCREENS = new Set<string>([
  'welcome',
  'auth-options',
  'register',
  'login',
  'forgot-password',
  'personalization-q1',
  'personalization-language',
  'personalization-q2',
  'personalization-q3',
  'personalization-q4',
  'screen-time-intro',
  'screen-time-reveal',
  'signed-in',
  'teacher-classrooms',
]);

const UNAUTHENTICATED_RESTORABLE_SCREENS = new Set<PersistableScreen>([
  'auth-options',
  'register',
  'login',
  'forgot-password',
]);

const VALID_STUDENT_VIEWS = new Set<string>([
  'home',
  'insights',
  'groups',
  'lock',
  'planner',
]);

const VALID_TEACHER_VIEWS = new Set<string>([
  'home',
  'classes',
  'assignments',
  'profile',
]);

const VALID_PARENT_VIEWS = new Set<string>([
  'home',
  'children',
  'progress',
  'notifications',
  'profile',
]);

function getSessionStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function readSavedScreen(): PersistableScreen | null {
  const storage = getSessionStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(SCREEN_STORAGE_KEY);
    if (raw && VALID_SCREENS.has(raw)) {
      return raw as PersistableScreen;
    }
    return null;
  } catch {
    return null;
  }
}

export function isUnauthenticatedRestorableScreen(
  screen: PersistableScreen | null,
): screen is PersistableScreen {
  return screen !== null && UNAUTHENTICATED_RESTORABLE_SCREENS.has(screen);
}

export function saveScreen(screen: PersistableScreen): void {
  const storage = getSessionStorage();
  if (!storage || !VALID_SCREENS.has(screen)) return;
  try {
    storage.setItem(SCREEN_STORAGE_KEY, screen);
  } catch {
    // Ignore storage quota or restricted-context errors
  }
}

export function readSavedStudentView(userId: string): StudentContentTab | null {
  const storage = getSessionStorage();
  if (!storage || !userId) return null;
  try {
    const raw = storage.getItem(STUDENT_VIEW_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { userId?: unknown; view?: unknown } | null;
    if (
      parsed &&
      parsed.userId === userId &&
      typeof parsed.view === 'string' &&
      VALID_STUDENT_VIEWS.has(parsed.view)
    ) {
      return parsed.view as StudentContentTab;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveStudentView(userId: string, view: StudentContentTab): void {
  const storage = getSessionStorage();
  if (!storage || !userId || !VALID_STUDENT_VIEWS.has(view)) return;
  try {
    storage.setItem(STUDENT_VIEW_STORAGE_KEY, JSON.stringify({ userId, view }));
  } catch {
    // Ignore storage quota or restricted-context errors
  }
}

export function readSavedTeacherView(userId: string): TeacherContentTab | null {
  const storage = getSessionStorage();
  if (!storage || !userId) return null;
  try {
    const raw = storage.getItem(TEACHER_VIEW_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { userId?: unknown; view?: unknown } | null;
    if (
      parsed &&
      parsed.userId === userId &&
      typeof parsed.view === 'string' &&
      VALID_TEACHER_VIEWS.has(parsed.view)
    ) {
      return parsed.view as TeacherContentTab;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveTeacherView(userId: string, view: TeacherContentTab): void {
  const storage = getSessionStorage();
  if (!storage || !userId || !VALID_TEACHER_VIEWS.has(view)) return;
  try {
    storage.setItem(TEACHER_VIEW_STORAGE_KEY, JSON.stringify({ userId, view }));
  } catch {
    // Ignore storage quota or restricted-context errors
  }
}

export function readSavedParentView(userId: string): ParentContentTab | null {
  const storage = getSessionStorage();
  if (!storage || !userId) return null;
  try {
    const raw = storage.getItem(PARENT_VIEW_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { userId?: unknown; view?: unknown } | null;
    if (
      parsed &&
      parsed.userId === userId &&
      typeof parsed.view === 'string' &&
      VALID_PARENT_VIEWS.has(parsed.view)
    ) {
      return parsed.view as ParentContentTab;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveParentView(userId: string, view: ParentContentTab): void {
  const storage = getSessionStorage();
  if (!storage || !userId || !VALID_PARENT_VIEWS.has(view)) return;
  try {
    storage.setItem(PARENT_VIEW_STORAGE_KEY, JSON.stringify({ userId, view }));
  } catch {
    // Ignore storage quota or restricted-context errors
  }
}

export function clearNavPersistence(): void {
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    storage.removeItem(SCREEN_STORAGE_KEY);
    storage.removeItem(STUDENT_VIEW_STORAGE_KEY);
    storage.removeItem(TEACHER_VIEW_STORAGE_KEY);
    storage.removeItem(PARENT_VIEW_STORAGE_KEY);
  } catch {
    // Ignore restricted-context errors
  }
}
