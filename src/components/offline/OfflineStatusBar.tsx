import { useCallback, useEffect, useState } from 'react';
import { CloudOff, RefreshCw, AlertTriangle } from 'lucide-react';
import { flushOfflineQueue, getOfflineQueue } from '../../lib/offlineStore';
import { useLanguage } from '../../lib/languageContext';

interface OfflineStatusBarProps {
  userId: string;
}

export function OfflineStatusBar({ userId }: OfflineStatusBarProps) {
  const { tx } = useLanguage();
  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [pendingCount, setPendingCount] = useState<number>(() => getOfflineQueue(userId).length);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const refreshQueueCount = useCallback(() => {
    setPendingCount(getOfflineQueue(userId).length);
  }, [userId]);

  const handleSync = useCallback(async () => {
    if (!navigator.onLine) return;
    setSyncing(true);
    setNotice(null);
    const res = await flushOfflineQueue(userId);
    setSyncing(false);
    refreshQueueCount();
    if (res.conflicts.length > 0) {
      setNotice(
        tx(
          `${res.conflicts.length} offline edit(s) had a conflict with newer server data.`,
          `تعارضت ${res.conflicts.length} تعديلات محلية مع بيانات أحدث على الخادم.`,
        ),
      );
    } else if (res.synced > 0) {
      setNotice(
        tx(
          `Synced ${res.synced} pending offline change(s).`,
          `تمت مزامنة ${res.synced} تغييرات معلّقة بنجاح.`,
        ),
      );
    }
  }, [userId, refreshQueueCount, tx]);

  useEffect(() => {
    const onOnline = () => {
      setOnline(true);
      void handleSync();
    };
    const onOffline = () => setOnline(false);
    const onQueueChange = () => refreshQueueCount();

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('path:offline-queue-changed', onQueueChange);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('path:offline-queue-changed', onQueueChange);
    };
  }, [handleSync, refreshQueueCount]);

  if (online && pendingCount === 0 && !notice) return null;

  return (
    <div
      role="status"
      className="relative z-20 w-full max-w-[680px] mx-auto px-5 sm:px-8 mb-2"
    >
      <div
        className={`rounded-2xl border px-3.5 py-2.5 flex items-center justify-between gap-2.5 text-[12px] ${
          !online
            ? 'bg-[#1D160B] border-[#FFD600]/45 text-[#FFE57F]'
            : 'bg-[#141414] border-[#2A2A2A] text-[#E5E5E5]'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          {!online ? (
            <CloudOff className="w-4 h-4 text-[#FFD600] shrink-0" />
          ) : notice?.includes('conflict') || notice?.includes('تعارضت') ? (
            <AlertTriangle className="w-4 h-4 text-[#FFB84D] shrink-0" />
          ) : (
            <RefreshCw className={`w-4 h-4 text-[#FFD600] shrink-0 ${syncing ? 'animate-spin' : ''}`} />
          )}
          <span className="truncate">
            {!online
              ? tx(
                  'Offline mode — cached plans & drafts available. Submissions require internet.',
                  'وضع عدم الاتصال — الخطط والمسودات المحفوظة متاحة. التسليم يتطلب إنترنت.',
                )
              : notice
                ? notice
                : tx(
                    `${pendingCount} change(s) waiting to sync`,
                    `${pendingCount} تغييرات بانتظار المزامنة`,
                  )}
          </span>
        </div>

        {online && pendingCount > 0 && (
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSync()}
            className="min-h-[28px] px-2.5 rounded-lg bg-[#FFD600] text-black font-display font-bold text-[11px] shrink-0 cursor-pointer"
          >
            {tx('Sync now', 'مزامنة الآن')}
          </button>
        )}
      </div>
    </div>
  );
}
