import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import jsQR from 'jsqr';
import {
  Camera,
  CheckCircle2,
  KeyRound,
  QrCode,
  Search,
  Upload,
  X,
} from 'lucide-react';
import {
  connectChildByCodeOrToken,
  requestStudentByUsername,
  searchStudentsByUsername,
} from '../../lib/parentApi';
import { UserAvatarCircle } from '../settings/ProfileAvatarUploader';
import { useLanguage } from '../../lib/languageContext';

type ConnectTab = 'qr' | 'code' | 'username';

interface ConnectChildModalProps {
  initialTab?: ConnectTab;
  initialToken?: string | null;
  onClose: () => void;
  onRequestSent: () => void;
}

export function ConnectChildModal({
  initialTab = 'qr',
  initialToken = null,
  onClose,
  onRequestSent,
}: ConnectChildModalProps) {
  const { language, tx } = useLanguage();
  const [tab, setTab] = useState<ConnectTab>(initialToken ? 'code' : initialTab);
  const [codeInput, setCodeInput] = useState(initialToken ?? '');
  const [usernameQuery, setUsernameQuery] = useState('');
  const [searchResults, setSearchResults] = useState<
    Array<{
      id: string;
      username: string;
      displayName: string;
      avatarUrl: string | null;
      connectionStatus: string;
    }>
  >([]);
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Camera QR scanning state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const handledScanRef = useRef(false);

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  useEffect(() => {
    if (tab !== 'qr') {
      stopCamera();
    }
  }, [tab, stopCamera]);

  const submitQrOrCode = useCallback(
    async (value: string, source: 'qr' | 'code') => {
      setBusy(true);
      setError(null);
      setSuccessMessage(null);
      const isToken = value.includes('parentInvite=') || /^[A-Za-z0-9_-]{24,}$/.test(value.trim());
      const res = await connectChildByCodeOrToken(
        isToken ? { token: value.trim(), source } : { code: value.trim(), source },
      );
      setBusy(false);
      if (!res.ok) {
        setError(res.error);
        handledScanRef.current = false;
        return;
      }
      stopCamera();
      setSuccessMessage(`${res.message} (${res.student.displayName} · @${res.student.username})`);
      onRequestSent();
    },
    [onRequestSent, stopCamera],
  );

  // Auto-submit when parent opens a /?parentInvite=<token> link
  const autoSubmittedRef = useRef(false);
  useEffect(() => {
    if (initialToken && !autoSubmittedRef.current) {
      autoSubmittedRef.current = true;
      void submitQrOrCode(initialToken, 'qr');
    }
  }, [initialToken, submitQrOrCode]);

  const scanFrame = useCallback(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || handledScanRef.current) return;

    if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const decoded = jsQR(imageData.data, imageData.width, imageData.height, {
          inversionAttempts: 'dontInvert',
        });
        if (decoded?.data) {
          handledScanRef.current = true;
          stopCamera();
          void submitQrOrCode(decoded.data, 'qr');
          return;
        }
      }
    }
    rafRef.current = window.requestAnimationFrame(scanFrame);
  }, [stopCamera, submitQrOrCode]);

  const startCamera = async () => {
    setCameraError(null);
    setError(null);
    handledScanRef.current = false;
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError(
        language === 'ar'
          ? 'الوصول إلى الكاميرا غير مدعوم في هذا المتصفح. يمكنك رفع لقطة شاشة لرمز QR بدلاً من ذلك.'
          : 'Camera access is not supported in this browser. Upload a QR screenshot instead.',
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);
      window.setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().then(() => {
            rafRef.current = window.requestAnimationFrame(scanFrame);
          });
        }
      }, 40);
    } catch {
      setCameraError(
        language === 'ar'
          ? 'تعذّر الوصول إلى الكاميرا. تحقّق من أذونات الكاميرا أو ارفع صورة رمز QR.'
          : 'Could not access camera. Check camera permissions or upload a QR image.',
      );
      stopCamera();
    }
  };

  const handleUploadQrImage = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setError(null);
    setCameraError(null);

    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0);
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const decoded = jsQR(data.data, data.width, data.height);
        if (!decoded?.data) {
          setError(
            language === 'ar'
              ? 'لم يتم العثور على رمز QR صالح في هذه الصورة. جرّب صورة أوضح أو أدخل رمز الدعوة.'
              : 'No valid QR code found in that image. Try a clearer image or enter the invite code.',
          );
          return;
        }
        void submitQrOrCode(decoded.data, 'qr');
      };
      img.onerror = () =>
        setError(
          language === 'ar'
            ? 'تعذّرت قراءة ملف الصورة المحدد.'
            : 'Could not read the selected image file.',
        );
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const handleSearchUsername = async () => {
    const q = usernameQuery.trim();
    if (q.length < 2) {
      setError(
        tx(
          'Enter at least 2 characters of the student username.',
          'أدخل حرفين على الأقل من اسم مستخدم الطالب.',
        ),
      );
      return;
    }
    setSearching(true);
    setError(null);
    setSuccessMessage(null);
    const res = await searchStudentsByUsername(q);
    setSearching(false);
    setHasSearched(true);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setSearchResults(res.students);
  };

  const handleSendUsernameRequest = async (username: string) => {
    setBusy(true);
    setError(null);
    setSuccessMessage(null);
    const res = await requestStudentByUsername(username);
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setSuccessMessage(`${res.message} (${res.student.displayName} · @${res.student.username})`);
    setSearchResults((prev) =>
      prev.map((s) => (s.username === username ? { ...s, connectionStatus: 'pending' } : s)),
    );
    onRequestSent();
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-xs p-0 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={tx('Connect a child', 'ربط حساب طالب')}
      onClick={() => {
        stopCamera();
        onClose();
      }}
    >
      <div
        className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl bg-[#101010] border border-white/[0.1] text-white p-5 sm:p-6 space-y-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display font-bold text-[20px] text-white">
              {tx('Connect Child', 'ربط حساب ابن أو ابنة')}
            </h2>
            <p className="mt-1 text-[13px] text-[#9A9A9A]">
              {tx(
                'Your child must explicitly approve the request before any academic information is shared.',
                'يجب أن يوافق الطالب صراحةً على الطلب قبل مشاركة أي معلومات دراسية.',
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            aria-label={tx('Close', 'إغلاق')}
            className="min-w-[40px] min-h-[40px] rounded-xl bg-white/[0.06] hover:bg-white/[0.12] flex items-center justify-center cursor-pointer shrink-0"
          >
            <X className="w-4 h-4 text-[#D4D4D4]" />
          </button>
        </div>

        {/* Exactly 3 connection methods */}
        <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#181818] border border-white/[0.06]">
          <button
            type="button"
            onClick={() => {
              setTab('qr');
              setError(null);
            }}
            className={`min-h-[40px] px-2 rounded-lg text-[12px] font-medium flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
              tab === 'qr' ? 'bg-[#FFD600] text-black font-display font-bold' : 'text-[#A3A3A3] hover:text-white'
            }`}
          >
            <QrCode className="w-3.5 h-3.5 shrink-0" />
            <span>{tx('QR Code', 'رمز QR')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('code');
              setError(null);
            }}
            className={`min-h-[40px] px-2 rounded-lg text-[12px] font-medium flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
              tab === 'code' ? 'bg-[#FFD600] text-black font-display font-bold' : 'text-[#A3A3A3] hover:text-white'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5 shrink-0" />
            <span>{tx('Invite Code', 'رمز الدعوة')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('username');
              setError(null);
            }}
            className={`min-h-[40px] px-2 rounded-lg text-[12px] font-medium flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
              tab === 'username' ? 'bg-[#FFD600] text-black font-display font-bold' : 'text-[#A3A3A3] hover:text-white'
            }`}
          >
            <Search className="w-3.5 h-3.5 shrink-0" />
            <span>{tx('Username', 'اسم المستخدم')}</span>
          </button>
        </div>

        {error && (
          <div dir="auto" className="rounded-xl bg-red-500/10 border border-red-400/25 px-3.5 py-2.5 text-[13px] text-red-200">
            {error}
          </div>
        )}

        {successMessage && (
          <div dir="auto" className="rounded-xl bg-[#FFD600]/12 border border-[#FFD600]/35 px-3.5 py-3 text-[13px] text-[#FFE875] flex items-start gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-[#FFD600] shrink-0 mt-0.5" />
            <span>{successMessage}</span>
          </div>
        )}

        {tab === 'qr' && (
          <div className="space-y-4">
            <div className="rounded-2xl bg-[#141414] border border-white/[0.08] overflow-hidden">
              {cameraActive ? (
                <div className="relative aspect-square max-h-[280px] w-full bg-black flex items-center justify-center">
                  <video
                    ref={videoRef}
                    playsInline
                    muted
                    className="w-full h-full object-cover"
                  />
                  <canvas ref={canvasRef} className="hidden" />
                  <div className="pointer-events-none absolute inset-10 border-2 border-[#FFD600]/80 rounded-2xl" />
                </div>
              ) : (
                <div className="p-6 text-center space-y-3">
                  <div className="w-14 h-14 mx-auto rounded-2xl bg-[#FFD600]/10 border border-[#FFD600]/25 flex items-center justify-center">
                    <Camera className="w-6 h-6 text-[#FFD600]" />
                  </div>
                  <p className="text-[14px] font-medium text-white">
                    {tx(
                      "Scan your child's Parent Access QR code",
                      'امسح رمز QR الخاص بوصول ولي الأمر من حساب الطالب',
                    )}
                  </p>
                  <p className="text-[12px] text-[#8E8E8E]">
                    {tx(
                      'Students generate their QR code inside Profile → Parent Access.',
                      'يُنشئ الطالب رمز QR من داخل حسابي ← وصول ولي الأمر.',
                    )}
                  </p>
                </div>
              )}
            </div>

            {cameraError && (
              <p className="text-[12px] text-amber-200">{cameraError}</p>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {cameraActive ? (
                <button
                  type="button"
                  onClick={stopCamera}
                  className="min-h-[46px] px-4 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] text-white text-[14px] font-medium cursor-pointer"
                >
                  {tx('Stop camera', 'إيقاف الكاميرا')}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void startCamera()}
                  disabled={busy}
                  className="min-h-[46px] px-4 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[14px] flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  <Camera className="w-4 h-4 shrink-0" />
                  <span>{tx('Open camera', 'فتح الكاميرا')}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={busy}
                className="min-h-[46px] px-4 rounded-xl bg-[#1A1A1A] hover:bg-[#232323] border border-white/[0.1] text-white text-[14px] font-medium flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                <Upload className="w-4 h-4 shrink-0" />
                <span>{tx('Upload QR image', 'رفع صورة QR')}</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handleUploadQrImage}
                className="hidden"
              />
            </div>
          </div>
        )}

        {tab === 'code' && (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void submitQrOrCode(codeInput, 'code');
            }}
          >
            <div className="space-y-1.5">
              <label htmlFor="parent-invite-code" className="text-[13px] font-medium text-[#D4D4D4]">
                {tx('Invitation code or link', 'رمز أو رابط الدعوة')}
              </label>
              <input
                id="parent-invite-code"
                type="text"
                dir="ltr"
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value)}
                placeholder={tx('ABCD-EFGH or paste invitation link', 'ABCD-EFGH أو الصق رابط الدعوة')}
                className="w-full min-h-[48px] px-4 rounded-xl bg-[#161616] border border-white/[0.12] text-white placeholder:text-[#666] text-[14px] focus:outline-none focus:border-[#FFD600]"
              />
            </div>
            <button
              type="submit"
              disabled={busy || !codeInput.trim()}
              className="w-full min-h-[48px] px-5 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[15px] cursor-pointer disabled:opacity-50"
            >
              {busy
                ? tx('Sending request…', 'جارٍ إرسال الطلب…')
                : tx('Send connection request', 'إرسال طلب الربط')}
            </button>
          </form>
        )}

        {tab === 'username' && (
          <div className="space-y-4">
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void handleSearchUsername();
              }}
            >
              <input
                type="text"
                dir="ltr"
                value={usernameQuery}
                onChange={(e) => setUsernameQuery(e.target.value)}
                placeholder={tx('Search student username', 'ابحث باسم مستخدم الطالب')}
                aria-label={tx('Student username', 'اسم مستخدم الطالب')}
                className="flex-1 min-h-[46px] px-4 rounded-xl bg-[#161616] border border-white/[0.12] text-white placeholder:text-[#666] text-[14px] focus:outline-none focus:border-[#FFD600]"
              />
              <button
                type="submit"
                disabled={searching}
                className="min-h-[46px] px-4 rounded-xl bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[14px] whitespace-nowrap cursor-pointer disabled:opacity-60"
              >
                {searching ? tx('Searching…', 'جارٍ البحث…') : tx('Search', 'بحث')}
              </button>
            </form>

            {searchResults.length > 0 ? (
              <div className="divide-y divide-white/[0.07] rounded-2xl bg-[#151515] border border-white/[0.08]">
                {searchResults.map((s) => (
                  <div key={s.id} className="p-3.5 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <UserAvatarCircle name={s.displayName} avatarUrl={s.avatarUrl} size="sm" />
                      <div className="min-w-0">
                        <p dir="auto" className="text-[14px] font-semibold text-white truncate">{s.displayName}</p>
                        <p className="text-[12px] text-[#8E8E8E] truncate path-ltr">@{s.username}</p>
                      </div>
                    </div>
                    {s.connectionStatus === 'approved' ? (
                      <span className="text-[12px] text-[#FFD600] font-medium whitespace-nowrap">
                        {tx('Connected', 'مرتبط')}
                      </span>
                    ) : s.connectionStatus === 'pending' ? (
                      <span className="text-[12px] text-[#A3A3A3] whitespace-nowrap">
                        {tx('Pending', 'قيد الانتظار')}
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleSendUsernameRequest(s.username)}
                        disabled={busy}
                        className="min-h-[36px] px-3.5 rounded-lg bg-[#FFD600] hover:bg-[#F5CE00] text-black font-display font-bold text-[12px] whitespace-nowrap cursor-pointer disabled:opacity-60"
                      >
                        {tx('Request', 'إرسال طلب')}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ) : hasSearched && !searching ? (
              <p className="text-[13px] text-[#8E8E8E] text-center py-4">
                {tx('No matching student accounts found.', 'لم يتم العثور على حسابات طلاب مطابقة.')}
              </p>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
