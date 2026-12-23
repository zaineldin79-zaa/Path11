import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, DatabaseBackup, RotateCcw, ShieldCheck } from 'lucide-react';
import { createBackup, fetchBackups, restoreBackup, verifyBackup } from '../../lib/expansionApi';
import type { BackupRecord } from '../../lib/expansionApi';
import { SettingsCard, SettingsNotice } from './SettingsPrimitives';
import { useLanguage } from '../../lib/languageContext';
import { playPathSound } from '../../lib/pathAudio';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function DataBackupPanel() {
  const { tx } = useLanguage();
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const [verifiedMap, setVerifiedMap] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; message: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await fetchBackups();
    setLoading(false);
    if (res.ok) setBackups(res.data.backups);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async () => {
    setCreating(true);
    setNotice(null);
    const res = await createBackup();
    setCreating(false);
    if (!res.ok) {
      setNotice({ tone: 'error', message: res.error });
      return;
    }
    setBackups((prev) => [res.data.backup, ...prev]);
    setNotice({
      tone: 'success',
      message: tx(
        'Server-side backup created and checksum verified.',
        'تم إنشاء نسخة احتياطية على الخادم والتحقق من بصمتها الرقمية.',
      ),
    });
    playPathSound('ui_success');
  };

  const handleVerify = async (id: string) => {
    setBusyId(id);
    setNotice(null);
    const res = await verifyBackup(id);
    setBusyId(null);
    if (!res.ok) {
      setNotice({ tone: 'error', message: res.error });
      return;
    }
    setVerifiedMap((prev) => ({ ...prev, [id]: res.data.verified }));
    setNotice({
      tone: res.data.verified ? 'success' : 'error',
      message: res.data.verified
        ? tx('SHA-256 integrity verified successfully.', 'تم التحقق من سلامة النسخة الاحتياطية بنجاح.')
        : res.data.reason || tx('Integrity verification failed.', 'فشل التحقق من سلامة النسخة.'),
    });
  };

  const handleRestore = async (id: string) => {
    setBusyId(id);
    setNotice(null);
    const res = await restoreBackup(id);
    setBusyId(null);
    setConfirmRestoreId(null);
    if (!res.ok) {
      setNotice({ tone: 'error', message: res.error });
      return;
    }
    setNotice({
      tone: 'success',
      message: tx(
        `Restore complete (${res.data.restoredCount} item(s) recovered).`,
        `اكتملت الاستعادة (${res.data.restoredCount} عنصر تمت استعادته).`,
      ),
    });
    playPathSound('ui_success');
  };

  return (
    <div className="space-y-4 text-start">
      <SettingsCard>
        <div className="p-4 space-y-3">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#1B1606] border border-[#FFD600]/35 flex items-center justify-center shrink-0">
              <DatabaseBackup className="w-4 h-4 text-[#FFD600]" />
            </div>
            <div className="space-y-1">
              <p className="font-display font-bold text-[15px] text-white">
                {tx('Data Backup & Recovery', 'النسخ الاحتياطي والاستعادة')}
              </p>
              <p className="text-[12.5px] text-[#9A9A9A] leading-relaxed">
                {tx(
                  'Snapshots are stored securely server-side outside public web paths, protected by owner-only access and SHA-256 integrity checks.',
                  'تُحفظ النسخ الاحتياطية بأمان على الخادم خارج المسارات العامة، ومحمية بصلاحية المالك فقط وفحص سلامة SHA-256.',
                )}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={creating}
            onClick={() => void handleCreate()}
            className="w-full min-h-[44px] px-4 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[13.5px] cursor-pointer disabled:opacity-60"
          >
            {creating
              ? tx('Creating Backup…', 'جارٍ إنشاء النسخة…')
              : tx('Create Backup Now', 'إنشاء نسخة احتياطية الآن')}
          </button>
        </div>
      </SettingsCard>

      {notice && <SettingsNotice tone={notice.tone} message={notice.message} />}

      {loading ? (
        <p className="text-[13px] text-[#8C8C8C] text-center py-4">
          {tx('Loading backups…', 'جارٍ تحميل النسخ…')}
        </p>
      ) : backups.length === 0 ? (
        <SettingsCard>
          <div className="p-5 text-center">
            <p className="text-[13px] text-[#9A9A9A]">
              {tx('No backups created yet for your account.', 'لا توجد نسخ احتياطية لحسابك بعد.')}
            </p>
          </div>
        </SettingsCard>
      ) : (
        <div className="space-y-2.5">
          {backups.map((b) => (
            <SettingsCard key={b.id}>
              <div className="p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <p className="text-[13.5px] font-semibold text-white path-ltr">
                      {b.createdAt.slice(0, 19).replace('T', ' ')}
                    </p>
                    <p className="text-[11.5px] text-[#8C8C8C] tabular-nums path-ltr">
                      {formatBytes(b.sizeBytes)} · SHA-256: {b.sha256Short}…
                    </p>
                  </div>
                  {verifiedMap[b.id] === true && (
                    <CheckCircle2 className="w-4 h-4 text-[#A3E635] shrink-0" />
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busyId === b.id}
                    onClick={() => void handleVerify(b.id)}
                    className="min-h-[34px] px-3 rounded-lg bg-[#1A1A1A] border border-[#2C2C2C] text-[12px] text-white inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-[#FFD600]" />
                    <span>{tx('Verify Integrity', 'التحقق من السلامة')}</span>
                  </button>
                  {confirmRestoreId === b.id ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyId === b.id}
                        onClick={() => void handleRestore(b.id)}
                        className="min-h-[34px] px-3 rounded-lg bg-[#FFD600] text-black font-bold text-[12px] cursor-pointer"
                      >
                        {tx('Confirm Restore', 'تأكيد الاستعادة')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRestoreId(null)}
                        className="min-h-[34px] px-2.5 rounded-lg bg-[#1F1F1F] text-[#A3A3A3] text-[12px] cursor-pointer"
                      >
                        {tx('Cancel', 'إلغاء')}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={busyId === b.id}
                      onClick={() => setConfirmRestoreId(b.id)}
                      className="min-h-[34px] px-3 rounded-lg bg-[#1A1A1A] border border-[#2C2C2C] text-[12px] text-[#CFCFCF] inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>{tx('Restore Missing Items', 'استعادة العناصر المحذوفة')}</span>
                    </button>
                  )}
                </div>
              </div>
            </SettingsCard>
          ))}
        </div>
      )}
    </div>
  );
}
