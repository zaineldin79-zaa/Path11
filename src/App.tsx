import { useEffect, useRef, useState } from 'react';
import { PathElectricArcs } from './components/PathElectricArcs';
import { PathIcon } from './components/PathIcon';
import {
  AuthOptionsView,
  ForgotPasswordView,
  LoginView,
  RegisterView,
  ResetPasswordView,
  SignedInView,
} from './components/AuthViews';
import { PersonalizationQuestionOne } from './components/PersonalizationQuestionOne';
import { PersonalizationLanguage } from './components/PersonalizationLanguage';
import { PersonalizationDiscoverySource } from './components/PersonalizationDiscoverySource';
import { PersonalizationScreenTimeGuess } from './components/PersonalizationScreenTimeGuess';
import { PersonalizationScreenTimeIntro } from './components/PersonalizationScreenTimeIntro';
import { PersonalizationScreenTimeReveal } from './components/PersonalizationScreenTimeReveal';
import { StudentHomeScreen } from './components/StudentHomeScreen';
import { TeacherHomeScreen } from './components/teacher/TeacherHomeScreen';
import { ParentDashboardScreen } from './components/parent/ParentDashboardScreen';
import { SettingsView } from './components/settings/SettingsView';
import { InviteLinkModal } from './components/groups/InviteLinkModal';
import { ClassroomInviteModal } from './components/classrooms/ClassroomInviteModal';
import { VoltAssistant } from './components/volt/VoltAssistant';
import { useVoltActionRefresh } from './lib/voltApi';
import { fetchCurrentUser } from './lib/authApi';
import type { PublicUser } from './lib/authApi';
import { mobileAuthManager } from './lib/mobileAuthManager';
import { useLanguage } from './lib/languageContext';
import { useStudentPresence } from './lib/presenceApi';
import {
  applyAllUserSettings,
  fetchSettingsBundle,
  restoreCachedUiPreferences,
} from './lib/settingsApi';
import {
  clearNavPersistence,
  isUnauthenticatedRestorableScreen,
  readSavedScreen,
  readSavedStudentView,
  readSavedTeacherView,
  readSavedParentView,
  saveScreen,
  saveStudentView,
  saveTeacherView,
  saveParentView,
} from './lib/navPersistence';
import type {
  PersistableScreen,
  StudentContentTab,
  TeacherContentTab,
  ParentContentTab,
} from './lib/navPersistence';

type Screen =
  | 'welcome'
  | 'auth-options'
  | 'register'
  | 'login'
  | 'forgot-password'
  | 'reset-password'
  | 'personalization-q1'
  | 'personalization-language'
  | 'personalization-q2'
  | 'personalization-q3'
  | 'personalization-q4'
  | 'screen-time-intro'
  | 'screen-time-reveal'
  | 'signed-in'
  | 'teacher-classrooms';

function getScreenForUser(user: PublicUser): Screen {
  if (user.personalizationStep === 'complete') {
    return 'signed-in';
  }
  if (user.personalizationStep === 'language' || (!user.userType && !user.language)) {
    return 'personalization-language';
  }
  if (!user.userType) return 'personalization-q1';
  // Goals/improvement step (q2) is skipped for all three roles
  if (
    user.personalizationStep === 'q2' ||
    user.personalizationStep === 'q3' ||
    !user.discoverySource
  ) {
    return 'personalization-q3';
  }
  // Teachers and Parents skip screen-time questions completely
  if (user.userType === 'teacher' || user.userType === 'parent') {
    return 'signed-in';
  }
  if (
    user.personalizationStep === 'q4' ||
    user.estimatedScreenTimeMinutes === null
  ) {
    return 'personalization-q4';
  }
  if (user.actualScreenTimeMinutes !== null) {
    return 'screen-time-reveal';
  }
  return 'screen-time-intro';
}

function resolveRestoredScreen(
  user: PublicUser,
  savedScreen: PersistableScreen | null,
): Screen {
  const onboardingScreen = getScreenForUser(user);
  if (onboardingScreen !== 'signed-in') {
    return onboardingScreen;
  }
  if (user.userType === 'teacher' && savedScreen === 'teacher-classrooms') {
    return 'teacher-classrooms';
  }
  return 'signed-in';
}

function getSafeBackTarget(screen: Screen, user: PublicUser | null): Screen | null {
  switch (screen) {
    case 'auth-options':
      return user ? null : 'welcome';
    case 'register':
    case 'login':
      return user ? null : 'auth-options';
    case 'forgot-password':
      return 'login';
    case 'personalization-q1':
      return user ? 'personalization-language' : null;
    case 'personalization-q2':
    case 'personalization-q3':
      if (!user) return null;
      return user.personalizationStep === 'complete' ? 'signed-in' : 'personalization-q1';
    case 'personalization-q4':
      return user ? 'personalization-q3' : null;
    case 'screen-time-intro':
      return user ? 'personalization-q4' : null;
    case 'screen-time-reveal':
      return user ? 'screen-time-intro' : null;
    case 'teacher-classrooms':
      return 'signed-in';
    case 'welcome':
    case 'personalization-language':
    case 'reset-password':
    case 'signed-in':
    default:
      return null;
  }
}

type TransitionPhase = 'idle' | 'entering' | 'revealing';

const ZOOM_DURATION_MS = 2000;
const HOLD_DURATION_MS = 280;
const REVEAL_DURATION_MS = 620;
const MAX_SCALE = 18;

function easeInOutSine(t: number): number {
  return -(Math.cos(Math.PI * t) - 1) / 2;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export default function App() {
  const { t, setLanguage } = useLanguage();
  const [screen, setScreen] = useState<Screen>('welcome');
  const [authChecking, setAuthChecking] = useState(true);
  const [currentUser, setCurrentUser] = useState<PublicUser | null>(null);
  const [resetToken, setResetToken] = useState<string | null>(null);
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  const [classInviteToken, setClassInviteToken] = useState<string | null>(null);
  const [parentInviteToken, setParentInviteToken] = useState<string | null>(null);
  const [invitePausedForAuth, setInvitePausedForAuth] = useState(false);
  const [studentInitialTab, setStudentInitialTab] = useState<'home' | 'groups'>('home');
  const [studentContentTab, setStudentContentTab] = useState<StudentContentTab>('home');
  const [teacherTab, setTeacherTab] = useState<TeacherContentTab>('home');
  const [parentTab, setParentTab] = useState<ParentContentTab>('home');
  const [loginNotice, setLoginNotice] = useState<string | null>(null);
  const [teacherSettingsOpen, setTeacherSettingsOpen] = useState(false);

  const [isPressed, setIsPressed] = useState(false);
  const [phase, setPhase] = useState<TransitionPhase>('idle');
  const [skipWelcomeEntrance, setSkipWelcomeEntrance] = useState(false);

  const logoWrapperRef = useRef<HTMLDivElement | null>(null);
  const auraNearRef = useRef<HTMLDivElement | null>(null);
  const auraMidRef = useRef<HTMLDivElement | null>(null);
  const auraFarRef = useRef<HTMLDivElement | null>(null);
  const arcsRef = useRef<HTMLDivElement | null>(null);
  const arcsGlowRef = useRef<HTMLDivElement | null>(null);
  const arcsBloomRef = useRef<HTMLDivElement | null>(null);
  const veilRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const pressTimerRef = useRef<number | null>(null);
  const phaseTimersRef = useRef<number[]>([]);

  useStudentPresence(
    Boolean(currentUser && currentUser.userType === 'student' && screen === 'signed-in'),
  );

  const clearPressTimer = () => {
    if (pressTimerRef.current !== null) {
      window.clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
  };

  const clearPhaseTimers = () => {
    phaseTimersRef.current.forEach((id) => window.clearTimeout(id));
    phaseTimersRef.current = [];
  };

  const cancelRaf = () => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  };

  // Restore real persisted session on load, or honor password-reset links
  useEffect(() => {
    let cancelled = false;
    restoreCachedUiPreferences();
    const params = new URLSearchParams(window.location.search);
    const urlResetToken = params.get('reset');
    const urlInviteToken = params.get('invite');
    const urlClassInviteToken = params.get('classInvite');
    const urlParentInviteToken = params.get('parentInvite');

    if (urlInviteToken && urlInviteToken.trim().length >= 16) {
      setInviteToken(urlInviteToken.trim());
    }
    if (urlClassInviteToken && urlClassInviteToken.trim().length >= 16) {
      setClassInviteToken(urlClassInviteToken.trim());
    }
    if (urlParentInviteToken && urlParentInviteToken.trim().length >= 20) {
      setParentInviteToken(urlParentInviteToken.trim());
    }

    if (urlResetToken && urlResetToken.trim().length >= 20) {
      setResetToken(urlResetToken.trim());
      setScreen('reset-password');
      setAuthChecking(false);
      return;
    }

    fetchCurrentUser().then((user) => {
      if (cancelled) return;
      const savedScreen = readSavedScreen();
      if (user) {
        setCurrentUser(user);
        if (user.language === 'ar' || user.language === 'en' || user.language === 'fr') {
          setLanguage(user.language, true);
        }
        void fetchSettingsBundle().then((res) => {
          if (!cancelled && res.ok) {
            applyAllUserSettings(res.data.settings);
          }
        });
        if (user.userType === 'student') {
          const savedView = readSavedStudentView(user.id);
          const nextView: StudentContentTab = savedView ?? 'home';
          setStudentContentTab(nextView);
          setStudentInitialTab(nextView === 'groups' ? 'groups' : 'home');
        } else if (user.userType === 'teacher') {
          const savedTeacherView = readSavedTeacherView(user.id);
          const nextTeacherTab: TeacherContentTab =
            savedTeacherView ?? (savedScreen === 'teacher-classrooms' ? 'classes' : 'home');
          setTeacherTab(nextTeacherTab);
        } else if (user.userType === 'parent') {
          const savedParentView = readSavedParentView(user.id);
          setParentTab(savedParentView ?? 'home');
        }
        setScreen(resolveRestoredScreen(user, savedScreen));
      } else if (isUnauthenticatedRestorableScreen(savedScreen)) {
        setScreen(savedScreen);
      }
      setAuthChecking(false);
    });

    const unsubscribeMobileAuthCleared = mobileAuthManager.onAuthCleared(() => {
      if (cancelled) return;
      setCurrentUser(null);
      setScreen('login');
      setAuthChecking(false);
    });

    return () => {
      cancelled = true;
      unsubscribeMobileAuthCleared();
    };
  }, []);

  // Apply live settings/language changes triggered by AI Volt actions immediately
  useVoltActionRefresh(
    ['settings'],
    (detail) => {
      const nextSettings = detail.extra?.settings as
        | Parameters<typeof applyAllUserSettings>[0]
        | undefined;
      if (nextSettings) {
        applyAllUserSettings(nextSettings);
        if (nextSettings.language) {
          setLanguage(nextSettings.language, true);
        }
      }
    },
    Boolean(currentUser),
  );

  // Persist non-sensitive UI screen state across preview reloads
  useEffect(() => {
    if (authChecking || screen === 'reset-password') return;
    saveScreen(screen);
  }, [authChecking, screen]);

  const screenRef = useRef<Screen>(screen);
  const currentUserRef = useRef<PublicUser | null>(currentUser);
  const lastHistoryScreenRef = useRef<Screen | null>(null);
  const handlingPopStateRef = useRef(false);

  useEffect(() => {
    screenRef.current = screen;
  }, [screen]);

  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);

  // Sync screen transitions with browser/Android back stack safely without loops
  useEffect(() => {
    if (authChecking) return;
    if (handlingPopStateRef.current) {
      handlingPopStateRef.current = false;
      lastHistoryScreenRef.current = screen;
      return;
    }
    if (lastHistoryScreenRef.current === screen) return;

    const isRootBoundary =
      lastHistoryScreenRef.current === null ||
      screen === 'signed-in' ||
      screen === 'welcome' ||
      (lastHistoryScreenRef.current === 'signed-in' && screen === 'auth-options') ||
      (lastHistoryScreenRef.current === 'reset-password' && screen === 'login');

    try {
      if (isRootBoundary) {
        window.history.replaceState({ pathScreen: screen }, '');
      } else {
        window.history.pushState({ pathScreen: screen }, '');
      }
    } catch {
      // ignore history API errors in restricted webviews
    }
    lastHistoryScreenRef.current = screen;
  }, [authChecking, screen]);

  useEffect(() => {
    const handlePopState = () => {
      const target = getSafeBackTarget(screenRef.current, currentUserRef.current);
      if (!target) {
        // Keep user safely on the current root screen (e.g., signed-in or welcome)
        try {
          window.history.pushState({ pathScreen: screenRef.current }, '');
        } catch {
          // ignore
        }
        return;
      }
      handlingPopStateRef.current = true;
      if (target === 'welcome') {
        setSkipWelcomeEntrance(true);
      }
      setScreen(target);
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    return () => {
      cancelRaf();
      clearPressTimer();
      clearPhaseTimers();
    };
  }, []);

  const resetPortalStyles = () => {
    if (logoWrapperRef.current) {
      logoWrapperRef.current.style.transform = '';
      logoWrapperRef.current.style.opacity = '';
    }
    if (auraNearRef.current) {
      auraNearRef.current.style.opacity = '0';
      auraNearRef.current.style.transform = 'scale(1)';
    }
    if (auraMidRef.current) {
      auraMidRef.current.style.opacity = '0';
      auraMidRef.current.style.transform = 'scale(1)';
    }
    if (auraFarRef.current) {
      auraFarRef.current.style.opacity = '0';
      auraFarRef.current.style.transform = 'scale(1)';
    }
    if (arcsRef.current) {
      arcsRef.current.style.transform = '';
      arcsRef.current.style.opacity = '';
    }
    if (arcsGlowRef.current) {
      arcsGlowRef.current.style.transform = '';
      arcsGlowRef.current.style.opacity = '';
    }
    if (arcsBloomRef.current) {
      arcsBloomRef.current.style.transform = '';
      arcsBloomRef.current.style.opacity = '';
    }
    if (veilRef.current) {
      veilRef.current.style.opacity = '0';
      veilRef.current.style.transition = '';
    }
  };

  const handlePressStart = () => {
    if (phase !== 'idle') return;
    clearPressTimer();
    setIsPressed(true);
  };

  const handlePressEnd = () => {
    clearPressTimer();
    pressTimerRef.current = window.setTimeout(() => {
      setIsPressed(false);
      pressTimerRef.current = null;
    }, 100);
  };

  const handleGetStarted = () => {
    if (phase !== 'idle') return;
    cancelRaf();
    clearPressTimer();
    clearPhaseTimers();
    setIsPressed(false);
    setSkipWelcomeEntrance(true);

    const logoEl = logoWrapperRef.current;
    const nearEl = auraNearRef.current;
    const midEl = auraMidRef.current;
    const farEl = auraFarRef.current;
    const arcsEl = arcsRef.current;
    const arcsGlowEl = arcsGlowRef.current;
    const arcsBloomEl = arcsBloomRef.current;
    const veilEl = veilRef.current;

    if (
      !logoEl ||
      !nearEl ||
      !midEl ||
      !farEl ||
      !arcsEl ||
      !arcsGlowEl ||
      !arcsBloomEl ||
      !veilEl
    ) {
      setScreen('auth-options');
      return;
    }

    const rect = logoEl.getBoundingClientRect();
    const logoCenterY = rect.top + rect.height / 2;
    const offsetY = window.innerHeight / 2 - logoCenterY;

    setPhase('entering');

    const prefersReducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches;

    if (prefersReducedMotion) {
      veilEl.style.transition = 'opacity 450ms ease';
      veilEl.style.opacity = '1';
      const toReveal = window.setTimeout(() => {
        setScreen('auth-options');
        setPhase('revealing');
        veilEl.style.transition = `opacity ${REVEAL_DURATION_MS}ms ease`;
        veilEl.style.opacity = '0';
      }, 520);
      const toIdle = window.setTimeout(() => {
        resetPortalStyles();
        setPhase('idle');
      }, 520 + REVEAL_DURATION_MS);
      phaseTimersRef.current = [toReveal, toIdle];
      return;
    }

    const startTime = performance.now();

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / ZOOM_DURATION_MS);

      const glideT = easeOutCubic(Math.min(1, t / 0.48));
      const currentY = offsetY * glideT;

      const scaleT = easeInOutCubic(t);
      const currentScale = Math.pow(MAX_SCALE, scaleT);

      const logoFade = t > 0.88 ? 1 - easeInOutSine((t - 0.88) / 0.12) * 0.2 : 1;

      logoEl.style.transform = `translate3d(0, ${currentY.toFixed(2)}px, 0) scale(${currentScale.toFixed(4)})`;
      logoEl.style.opacity = logoFade.toFixed(3);

      const glowRamp = easeOutCubic(Math.min(1, t / 0.45));
      const glowSpread = easeInOutSine(t);

      nearEl.style.opacity = (glowRamp * 0.92).toFixed(3);
      nearEl.style.transform = `scale(${(1 + glowSpread * 0.04).toFixed(4)})`;

      midEl.style.opacity = (glowRamp * 0.78).toFixed(3);
      midEl.style.transform = `scale(${(1 + glowSpread * 0.1).toFixed(4)})`;

      farEl.style.opacity = (glowRamp * 0.6).toFixed(3);
      farEl.style.transform = `scale(${(1 + glowSpread * 0.19).toFixed(4)})`;

      const arcScale = 1 + easeOutCubic(t) * 0.26;
      const arcOpacity = t < 0.72 ? 1 : Math.max(0, 1 - (t - 0.72) / 0.24);
      arcsEl.style.transform = `scale(${arcScale.toFixed(4)})`;
      arcsEl.style.opacity = arcOpacity.toFixed(3);
      arcsGlowEl.style.transform = `scale(${(arcScale * 1.01).toFixed(4)})`;
      arcsGlowEl.style.opacity = (arcOpacity * 0.92).toFixed(3);
      arcsBloomEl.style.transform = `scale(${(arcScale * 1.03).toFixed(4)})`;
      arcsBloomEl.style.opacity = (arcOpacity * 0.65).toFixed(3);

      const veilT = t > 0.56 ? easeInOutSine((t - 0.56) / 0.44) : 0;
      veilEl.style.opacity = veilT.toFixed(3);

      if (t < 1) {
        rafRef.current = window.requestAnimationFrame(tick);
      } else {
        rafRef.current = null;
        const holdTimer = window.setTimeout(() => {
          // Swap to Account Options directly beneath the golden veil, then smoothly reveal
          setScreen('auth-options');
          setPhase('revealing');

          const revealStart = performance.now();
          const revealTick = (rNow: number) => {
            const rt = Math.min(1, (rNow - revealStart) / REVEAL_DURATION_MS);
            veilEl.style.opacity = (1 - easeInOutSine(rt)).toFixed(3);

            if (rt < 1) {
              rafRef.current = window.requestAnimationFrame(revealTick);
            } else {
              rafRef.current = null;
              resetPortalStyles();
              setPhase('idle');
            }
          };
          rafRef.current = window.requestAnimationFrame(revealTick);
        }, HOLD_DURATION_MS);
        phaseTimersRef.current.push(holdTimer);
      }
    };

    rafRef.current = window.requestAnimationFrame(tick);
  };

  const handleAuthSuccess = (user: PublicUser) => {
    setLoginNotice(null);
    setCurrentUser(user);
    if (user.language === 'ar' || user.language === 'en' || user.language === 'fr') {
      setLanguage(user.language, true);
    }
    setInvitePausedForAuth(false);
    const nextScreen = getScreenForUser(user);
    if (user.userType === 'student') {
      setStudentContentTab('home');
      setStudentInitialTab('home');
      saveStudentView(user.id, 'home');
    } else if (user.userType === 'teacher') {
      setTeacherTab('home');
      saveTeacherView(user.id, 'home');
    } else if (user.userType === 'parent') {
      setParentTab('home');
      saveParentView(user.id, 'home');
    }
    setScreen(nextScreen);
  };

  const handleResetDone = (message: string) => {
    setResetToken(null);
    setLoginNotice(message);
    // Remove reset token from the browser URL bar cleanly
    window.history.replaceState({}, '', window.location.pathname);
    setScreen('login');
  };

  const isEntering = phase === 'entering';
  const isTransitioning = phase !== 'idle';

  if (authChecking) {
    return (
      <main className="min-h-[100dvh] w-full bg-[#080808] flex items-center justify-center">
        <div className="w-14 h-14 opacity-80">
          <PathIcon
            size="100%"
            transparent
            subtleGlow
            className="w-full h-full block"
            title="Loading PATH"
          />
        </div>
      </main>
    );
  }

  return (
    <div className="relative min-h-[100dvh] w-full bg-[#080808] text-white overflow-x-hidden">
      {screen === 'welcome' && (
        <main className="relative min-h-[100dvh] w-full bg-[#080808] text-white overflow-hidden flex flex-col items-center justify-between px-6 sm:px-10 pt-[max(3rem,env(safe-area-inset-top))] pb-[max(2.5rem,env(safe-area-inset-bottom))]">
          {/* Balanced top breathing space */}
          <div className="flex-1 min-h-[16px]" aria-hidden="true" />

          {/* Centered brand block */}
          <div className="relative z-20 flex flex-col items-center text-center w-full max-w-[380px]">
            <div
              ref={logoWrapperRef}
              className={`relative w-[clamp(156px,42vw,212px)] aspect-square flex items-center justify-center will-change-transform ${
                isEntering || skipWelcomeEntrance ? 'opacity-100' : 'animate-path-logo'
              }`}
            >
              {/* Layered logo-shaped light silhouettes emitting directly from the P and lightning fin */}
              <div
                ref={auraFarRef}
                aria-hidden="true"
                className="path-aura-far pointer-events-none absolute inset-0 opacity-0"
              >
                <PathIcon
                  size="100%"
                  transparent
                  solidFill="#FFB800"
                  title=""
                  className="w-full h-full block"
                />
              </div>
              <div
                ref={auraMidRef}
                aria-hidden="true"
                className="path-aura-mid pointer-events-none absolute inset-0 opacity-0"
              >
                <PathIcon
                  size="100%"
                  transparent
                  solidFill="#FFD600"
                  title=""
                  className="w-full h-full block"
                />
              </div>
              <div
                ref={auraNearRef}
                aria-hidden="true"
                className="path-aura-near pointer-events-none absolute inset-0 opacity-0"
              >
                <PathIcon
                  size="100%"
                  transparent
                  solidFill="#FFE652"
                  title=""
                  className="w-full h-full block"
                />
              </div>

              {/* Wide soft luminous bloom behind the shining electrical charges */}
              <div
                ref={arcsBloomRef}
                aria-hidden="true"
                className={`path-arcs-bloom pointer-events-none absolute inset-0 ${
                  isEntering ? 'opacity-65' : 'opacity-45'
                }`}
              >
                <PathElectricArcs surge={isEntering} className="w-full h-full block" />
              </div>

              {/* Tight GPU-cached glow behind the crisp yellow electrical arcs & sparks */}
              <div
                ref={arcsGlowRef}
                aria-hidden="true"
                className={`path-arcs-glow pointer-events-none absolute inset-0 ${
                  isEntering ? 'opacity-92' : 'opacity-72'
                }`}
              >
                <PathElectricArcs surge={isEntering} className="w-full h-full block" />
              </div>

              {/* Crisp foreground yellow electrical arcs & spark motes */}
              <div
                ref={arcsRef}
                aria-hidden="true"
                className={`pointer-events-none absolute inset-0 z-10 ${
                  isEntering ? 'opacity-100' : 'opacity-90'
                }`}
              >
                <PathElectricArcs surge={isEntering} className="w-full h-full block" />
              </div>

              {/* Crisp foreground PATH logo */}
              <PathIcon
                size="100%"
                transparent
                subtleGlow={!isEntering}
                noFilter={isEntering}
                className="relative z-20 w-full h-full block"
                title="PATH logo"
              />
            </div>

            <h1
              className={`font-brand-latin mt-5 pl-[0.18em] font-black text-[clamp(2.125rem,7vw,2.875rem)] leading-none tracking-[0.18em] text-white select-none ${
                isEntering
                  ? 'animate-portal-ui-exit'
                  : skipWelcomeEntrance
                    ? 'opacity-100'
                    : 'animate-path-title'
              }`}
            >
              PATH
            </h1>

            <p
              className={`mt-8 font-display font-semibold text-[clamp(1.375rem,5vw,1.75rem)] leading-[1.35] tracking-[-0.015em] select-none ${
                isEntering
                  ? 'animate-portal-ui-exit'
                  : skipWelcomeEntrance
                    ? 'opacity-100'
                    : 'animate-path-slogan'
              }`}
            >
              <span className="block text-white">{t('sloganLine1')}</span>
              <span className="block text-white">{t('sloganLine2')}</span>
              <span className="block text-[#FFD600]">{t('sloganLine3')}</span>
            </p>
          </div>

          {/* Balanced lower breathing space */}
          <div className="flex-1 min-h-[36px]" aria-hidden="true" />

          {/* Primary action in the natural mobile thumb zone */}
          <div
            className={`relative z-20 w-full max-w-[360px] ${
              isEntering
                ? 'animate-portal-ui-exit pointer-events-none'
                : isTransitioning
                  ? 'opacity-100 pointer-events-none'
                  : skipWelcomeEntrance
                    ? 'opacity-100'
                    : 'animate-path-cta'
            }`}
          >
            <button
              type="button"
              onClick={handleGetStarted}
              onPointerDown={handlePressStart}
              onPointerUp={handlePressEnd}
              onPointerCancel={handlePressEnd}
              onPointerLeave={() => {
                clearPressTimer();
                setIsPressed(false);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  handlePressStart();
                }
              }}
              onKeyUp={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  handlePressEnd();
                }
              }}
              disabled={isTransitioning}
              aria-pressed={isPressed}
              className={`w-full min-h-[56px] px-8 rounded-2xl font-display font-bold text-[16px] tracking-[0.01em] text-black flex items-center justify-center whitespace-nowrap select-none cursor-pointer transition-[transform,background-color] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FFD600] disabled:cursor-default ${
                isPressed
                  ? 'bg-[#E6C000] scale-[0.97]'
                  : 'bg-[#FFD600] hover:bg-[#F5CE00] active:bg-[#E6C000] active:scale-[0.97]'
              }`}
            >
              {t('getStarted')}
            </button>
          </div>
        </main>
      )}

      {screen === 'auth-options' && (
        <AuthOptionsView
          onBackToWelcome={() => {
            setSkipWelcomeEntrance(true);
            setScreen('welcome');
          }}
          onSelectCreate={() => {
            setLoginNotice(null);
            setScreen('register');
          }}
          onSelectLogin={() => {
            setLoginNotice(null);
            setScreen('login');
          }}
        />
      )}

      {screen === 'register' && (
        <RegisterView
          onBack={() => setScreen('auth-options')}
          onGoToLogin={() => {
            setLoginNotice(null);
            setScreen('login');
          }}
          onSuccess={handleAuthSuccess}
        />
      )}

      {screen === 'login' && (
        <LoginView
          onBack={() => setScreen('auth-options')}
          onGoToRegister={() => {
            setLoginNotice(null);
            setScreen('register');
          }}
          onGoToForgot={() => setScreen('forgot-password')}
          onSuccess={handleAuthSuccess}
          notice={loginNotice}
        />
      )}

      {screen === 'forgot-password' && (
        <ForgotPasswordView onBack={() => setScreen('login')} />
      )}

      {screen === 'reset-password' && resetToken && (
        <ResetPasswordView token={resetToken} onDone={handleResetDone} />
      )}

      {screen === 'personalization-language' && currentUser && (
        <PersonalizationLanguage
          initialLanguage={currentUser.language ?? null}
          progress={0.18}
          onComplete={(updatedUser, chosenLanguage) => {
            setLanguage(chosenLanguage, true);
            setCurrentUser(updatedUser);
            setScreen(getScreenForUser(updatedUser));
          }}
        />
      )}

      {screen === 'personalization-q1' && currentUser && (
        <PersonalizationQuestionOne
          initialSelection={currentUser.userType}
          onBack={() => setScreen('personalization-language')}
          onComplete={(updatedUser) => {
            setCurrentUser(updatedUser);
            setScreen(getScreenForUser(updatedUser));
          }}
        />
      )}

      {(screen === 'personalization-q2' || screen === 'personalization-q3') && currentUser && (
        <PersonalizationDiscoverySource
          initialSource={currentUser.discoverySource}
          progress={currentUser.userType === 'student' ? 0.55 : 0.9}
          onBack={() =>
            setScreen(
              currentUser.personalizationStep === 'complete'
                ? 'signed-in'
                : 'personalization-q1',
            )
          }
          onComplete={(updatedUser) => {
            setCurrentUser(updatedUser);
            setScreen(getScreenForUser(updatedUser));
          }}
        />
      )}

      {screen === 'personalization-q4' && currentUser && (
        <PersonalizationScreenTimeGuess
          initialMinutes={currentUser.estimatedScreenTimeMinutes}
          onBack={() => setScreen('personalization-q3')}
          onComplete={(updatedUser) => {
            setCurrentUser(updatedUser);
            setScreen('screen-time-intro');
          }}
        />
      )}

      {screen === 'screen-time-intro' && currentUser && (
        <PersonalizationScreenTimeIntro
          estimatedMinutes={currentUser.estimatedScreenTimeMinutes ?? 300}
          onBack={() => setScreen('personalization-q4')}
          onActualRetrieved={(updatedUser) => {
            setCurrentUser(updatedUser);
            setScreen('screen-time-reveal');
          }}
          onCompleteWithoutData={(updatedUser) => {
            setCurrentUser(updatedUser);
            setScreen('signed-in');
          }}
        />
      )}

      {screen === 'screen-time-reveal' &&
        currentUser &&
        currentUser.actualScreenTimeMinutes !== null && (
          <PersonalizationScreenTimeReveal
            estimatedMinutes={currentUser.estimatedScreenTimeMinutes ?? 0}
            actualMinutes={currentUser.actualScreenTimeMinutes}
            period={currentUser.screenTimePeriod}
            onBack={() => setScreen('screen-time-intro')}
            onComplete={(updatedUser) => {
              setCurrentUser(updatedUser);
              setScreen('signed-in');
            }}
          />
        )}

      {(screen === 'signed-in' || screen === 'teacher-classrooms') &&
        currentUser &&
        (currentUser.userType === 'student' ? (
          <StudentHomeScreen
            user={currentUser}
            initialTab={studentInitialTab}
            initialContentTab={studentContentTab}
            onContentTabChange={(tab) => {
              setStudentContentTab(tab);
              setStudentInitialTab(tab === 'groups' ? 'groups' : 'home');
              saveStudentView(currentUser.id, tab);
            }}
            onUserUpdated={(updatedUser) => setCurrentUser(updatedUser)}
            onEditPersonalization={() => setScreen('personalization-q3')}
            onLogout={() => {
              clearNavPersistence();
              setCurrentUser(null);
              setStudentInitialTab('home');
              setStudentContentTab('home');
              setScreen('auth-options');
            }}
          />
        ) : currentUser.userType === 'teacher' ? (
          <TeacherHomeScreen
            user={currentUser}
            initialTab={screen === 'teacher-classrooms' ? 'classes' : teacherTab}
            onTabChange={(tab) => {
              setTeacherTab(tab);
              saveTeacherView(currentUser.id, tab);
              if (screen === 'teacher-classrooms' && tab !== 'classes') {
                setScreen('signed-in');
              }
            }}
            onUserUpdated={(updatedUser) => setCurrentUser(updatedUser)}
            onEditPersonalization={() => setScreen('personalization-q3')}
            onLogout={() => {
              clearNavPersistence();
              setTeacherSettingsOpen(false);
              setTeacherTab('home');
              setCurrentUser(null);
              setStudentInitialTab('home');
              setStudentContentTab('home');
              setScreen('auth-options');
            }}
          />
        ) : currentUser.userType === 'parent' ? (
          <ParentDashboardScreen
            user={currentUser}
            initialTab={parentTab}
            initialInviteToken={parentInviteToken}
            onConsumeInviteToken={() => {
              setParentInviteToken(null);
              if (window.location.search.includes('parentInvite=')) {
                window.history.replaceState({}, '', window.location.pathname);
              }
            }}
            onTabChange={(tab) => {
              setParentTab(tab);
              saveParentView(currentUser.id, tab);
            }}
            onUserUpdated={(updatedUser) => setCurrentUser(updatedUser)}
            onEditPersonalization={() => setScreen('personalization-q3')}
            onLogout={() => {
              clearNavPersistence();
              setParentTab('home');
              setParentInviteToken(null);
              setCurrentUser(null);
              setStudentInitialTab('home');
              setStudentContentTab('home');
              setScreen('auth-options');
            }}
          />
        ) : (
          <>
            <SignedInView
              user={currentUser}
              onOpenSettings={() => setTeacherSettingsOpen(true)}
              onEditPersonalization={() => setScreen('personalization-q3')}
              onLogout={() => {
                clearNavPersistence();
                setTeacherSettingsOpen(false);
                setCurrentUser(null);
                setStudentInitialTab('home');
                setStudentContentTab('home');
                setScreen('auth-options');
              }}
            />
            {teacherSettingsOpen && (
              <SettingsView
                user={currentUser}
                onClose={() => setTeacherSettingsOpen(false)}
                onUserUpdated={(updatedUser) => setCurrentUser(updatedUser)}
                onEditPersonalization={() => {
                  setTeacherSettingsOpen(false);
                  setScreen('personalization-q3');
                }}
                onLogout={() => {
                  clearNavPersistence();
                  setTeacherSettingsOpen(false);
                  setCurrentUser(null);
                  setStudentInitialTab('home');
                  setStudentContentTab('home');
                  setScreen('auth-options');
                }}
              />
            )}
          </>
        ))}

      {/* Floating VOLT AI Assistant available throughout Student, Teacher, and Parent experiences */}
      {(screen === 'signed-in' || screen === 'teacher-classrooms') &&
        currentUser &&
        (currentUser.userType === 'student' ||
          currentUser.userType === 'teacher' ||
          currentUser.userType === 'parent') && (
          <VoltAssistant
            userId={currentUser.id}
            role={currentUser.userType}
            currentView={
              currentUser.userType === 'student'
                ? studentContentTab
                : currentUser.userType === 'teacher'
                  ? screen === 'teacher-classrooms'
                    ? 'classes'
                    : teacherTab
                  : parentTab
            }
          />
        )}

      {/* Shared invitation link modal opened from ?invite=<token> */}
      {inviteToken && !authChecking && !invitePausedForAuth && (
        <InviteLinkModal
          inviteToken={inviteToken}
          isAuthenticated={Boolean(currentUser)}
          onClose={() => {
            setInviteToken(null);
            setInvitePausedForAuth(false);
            window.history.replaceState({}, '', window.location.pathname);
          }}
          onRequireAuth={() => {
            setInvitePausedForAuth(true);
            setScreen('auth-options');
          }}
          onJoined={() => {
            setInviteToken(null);
            setInvitePausedForAuth(false);
            window.history.replaceState({}, '', window.location.pathname);
            setStudentContentTab('groups');
            setStudentInitialTab('groups');
            if (currentUser?.userType === 'student') {
              saveStudentView(currentUser.id, 'groups');
            }
          }}
        />
      )}

      {/* Shared classroom invitation link modal opened from ?classInvite=<token> */}
      {classInviteToken && !authChecking && !invitePausedForAuth && (
        <ClassroomInviteModal
          inviteToken={classInviteToken}
          isAuthenticated={Boolean(currentUser)}
          onClose={() => {
            setClassInviteToken(null);
            setInvitePausedForAuth(false);
            window.history.replaceState({}, '', window.location.pathname);
          }}
          onRequireAuth={() => {
            setInvitePausedForAuth(true);
            setScreen('auth-options');
          }}
          onJoined={() => {
            setClassInviteToken(null);
            setInvitePausedForAuth(false);
            window.history.replaceState({}, '', window.location.pathname);
            setStudentContentTab('groups');
            setStudentInitialTab('groups');
            if (currentUser?.userType === 'student') {
              saveStudentView(currentUser.id, 'groups');
            }
          }}
        />
      )}

      {/* Full-screen yellow transition veil bridging the logo zoom straight into Account Options */}
      <div
        ref={veilRef}
        aria-hidden="true"
        className="path-light-veil pointer-events-none fixed inset-0 z-50 opacity-0"
      />
    </div>
  );
}
