import type { AppLanguage } from './settingsApi';
import { lookupFrench } from './i18nFr';

const EN = {
  settingsTitle: 'Settings',
  settingsSubtitle: 'Control your PATH experience',
  back: 'Back',
  close: 'Close',
  saved: 'Saved',
  saving: 'Saving…',
  loading: 'Loading…',
  retry: 'Retry',
  skip: 'Skip',
  continueBtn: 'Continue',
  accountTitle: 'Account & Profile',
  accountDesc: 'Personal info, password, recovery email, and account deletion',
  notificationsTitle: 'Notifications',
  notificationsDesc: 'Categories, push alerts, in-app alerts, and quiet hours',
  privacyTitle: 'Privacy & Security',
  privacyDesc: 'Visibility, friend requests, blocked users, and active sessions',
  pathLockTitle: 'PATH LOCK',
  pathLockDesc: 'Restrictions, permissions, and automatic lock preference',
  plannerTitle: 'Planner Preferences',
  plannerDesc: 'Week start day, reminders, and schedule display options',
  appearanceTitle: 'Appearance',
  appearanceDesc: 'Contrast, layout density, and motion preferences',
  languageTitle: 'Language',
  languageDesc: 'Choose English or Arabic interface language',
  helpTitle: 'Help & Support',
  helpDesc: 'Help centre, FAQs, support status, and app version',
  logoutTitle: 'Log Out',
  logoutDesc: 'Sign out of this device safely',
  logoutConfirmTitle: 'Log out of PATH?',
  logoutConfirmBody:
    'Your account, planner tasks, progress, and preferences stay safely saved. You can sign back in anytime.',
  cancel: 'Cancel',
  confirmLogout: 'Yes, Log Out',
  navHome: 'Home',
  navInsights: 'Insights',
  navCommunity: 'Community',
  navProfile: 'Profile',
  navClasses: 'Classes',
  navAssignments: 'Assignments',
  navMyChildren: 'My Children',
  navProgress: 'Progress',
  navNotifications: 'Notifications',
  roleStudent: 'Student',
  roleTeacher: 'Teacher',
  roleParent: 'Parent',
  greetingMorning: 'Good morning',
  greetingAfternoon: 'Good afternoon',
  greetingEvening: 'Good evening',
  sloganLine1: 'Your time.',
  sloganLine2: 'Your goals.',
  sloganLine3: 'Your direction.',
  getStarted: 'Get Started',
  createAccount: 'Create Account',
  logIn: 'Log In',
  editProfile: 'Edit profile',
  editPersonalization: 'Edit personalization',
  loggingOut: 'Logging out…',
} as const;

export type I18nKey = keyof typeof EN;

const AR: Record<I18nKey, string> = {
  settingsTitle: 'الإعدادات',
  settingsSubtitle: 'تحكّم في تجربتك داخل PATH',
  back: 'رجوع',
  close: 'إغلاق',
  saved: 'تم الحفظ',
  saving: 'جارٍ الحفظ…',
  loading: 'جارٍ التحميل…',
  retry: 'إعادة المحاولة',
  skip: 'تخطّي',
  continueBtn: 'متابعة',
  accountTitle: 'الحساب والملف الشخصي',
  accountDesc: 'المعلومات الشخصية، كلمة المرور، بريد الاسترداد وحذف الحساب',
  notificationsTitle: 'الإشعارات',
  notificationsDesc: 'الفئات، إشعارات الجهاز، الإشعارات الداخلية وساعات الهدوء',
  privacyTitle: 'الخصوصية والأمان',
  privacyDesc: 'الظهور، طلبات الصداقة، المحظورون والجلسات النشطة',
  pathLockTitle: 'PATH LOCK',
  pathLockDesc: 'القيود والأذونات وتفضيل التفعيل التلقائي',
  plannerTitle: 'تفضيلات المخطط اليومي',
  plannerDesc: 'بداية الأسبوع، التذكيرات وخيارات عرض الجدول',
  appearanceTitle: 'المظهر',
  appearanceDesc: 'التباين، كثافة العرض وتفضيلات الحركة',
  languageTitle: 'اللغة',
  languageDesc: 'اختر لغة الواجهة الإنجليزية أو العربية',
  helpTitle: 'المساعدة والدعم',
  helpDesc: 'مركز المساعدة، الأسئلة الشائعة، حالة الدعم وإصدار التطبيق',
  logoutTitle: 'تسجيل الخروج',
  logoutDesc: 'تسجيل الخروج بأمان من هذا الجهاز',
  logoutConfirmTitle: 'تسجيل الخروج من PATH؟',
  logoutConfirmBody:
    'ستبقى بيانات حسابك ومهامك وتقدمك وتفضيلاتك محفوظة بأمان. يمكنك العودة في أي وقت.',
  cancel: 'إلغاء',
  confirmLogout: 'نعم، تسجيل الخروج',
  navHome: 'الرئيسية',
  navInsights: 'الإحصاءات',
  navCommunity: 'المجتمع',
  navProfile: 'حسابي',
  navClasses: 'الفصول',
  navAssignments: 'الواجبات',
  navMyChildren: 'أبنائي',
  navProgress: 'التقدم',
  navNotifications: 'الإشعارات',
  roleStudent: 'طالب',
  roleTeacher: 'معلم',
  roleParent: 'ولي أمر',
  greetingMorning: 'صباح الخير',
  greetingAfternoon: 'مساء الخير',
  greetingEvening: 'مساء الخير',
  sloganLine1: 'وقتك.',
  sloganLine2: 'أهدافك.',
  sloganLine3: 'اتجاهك.',
  getStarted: 'ابدأ الآن',
  createAccount: 'إنشاء حساب',
  logIn: 'تسجيل الدخول',
  editProfile: 'تعديل الملف الشخصي',
  editPersonalization: 'تعديل التخصيص',
  loggingOut: 'جارٍ تسجيل الخروج…',
};

const FR: Record<I18nKey, string> = {
  settingsTitle: 'Paramètres',
  settingsSubtitle: 'Contrôlez votre expérience PATH',
  back: 'Retour',
  close: 'Fermer',
  saved: 'Enregistré',
  saving: 'Enregistrement…',
  loading: 'Chargement…',
  retry: 'Réessayer',
  skip: 'Passer',
  continueBtn: 'Continuer',
  accountTitle: 'Compte et profil',
  accountDesc: 'Informations personnelles, mot de passe, e-mail de récupération et suppression du compte',
  notificationsTitle: 'Notifications',
  notificationsDesc: 'Catégories, alertes push, alertes intégrées et heures calmes',
  privacyTitle: 'Confidentialité et sécurité',
  privacyDesc: 'Visibilité, demandes d’amis, utilisateurs bloqués et sessions actives',
  pathLockTitle: 'PATH LOCK',
  pathLockDesc: 'Restrictions, autorisations et activation automatique',
  plannerTitle: 'Préférences du planning',
  plannerDesc: 'Début de semaine, rappels et options d’affichage',
  appearanceTitle: 'Apparence',
  appearanceDesc: 'Contraste, densité et préférences d’animation',
  languageTitle: 'Langue',
  languageDesc: 'Choisissez la langue de l’interface',
  helpTitle: 'Aide et support',
  helpDesc: 'Centre d’aide, FAQ, état du support et version',
  logoutTitle: 'Se déconnecter',
  logoutDesc: 'Se déconnecter de cet appareil en toute sécurité',
  logoutConfirmTitle: 'Se déconnecter de PATH ?',
  logoutConfirmBody:
    'Votre compte, vos tâches, votre progression et vos préférences restent enregistrés en toute sécurité.',
  cancel: 'Annuler',
  confirmLogout: 'Oui, se déconnecter',
  navHome: 'Accueil',
  navInsights: 'Statistiques',
  navCommunity: 'Communauté',
  navProfile: 'Profil',
  navClasses: 'Classes',
  navAssignments: 'Devoirs',
  navMyChildren: 'Mes enfants',
  navProgress: 'Progression',
  navNotifications: 'Notifications',
  roleStudent: 'Étudiant',
  roleTeacher: 'Enseignant',
  roleParent: 'Parent',
  greetingMorning: 'Bonjour',
  greetingAfternoon: 'Bon après-midi',
  greetingEvening: 'Bonsoir',
  sloganLine1: 'Votre temps.',
  sloganLine2: 'Vos objectifs.',
  sloganLine3: 'Votre direction.',
  getStarted: 'Commencer',
  createAccount: 'Créer un compte',
  logIn: 'Se connecter',
  editProfile: 'Modifier le profil',
  editPersonalization: 'Modifier la personnalisation',
  loggingOut: 'Déconnexion…',
};

export function t(lang: AppLanguage, key: I18nKey): string {
  if (lang === 'ar') return AR[key] ?? EN[key];
  if (lang === 'fr') return FR[key] ?? EN[key];
  return EN[key];
}

export function tx(lang: AppLanguage, en: string, ar: string, fr?: string): string {
  if (lang === 'ar') return ar;
  if (lang === 'fr') return fr !== undefined ? fr : lookupFrench(en);
  return en;
}

export function getTimeGreeting(lang: AppLanguage): string {
  const hour = new Date().getHours();
  if (hour < 12) return t(lang, 'greetingMorning');
  if (hour < 18) return t(lang, 'greetingAfternoon');
  return t(lang, 'greetingEvening');
}

export function formatRoleLabel(
  lang: AppLanguage,
  role: 'student' | 'teacher' | 'parent' | null | undefined,
): string {
  if (role === 'teacher') return t(lang, 'roleTeacher');
  if (role === 'parent') return t(lang, 'roleParent');
  return t(lang, 'roleStudent');
}

export function formatLocalizedDate(
  isoOrDate: string | Date | null | undefined,
  lang: AppLanguage,
  options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' },
): string {
  if (!isoOrDate) return lang === 'ar' ? 'غير محدد' : lang === 'fr' ? 'Aucune date' : 'No date';
  const dt = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleDateString(
    lang === 'ar' ? 'ar-EG-u-nu-latn' : lang === 'fr' ? 'fr-FR' : 'en-GB',
    options,
  );
}

export function formatLocalizedTime(
  isoOrDate: string | Date | null | undefined,
  lang: AppLanguage,
  options: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' },
): string {
  if (!isoOrDate) return '—';
  const dt = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleTimeString(
    lang === 'ar' ? 'ar-EG-u-nu-latn' : lang === 'fr' ? 'fr-FR' : 'en-US',
    options,
  );
}

export function formatRelativeTimeLocalized(iso: string, lang: AppLanguage): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const diffMin = Math.floor((Date.now() - ms) / 60000);
  if (diffMin < 0) {
    return formatLocalizedDate(iso, lang);
  }
  if (diffMin < 1) return lang === 'ar' ? 'الآن' : lang === 'fr' ? 'À l’instant' : 'Just now';
  if (diffMin < 60) {
    return lang === 'ar' ? `منذ ${diffMin} د` : lang === 'fr' ? `Il y a ${diffMin} min` : `${diffMin}m ago`;
  }
  const diffHrs = Math.floor(diffMin / 60);
  if (diffHrs < 24) {
    return lang === 'ar' ? `منذ ${diffHrs} س` : lang === 'fr' ? `Il y a ${diffHrs} h` : `${diffHrs}h ago`;
  }
  return formatLocalizedDate(iso, lang);
}

export const DISCOVERY_SOURCE_LABELS_AR: Record<string, string> = {
  friend_family: 'صديق أو أحد أفراد العائلة',
  instagram: 'Instagram',
  tiktok: 'TikTok',
  youtube: 'YouTube',
  facebook: 'Facebook',
  search_engine: 'محرك بحث',
  school_work: 'المدرسة أو الجامعة',
  app_store: 'متجر التطبيقات',
  online_ad: 'إعلان إلكتروني',
  influencer: 'صانع محتوى / مؤثر',
  website_article: 'موقع إلكتروني أو مقال',
  other: 'أخرى',
  skipped: 'تم التخطّي',
};

export const PERSONAL_GOAL_LABELS_AR: Record<string, string> = {
  reduce_scrolling: 'تقليل التصفح العشوائي',
  study_teaching_productivity: 'إنتاجية الدراسة أو التدريس',
  focus_concentration: 'التركيز والانتباه',
  better_habits: 'بناء عادات أفضل',
  time_management: 'تنظيم الوقت',
  all: 'جميع الأهداف',
};

export const PLANNER_CATEGORY_LABELS_AR: Record<string, string> = {
  study: 'مذاكرة',
  homework: 'واجب',
  exam: 'امتحان',
  goal: 'هدف',
  break: 'استراحة',
  personal: 'شخصي',
};

export const ASSIGNMENT_STATUS_LABELS_AR: Record<string, string> = {
  assigned: 'مُعيَّن',
  in_progress: 'قيد التنفيذ',
  submitted: 'تم التسليم',
  marked: 'تم التصحيح',
  overdue: 'متأخر',
  pending_manual_review: 'بانتظار المراجعة اليدوية',
  not_started: 'لم يبدأ',
  under_review: 'قيد المراجعة',
};

export const DISCOVERY_SOURCE_LABELS_FR: Record<string, string> = {
  friend_family: 'Un ami ou un membre de la famille.',
  instagram: 'Instagram.',
  tiktok: 'TikTok.',
  youtube: 'YouTube.',
  facebook: 'Facebook.',
  search_engine: 'Google ou un autre moteur de recherche.',
  school_work: 'École, université ou travail.',
  app_store: 'App Store ou Google Play.',
  online_ad: 'Publicité en ligne.',
  influencer: 'Influenceur ou créateur de contenu.',
  website_article: 'Site web, blog ou article.',
  other: 'Autre.',
  skipped: 'Ignoré',
};

export const PERSONAL_GOAL_LABELS_FR: Record<string, string> = {
  reduce_scrolling: 'Réduire le défilement',
  study_teaching_productivity: 'Productivité d’étude ou d’enseignement',
  focus_concentration: 'Concentration et attention',
  better_habits: 'De meilleures habitudes',
  time_management: 'Gestion du temps',
  all: 'Tous les objectifs',
};

export const PLANNER_CATEGORY_LABELS_FR: Record<string, string> = {
  study: 'Étude',
  homework: 'Devoir',
  exam: 'Examen',
  goal: 'Objectif',
  break: 'Pause',
  personal: 'Personnel',
};

export const ASSIGNMENT_STATUS_LABELS_FR: Record<string, string> = {
  assigned: 'Attribué',
  in_progress: 'En cours',
  submitted: 'Remis',
  marked: 'Corrigé',
  overdue: 'En retard',
  pending_manual_review: 'En attente de révision manuelle',
  not_started: 'Non commencé',
  under_review: 'En cours d’examen',
};

export function localizeDiscoverySource(id: string, fallback: string, lang: AppLanguage): string {
  if (lang === 'ar') return DISCOVERY_SOURCE_LABELS_AR[id] ?? fallback;
  if (lang === 'fr') return DISCOVERY_SOURCE_LABELS_FR[id] ?? fallback;
  return fallback;
}

export function localizeGoal(id: string, fallback: string, lang: AppLanguage): string {
  if (lang === 'ar') return PERSONAL_GOAL_LABELS_AR[id] ?? fallback;
  if (lang === 'fr') return PERSONAL_GOAL_LABELS_FR[id] ?? fallback;
  return fallback;
}

export function formatDurationLocalized(totalMinutes: number, lang: AppLanguage): string {
  const safe = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(safe / 60);
  const minutes = safe % 60;

  if (lang === 'ar') {
    if (hours === 0) return `${minutes} ${minutes === 1 ? 'دقيقة' : 'دقيقة'}`.replace(/^1 دقيقة$/, 'دقيقة واحدة').replace(/^2 دقيقة$/, 'دقيقتين').replace(/^([3-9]|10) دقيقة$/, '$1 دقائق');
    const hText = hours === 1 ? 'ساعة واحدة' : hours === 2 ? 'ساعتان' : hours >= 3 && hours <= 10 ? `${hours} ساعات` : `${hours} ساعة`;
    if (minutes === 0) return hText;
    const mText = minutes === 1 ? 'دقيقة واحدة' : minutes === 2 ? 'دقيقتين' : minutes >= 3 && minutes <= 10 ? `${minutes} دقائق` : `${minutes} دقيقة`;
    return `${hText} و${mText}`;
  }

  if (lang === 'fr') {
    if (hours === 0) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
    if (minutes === 0) return `${hours} ${hours === 1 ? 'heure' : 'heures'}`;
    return `${hours} ${hours === 1 ? 'heure' : 'heures'} ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  }

  if (hours === 0) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  if (minutes === 0) return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  return `${hours} ${hours === 1 ? 'hour' : 'hours'} ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

export function formatCompactDurationLocalized(totalMinutes: number, lang: AppLanguage): string {
  const safe = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(safe / 60);
  const minutes = safe % 60;
  if (lang === 'ar') {
    if (hours === 0) return `${minutes} د`;
    if (minutes === 0) return `${hours} س`;
    return `${hours} س ${minutes} د`;
  }
  if (lang === 'fr') {
    if (hours === 0) return `${minutes} min`;
    if (minutes === 0) return `${hours} h`;
    return `${hours} h ${minutes} min`;
  }
  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

export function formatStudentActivityStatus(
  activity: { status: 'active' | 'offline'; lastActiveAt: string | null } | undefined,
  lang: AppLanguage,
  nowMs: number = Date.now(),
): { isActive: boolean; label: string; detail: string | null } {
  if (activity?.status === 'active') {
    return {
      isActive: true,
      label: tx(lang, 'Active', 'نشط', 'Actif'),
      detail: null,
    };
  }

  const offlineLabel = tx(lang, 'Offline', 'غير متصل', 'Hors ligne');
  if (!activity?.lastActiveAt) {
    return { isActive: false, label: offlineLabel, detail: null };
  }

  const lastMs = Date.parse(activity.lastActiveAt);
  if (!Number.isFinite(lastMs)) {
    return { isActive: false, label: offlineLabel, detail: null };
  }

  const diffMs = Math.max(0, nowMs - lastMs);
  const diffMin = Math.floor(diffMs / 60_000);
  const diffHours = Math.floor(diffMin / 60);

  const lastDate = new Date(lastMs);
  const nowDate = new Date(nowMs);
  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  const startOfLast = new Date(lastDate.getFullYear(), lastDate.getMonth(), lastDate.getDate()).getTime();
  const dayDiff = Math.round((startOfToday - startOfLast) / (24 * 60 * 60 * 1000));

  let detail: string;
  if (diffMin < 1) {
    detail = tx(
      lang,
      'Last active just now',
      'آخر نشاط الآن',
      'Dernière activité à l’instant',
    );
  } else if (diffMin < 60) {
    if (lang === 'ar') {
      const unit =
        diffMin === 1
          ? 'دقيقة'
          : diffMin === 2
            ? 'دقيقتين'
            : diffMin >= 3 && diffMin <= 10
              ? `${diffMin} دقائق`
              : `${diffMin} دقيقة`;
      detail = `آخر نشاط منذ ${unit}`;
    } else if (lang === 'fr') {
      detail = `Dernière activité il y a ${diffMin} ${diffMin === 1 ? 'minute' : 'minutes'}`;
    } else {
      detail = `Last active ${diffMin} ${diffMin === 1 ? 'minute' : 'minutes'} ago`;
    }
  } else if (dayDiff === 0 && diffHours < 24) {
    if (lang === 'ar') {
      const unit =
        diffHours === 1
          ? 'ساعة'
          : diffHours === 2
            ? 'ساعتين'
            : diffHours >= 3 && diffHours <= 10
              ? `${diffHours} ساعات`
              : `${diffHours} ساعة`;
      detail = `آخر نشاط منذ ${unit}`;
    } else if (lang === 'fr') {
      detail = `Dernière activité il y a ${diffHours} ${diffHours === 1 ? 'heure' : 'heures'}`;
    } else {
      detail = `Last active ${diffHours} ${diffHours === 1 ? 'hour' : 'hours'} ago`;
    }
  } else if (dayDiff === 1) {
    detail = tx(lang, 'Last active yesterday', 'آخر نشاط أمس', 'Dernière activité hier');
  } else if (diffHours < 24) {
    if (lang === 'ar') {
      const unit =
        diffHours === 1
          ? 'ساعة'
          : diffHours === 2
            ? 'ساعتين'
            : diffHours >= 3 && diffHours <= 10
              ? `${diffHours} ساعات`
              : `${diffHours} ساعة`;
      detail = `آخر نشاط منذ ${unit}`;
    } else if (lang === 'fr') {
      detail = `Dernière activité il y a ${diffHours} ${diffHours === 1 ? 'heure' : 'heures'}`;
    } else {
      detail = `Last active ${diffHours} ${diffHours === 1 ? 'hour' : 'hours'} ago`;
    }
  } else {
    const locale = lang === 'ar' ? 'ar-EG-u-nu-latn' : lang === 'fr' ? 'fr-FR' : 'en-GB';
    const dateStr = lastDate.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
    detail = tx(
      lang,
      `Last active ${dateStr}`,
      `آخر نشاط ${dateStr}`,
      `Dernière activité le ${dateStr}`,
    );
  }

  return { isActive: false, label: offlineLabel, detail };
}
