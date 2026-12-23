import { useState } from 'react';
import { Volume2, VolumeX, Zap } from 'lucide-react';
import { useLanguage } from '../../lib/languageContext';
import { playPathSound, triggerPathHaptic } from '../../lib/pathAudio';
import { updateUserPreferences } from '../../lib/settingsApi';
import type { UserSettingsData } from '../../lib/settingsApi';
import {
  SettingsCard,
  SettingsNotice,
  SettingsToggleRow,
} from './SettingsPrimitives';

export function SoundHapticsSettingsPanel({
  settings,
  userType,
  onSettingsUpdated,
}: {
  settings: UserSettingsData;
  userType?: 'student' | 'teacher' | 'parent' | null;
  onSettingsUpdated: (next: UserSettingsData) => void;
}) {
  const { tx } = useLanguage();
  const isStudent = userType === 'student';
  const [saving, setSaving] = useState(false);
  const [draftVolume, setDraftVolume] = useState<number>(
    typeof settings.soundVolume === 'number' ? settings.soundVolume : 75,
  );
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; message: string } | null>(
    null,
  );

  const supportsVibration =
    typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';

  const patch = async (
    next: Partial<Omit<UserSettingsData, 'updatedAt'>>,
    previewSound?: Parameters<typeof playPathSound>[0],
  ) => {
    setSaving(true);
    setNotice(null);
    const res = await updateUserPreferences(next);
    setSaving(false);
    if (!res.ok) {
      setNotice({ tone: 'error', message: res.error });
      return;
    }
    onSettingsUpdated(res.settings);
    setDraftVolume(res.settings.soundVolume);
    if (previewSound) {
      playPathSound(previewSound, { ignoreCooldown: true, bypassFocusMute: true });
    }
    setNotice({
      tone: 'success',
      message: tx('Sound & Haptics preferences saved.', 'تم حفظ تفضيلات الصوت والاهتزاز.'),
    });
  };

  const masterOn = settings.soundEnabled !== false;

  return (
    <div className="space-y-4">
      {notice && <SettingsNotice tone={notice.tone} message={notice.message} />}

      <SettingsCard
        title={tx('Master audio', 'الصوت الرئيسي')}
        description={tx(
          'Control PATH’s futuristic sound experience. Device mute settings and active focus sessions are always respected.',
          'تحكم في تجربة الصوت المستقبلية داخل PATH. يحترم التطبيق دائماً وضع الصامت وجلسات التركيز النشطة.',
        )}
      >
        <SettingsToggleRow
          title={tx('All PATH sound effects', 'جميع المؤثرات الصوتية في PATH')}
          description={tx(
            'Enable or mute interface, achievement, VOLT, and notification sounds across your account.',
            'تفعيل أو كتم أصوات الواجهة والإنجازات وVOLT والإشعارات في حسابك.',
          )}
          checked={masterOn}
          disabled={saving}
          onChange={(next) => void patch({ soundEnabled: next }, next ? 'ui_success' : undefined)}
        />

        <div className="px-4 py-4 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              {masterOn && draftVolume > 0 ? (
                <Volume2 className="w-4 h-4 text-[#FFD600] shrink-0" strokeWidth={2.2} />
              ) : (
                <VolumeX className="w-4 h-4 text-[#8F8F8F] shrink-0" strokeWidth={2.2} />
              )}
              <span className="text-[14.5px] font-medium text-white">
                {tx('Sound volume', 'مستوى الصوت')}
              </span>
            </div>
            <span className="text-[13px] font-display font-bold text-[#FFD600] tabular-nums path-ltr">
              {draftVolume}%
            </span>
          </div>

          <input
            type="range"
            min={0}
            max={100}
            step={5}
            dir="ltr"
            aria-label={tx('Sound volume', 'مستوى الصوت')}
            value={draftVolume}
            disabled={saving || !masterOn}
            onChange={(e) => setDraftVolume(Number(e.target.value))}
            onPointerUp={() => {
              if (draftVolume !== settings.soundVolume) {
                void patch({ soundVolume: draftVolume }, 'ui_success');
              }
            }}
            onKeyUp={() => {
              if (draftVolume !== settings.soundVolume) {
                void patch({ soundVolume: draftVolume }, 'ui_success');
              }
            }}
            className="w-full h-2 rounded-full bg-[#242424] accent-[#FFD600] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          />
        </div>
      </SettingsCard>

      <SettingsCard
        title={tx('Sound categories', 'فئات المؤثرات الصوتية')}
        description={tx(
          'Fine-tune each audio layer independently without losing your saved volume.',
          'اضبط كل فئة صوتية على حدة دون فقدان مستوى الصوت المحفوظ.',
        )}
      >
        <SettingsToggleRow
          title={tx('Interface sound effects', 'أصوات الواجهة')}
          description={tx(
            'Subtle clicks, task completion chimes, and assignment submission confirmations.',
            'نقرات خفيفة ونغمات إنجاز المهام وتأكيد تسليم الواجبات.',
          )}
          checked={settings.soundUiEnabled !== false}
          disabled={saving || !masterOn}
          onChange={(next) => void patch({ soundUiEnabled: next }, next ? 'task_complete' : undefined)}
        />

        {isStudent && (
          <SettingsToggleRow
            title={tx('Focus Timer sounds', 'أصوات مؤقت التركيز')}
            description={tx(
              'Activation pulse, 50-minute completion chime, and 10-minute break transition.',
              'نبضة البدء ونغمة اكتمال 50 دقيقة وانتقال استراحة 10 دقائق.',
            )}
            checked={settings.focusSoundEnabled !== false}
            disabled={saving || !masterOn}
            onChange={(next) => void patch({ focusSoundEnabled: next }, next ? 'focus_start' : undefined)}
          />
        )}

        <SettingsToggleRow
          title={tx('Classroom Summit achievements', 'أصوات إنجازات قمة الفصل')}
          description={tx(
            'Synchronized climbing, overtaking sparkle, gentle descend, and #1 victory fanfare.',
            'أصوات الصعود والتجاوز والهبوط الهادئ ونغمة الفوز بالمركز الأول.',
          )}
          checked={settings.soundSummitEnabled !== false}
          disabled={saving || !masterOn}
          onChange={(next) => void patch({ soundSummitEnabled: next }, next ? 'summit_overtake' : undefined)}
        />

        <SettingsToggleRow
          title={tx('VOLT sounds', 'أصوات VOLT')}
          description={tx(
            'Friendly pop, greeting chime, soft processing pulse, and subtle reply tones.',
            'صوت ظهور ودود وترحيب دافئ ونبضة تفكير وتأكيد هادئ للردود.',
          )}
          checked={settings.soundVoltEnabled !== false}
          disabled={saving || !masterOn}
          onChange={(next) => void patch({ soundVoltEnabled: next }, next ? 'volt_greet' : undefined)}
        />

        <SettingsToggleRow
          title={tx('Notification sounds', 'أصوات الإشعارات')}
          description={tx(
            'Quiet glass chime when new important alerts arrive while PATH is open.',
            'نغمة هادئة عند وصول تنبيهات مهمة جديدة أثناء فتح PATH.',
          )}
          checked={settings.soundNotificationsEnabled !== false}
          disabled={saving || !masterOn}
          onChange={(next) =>
            void patch({ soundNotificationsEnabled: next }, next ? 'notification' : undefined)
          }
        />

        {isStudent && (
          <SettingsToggleRow
            title={tx('Haptics & vibration', 'الاهتزاز والتفاعل اللمسي')}
            description={
              supportsVibration
                ? tx(
                    'Light tactile feedback on completions, rank overtakes, and timer transitions.',
                    'اهتزاز خفيف عند الإنجازات والتجاوز وتغييرات المؤقت.',
                  )
                : tx(
                    'Saved for supported Android and mobile devices. Not available in this browser.',
                    'محفوظ للأجهزة المحمولة المدعومة. غير متاح في هذا المتصفح.',
                  )
            }
            checked={settings.focusVibrationEnabled !== false}
            disabled={saving}
            onChange={(next) => {
              if (next) triggerPathHaptic(18);
              void patch({ focusVibrationEnabled: next });
            }}
          />
        )}
      </SettingsCard>

      <SettingsCard
        title={tx('Preview signature sounds', 'معاينة أصوات PATH المميزة')}
        description={tx(
          'Test how PATH sounds right now at your selected volume.',
          'جرّب أصوات PATH الآن بمستوى الصوت المحدد.',
        )}
      >
        <div className="p-4 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <button
            type="button"
            disabled={!masterOn || draftVolume <= 0}
            onClick={() =>
              playPathSound('task_complete', {
                ignoreCooldown: true,
                bypassFocusMute: true,
                overridePrefs: { soundVolume: draftVolume, soundUiEnabled: true },
              })
            }
            className="min-h-[42px] px-3 rounded-xl bg-[#171717] hover:bg-[#1F1F1F] border border-[#2A2A2A] text-[13px] font-semibold text-white cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
          >
            {tx('Task chime', 'نغمة مهمة')}
          </button>
          <button
            type="button"
            disabled={!masterOn || draftVolume <= 0}
            onClick={() =>
              playPathSound('summit_overtake', {
                ignoreCooldown: true,
                bypassFocusMute: true,
                overridePrefs: { soundVolume: draftVolume, soundSummitEnabled: true },
              })
            }
            className="min-h-[42px] px-3 rounded-xl bg-[#171717] hover:bg-[#1F1F1F] border border-[#2A2A2A] text-[13px] font-semibold text-white cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
          >
            {tx('Summit overtake', 'تجاوز القمة')}
          </button>
          <button
            type="button"
            disabled={!masterOn || draftVolume <= 0}
            onClick={() => {
              playPathSound('summit_victory', {
                ignoreCooldown: true,
                bypassFocusMute: true,
                overridePrefs: { soundVolume: draftVolume, soundSummitEnabled: true },
              });
              triggerPathHaptic([20, 40, 35]);
            }}
            className="min-h-[42px] px-3 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[13px] inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
          >
            <Zap className="w-3.5 h-3.5 fill-current" />
            <span>{tx('#1 Victory', 'نغمة الصدارة')}</span>
          </button>
        </div>
      </SettingsCard>
    </div>
  );
}
