import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeEvent, PointerEvent as ReactPointerEvent } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  CheckCircle2,
  Crop,
  Eye,
  FileText,
  ImagePlus,
  Loader2,
  RefreshCw,
  RotateCcw,
  RotateCw,
  ScanLine,
  SlidersHorizontal,
  Sparkles,
  SwitchCamera,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import {
  FULL_FRAME_QUAD,
  buildMultiPagePdf,
  createScanPageFromBlob,
  processScanPage,
} from '../../lib/pathScanProcessor';
import type {
  ScanEnhancementMode,
  ScanPage,
  ScanPoint,
  ScanQuad,
} from '../../lib/pathScanProcessor';

export interface PathScanOriginalPage {
  pageIndex: number;
  filename: string;
  mimeType: string;
  blob: Blob;
}

export interface PathScanResult {
  pdfFile: File;
  pageCount: number;
  originals: PathScanOriginalPage[];
  compressedForLimit: boolean;
}

interface PathScanModalProps {
  title?: string;
  subtitle?: string;
  defaultFilename?: string;
  submitLabel?: string;
  maxBytes?: number;
  maxPages?: number;
  onClose: () => void;
  onComplete: (result: PathScanResult) => Promise<void> | void;
}

type ScannerStep = 'capture' | 'edit' | 'preview';

const MODE_OPTIONS: Array<{
  id: ScanEnhancementMode;
  label: string;
  hint: string;
}> = [
  { id: 'document', label: 'Document', hint: 'Clean paper, removes shadows, keeps symbols sharp' },
  { id: 'grayscale', label: 'Grayscale', hint: 'Balanced monochrome for pencil & ink handwriting' },
  { id: 'colour', label: 'Colour', hint: 'Natural colour with gentle glare & light correction' },
];

export function PathScanModal({
  title = 'PATH Scan',
  subtitle = 'Capture, straighten, enhance, and combine pages into one PDF.',
  defaultFilename,
  submitLabel = 'Save & Submit PDF',
  maxBytes = 9.5 * 1024 * 1024,
  maxPages = 20,
  onClose,
  onComplete,
}: PathScanModalProps) {
  const [step, setStep] = useState<ScannerStep>('capture');
  const [pages, setPages] = useState<ScanPage[]>([]);
  const [activePageId, setActivePageId] = useState<string | null>(null);
  const [retakeTargetId, setRetakeTargetId] = useState<string | null>(null);

  // Camera state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraState, setCameraState] = useState<
    'starting' | 'active' | 'denied' | 'unavailable'
  >('starting');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [hasMultipleCameras, setHasMultipleCameras] = useState(false);

  // Inputs
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const nativeCameraInputRef = useRef<HTMLInputElement | null>(null);
  const replacePageInputRef = useRef<HTMLInputElement | null>(null);

  // Processing & edit state
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [defaultMode, setDefaultMode] = useState<ScanEnhancementMode>('document');
  const [compareMode, setCompareMode] = useState(false);
  const [cropEditing, setCropEditing] = useState(false);
  const [draftQuad, setDraftQuad] = useState<ScanQuad | null>(null);
  const [draggingCorner, setDraggingCorner] = useState<number | null>(null);
  const cropStageRef = useRef<HTMLDivElement | null>(null);

  // Preview / PDF submit state
  const [pdfFilename, setPdfFilename] = useState(
    defaultFilename || `PATH-Scan-${new Date().toISOString().slice(0, 10)}`,
  );
  const [qualityConfirmOpen, setQualityConfirmOpen] = useState(false);
  const [exporting, setExporting] = useState(false);

  const activePage = pages.find((p) => p.id === activePageId) ?? pages[0] ?? null;
  const flaggedPages = pages
    .map((page, index) => ({ page, index }))
    .filter((item) => item.page.quality.overall !== 'good');
  const poorPagesCount = flaggedPages.filter((i) => i.page.quality.overall === 'poor').length;

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const startCamera = useCallback(
    async (preferredFacing: 'environment' | 'user') => {
      stopCamera();
      setCameraError(null);
      setCameraState('starting');

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraState('unavailable');
        setCameraError(
          'Live camera is not available in this browser. You can import images from your gallery or use your device camera picker below.',
        );
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: preferredFacing },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
        });
        streamRef.current = stream;

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }

        if (navigator.mediaDevices.enumerateDevices) {
          const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
          const cams = devices.filter((d) => d.kind === 'videoinput');
          setHasMultipleCameras(cams.length > 1);
        }

        setCameraState('active');
      } catch (err) {
        const name = err instanceof Error ? err.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setCameraState('denied');
          setCameraError(
            'Camera permission was denied. Enable camera access in your browser settings, or import photos from your gallery below.',
          );
        } else {
          setCameraState('unavailable');
          setCameraError(
            'Could not open a camera on this device. You can import photos from your gallery or take a photo with your device picker.',
          );
        }
      }
    },
    [stopCamera],
  );

  // Start camera only while on capture step
  useEffect(() => {
    if (step === 'capture') {
      void startCamera(facingMode);
    } else {
      stopCamera();
    }
    return () => {
      stopCamera();
    };
  }, [step, facingMode, startCamera, stopCamera]);

  // Attach stream if video mounts after stream becomes ready
  useEffect(() => {
    if (step === 'capture' && cameraState === 'active' && videoRef.current && streamRef.current) {
      if (videoRef.current.srcObject !== streamRef.current) {
        videoRef.current.srcObject = streamRef.current;
        void videoRef.current.play().catch(() => undefined);
      }
    }
  }, [step, cameraState]);

  const handleClose = () => {
    stopCamera();
    onClose();
  };

  const ingestImageBlob = async (blob: Blob, filename: string, replaceId?: string | null) => {
    setError(null);
    if (!replaceId && pages.length >= maxPages) {
      setError(`Maximum ${maxPages} pages per scan.`);
      return;
    }

    setBusyMessage('Detecting edges & enhancing page…');
    try {
      const targetIndex = replaceId
        ? pages.findIndex((p) => p.id === replaceId)
        : pages.length;
      const pageNum = targetIndex >= 0 ? targetIndex + 1 : pages.length + 1;
      const scanned = await createScanPageFromBlob(blob, filename, pageNum, defaultMode);

      if (replaceId) {
        setPages((prev) =>
          prev.map((p) =>
            p.id === replaceId ? { ...scanned, id: replaceId, pageLabel: p.pageLabel } : p,
          ),
        );
        setActivePageId(replaceId);
        setRetakeTargetId(null);
      } else {
        setPages((prev) => [...prev, scanned]);
        setActivePageId(scanned.id);
      }

      setDraftQuad(null);
      setCropEditing(false);
      setCompareMode(false);
      setStep('edit');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not process this image. Please try again.',
      );
    } finally {
      setBusyMessage(null);
    }
  };

  const handleCaptureFrame = async () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) {
      setError('Camera preview is not ready yet. Please wait a moment and try again.');
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setError('Could not capture frame.');
      return;
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.92),
    );
    if (!blob) {
      setError('Failed to encode captured frame.');
      return;
    }

    await ingestImageBlob(blob, `scan-capture-${Date.now()}.jpg`, retakeTargetId);
  };

  const handleGalleryImport = async (e: ChangeEvent<HTMLInputElement>, replaceOnly = false) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;

    const validFiles = files.filter((f) =>
      ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(f.type.toLowerCase()),
    );
    if (validFiles.length === 0) {
      setError('Please choose JPEG, PNG, or WebP images.');
      return;
    }

    if (replaceOnly && activePage) {
      await ingestImageBlob(validFiles[0], validFiles[0].name, activePage.id);
      return;
    }

    setError(null);
    setBusyMessage(`Processing ${validFiles.length} image${validFiles.length > 1 ? 's' : ''}…`);
    try {
      const remaining = Math.max(0, maxPages - pages.length);
      if (remaining === 0) {
        setError(`Maximum ${maxPages} pages per scan.`);
        return;
      }
      const slice = validFiles.slice(0, remaining);
      if (validFiles.length > remaining) {
        setError(`Added the first ${remaining} pages (maximum ${maxPages} pages per scan).`);
      }

      const newPages: ScanPage[] = [];
      for (let i = 0; i < slice.length; i++) {
        const f = slice[i];
        setBusyMessage(`Enhancing page ${i + 1} of ${slice.length}…`);
        const page = await createScanPageFromBlob(
          f,
          f.name,
          pages.length + i + 1,
          defaultMode,
        );
        newPages.push(page);
      }

      if (retakeTargetId && newPages.length === 1) {
        setPages((prev) =>
          prev.map((p) =>
            p.id === retakeTargetId ? { ...newPages[0], id: retakeTargetId } : p,
          ),
        );
        setActivePageId(retakeTargetId);
        setRetakeTargetId(null);
      } else {
        setPages((prev) => [...prev, ...newPages]);
        setActivePageId(newPages[newPages.length - 1].id);
      }

      setDraftQuad(null);
      setCropEditing(false);
      setCompareMode(false);
      setStep(newPages.length > 1 ? 'preview' : 'edit');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not import selected image(s).',
      );
    } finally {
      setBusyMessage(null);
    }
  };

  const reprocessActivePage = async (
    page: ScanPage,
    patch: Partial<Pick<ScanPage, 'mode' | 'rotation' | 'quad' | 'useOriginal' | 'edgesDetected'>>,
  ) => {
    setBusyMessage('Updating page…');
    setError(null);
    try {
      const updated = await processScanPage({
        id: page.id,
        createdAt: page.createdAt,
        originalDataUrl: page.originalDataUrl,
        originalBlob: page.originalBlob,
        originalWidth: page.originalWidth,
        originalHeight: page.originalHeight,
        originalFilename: page.originalFilename,
        quad: patch.quad ?? page.quad,
        edgesDetected: patch.edgesDetected ?? page.edgesDetected,
        rotation: patch.rotation ?? page.rotation,
        mode: patch.mode ?? page.mode,
        useOriginal: patch.useOriginal ?? page.useOriginal,
        pageLabel: page.pageLabel,
      });
      setPages((prev) => prev.map((p) => (p.id === page.id ? updated : p)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reprocess page.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleRotate = async (page: ScanPage, delta: 90 | -90) => {
    const nextRot = (((page.rotation + delta) % 360) + 360) % 360 as 0 | 90 | 180 | 270;
    await reprocessActivePage(page, { rotation: nextRot });
  };

  const handleMovePage = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= pages.length) return;
    setPages((prev) => {
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const handleDeletePage = (pageId: string) => {
    setPages((prev) => {
      const next = prev.filter((p) => p.id !== pageId);
      if (activePageId === pageId) {
        setActivePageId(next[0]?.id ?? null);
      }
      if (next.length === 0) {
        setStep('capture');
      }
      return next;
    });
  };

  const handleStartRetake = (pageId: string) => {
    setRetakeTargetId(pageId);
    setCropEditing(false);
    setDraftQuad(null);
    setStep('capture');
  };

  // Drag handlers for 4-corner manual crop adjustment
  const updateCornerFromPointer = (clientX: number, clientY: number, cornerIdx: number) => {
    const el = cropStageRef.current;
    if (!el || !draftQuad) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = Math.min(0.995, Math.max(0.005, (clientX - rect.left) / rect.width));
    const y = Math.min(0.995, Math.max(0.005, (clientY - rect.top) / rect.height));
    const nextQuad = [...draftQuad] as ScanQuad;
    nextQuad[cornerIdx] = { x, y };
    setDraftQuad(nextQuad);
  };

  const handleCornerPointerDown = (cornerIdx: number) => (e: ReactPointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDraggingCorner(cornerIdx);
  };

  const handleStagePointerMove = (e: ReactPointerEvent) => {
    if (draggingCorner === null) return;
    updateCornerFromPointer(e.clientX, e.clientY, draggingCorner);
  };

  const handleStagePointerUp = () => {
    setDraggingCorner(null);
  };

  const handleApplyCrop = async () => {
    if (!activePage || !draftQuad) return;
    setCropEditing(false);
    const quadToApply = draftQuad;
    setDraftQuad(null);
    await reprocessActivePage(activePage, {
      quad: quadToApply,
      useOriginal: false,
      edgesDetected: true,
    });
  };

  const handleAttemptSubmit = async (confirmedPoorQuality = false) => {
    if (pages.length === 0) {
      setError('Capture or import at least one page first.');
      return;
    }

    if (flaggedPages.length > 0 && !confirmedPoorQuality) {
      setQualityConfirmOpen(true);
      return;
    }

    setQualityConfirmOpen(false);
    setError(null);
    setExporting(true);
    setBusyMessage('Combining pages into a single PDF…');

    try {
      const built = await buildMultiPagePdf(pages, {
        filename: pdfFilename,
        maxBytes,
      });

      const originals: PathScanOriginalPage[] = pages.map((page, idx) => ({
        pageIndex: idx,
        filename: page.originalFilename || `page-${idx + 1}.jpg`,
        mimeType: page.originalBlob.type || 'image/jpeg',
        blob: page.originalBlob,
      }));

      setBusyMessage('Saving scanned document…');
      await onComplete({
        pdfFile: built.pdfFile,
        pageCount: built.pageCount,
        originals,
        compressedForLimit: built.compressedForLimit,
      });
      stopCamera();
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to create or upload PDF. Your scanned pages are still safe here.',
      );
    } finally {
      setExporting(false);
      setBusyMessage(null);
    }
  };

  const polygonPointsAttr = (quad: ScanQuad) =>
    quad.map((p: ScanPoint) => `${p.x * 100},${p.y * 100}`).join(' ');

  return (
    <div
      className="fixed inset-0 z-[70] bg-[#080808] text-white flex flex-col overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      {/* Hidden inputs */}
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        className="hidden"
        onChange={(e) => void handleGalleryImport(e, false)}
      />
      <input
        ref={nativeCameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => void handleGalleryImport(e, false)}
      />
      <input
        ref={replacePageInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => void handleGalleryImport(e, true)}
      />

      {/* Top header */}
      <header className="px-4 py-3 border-b border-[#1F1F1F] bg-[#0B0B0B] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[#FFD600] text-black flex items-center justify-center shrink-0">
            <ScanLine className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="font-display font-extrabold text-[15px] leading-tight truncate">
              {title}
              {retakeTargetId && step === 'capture' && (
                <span className="ml-2 text-[#FFD600] text-[12px] font-semibold">
                  · Retaking page
                </span>
              )}
            </h2>
            <p className="text-[11px] text-[#8E8E8E] truncate">{subtitle}</p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {pages.length > 0 && (
            <div className="hidden sm:flex items-center bg-[#151515] border border-[#262626] rounded-xl p-0.5 text-[11.5px] font-semibold">
              <button
                type="button"
                onClick={() => {
                  setCropEditing(false);
                  setStep('capture');
                }}
                className={`px-2.5 py-1.5 rounded-lg cursor-pointer ${
                  step === 'capture' ? 'bg-[#FFD600] text-black' : 'text-[#A3A3A3] hover:text-white'
                }`}
              >
                Scan
              </button>
              <button
                type="button"
                onClick={() => {
                  setCropEditing(false);
                  setStep('edit');
                }}
                className={`px-2.5 py-1.5 rounded-lg cursor-pointer ${
                  step === 'edit' ? 'bg-[#FFD600] text-black' : 'text-[#A3A3A3] hover:text-white'
                }`}
              >
                Edit
              </button>
              <button
                type="button"
                onClick={() => {
                  setCropEditing(false);
                  setStep('preview');
                }}
                className={`px-2.5 py-1.5 rounded-lg cursor-pointer ${
                  step === 'preview' ? 'bg-[#FFD600] text-black' : 'text-[#A3A3A3] hover:text-white'
                }`}
              >
                PDF ({pages.length})
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={handleClose}
            aria-label="Close scanner"
            className="w-9 h-9 rounded-xl bg-[#181818] border border-[#2A2A2A] text-[#B5B5B5] hover:text-white flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Error & busy notices */}
      {error && (
        <div
          role="alert"
          className="px-4 py-2.5 bg-[#2A1111] border-b border-[#5A2020] text-[#FF9B9B] text-[12.5px] flex items-center justify-between gap-2 shrink-0"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-[#FF9B9B] hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {busyMessage && (
        <div className="px-4 py-2 bg-[#1B1704] border-b border-[#FFD600]/30 text-[#FFD600] text-[12px] font-medium flex items-center gap-2 shrink-0">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          <span>{busyMessage}</span>
        </div>
      )}

      {/* Main content area */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {/* STEP 1: CAMERA CAPTURE */}
        {step === 'capture' && (
          <div className="flex-1 min-h-0 flex flex-col bg-black relative">
            <div className="flex-1 min-h-0 relative flex items-center justify-center overflow-hidden">
              {cameraState === 'active' ? (
                <>
                  <video
                    ref={videoRef}
                    playsInline
                    muted
                    autoPlay
                    className="w-full h-full object-contain bg-black"
                  />
                  {/* Lightweight document alignment guide */}
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6 sm:p-10">
                    <div className="w-full max-w-[460px] h-full max-h-[640px] border-2 border-[#FFD600]/65 rounded-2xl relative shadow-[0_0_0_9999px_rgba(0,0,0,0.28)]">
                      <span className="absolute -top-0.5 -left-0.5 w-6 h-6 border-t-4 border-l-4 border-[#FFD600] rounded-tl-xl" />
                      <span className="absolute -top-0.5 -right-0.5 w-6 h-6 border-t-4 border-r-4 border-[#FFD600] rounded-tr-xl" />
                      <span className="absolute -bottom-0.5 -left-0.5 w-6 h-6 border-b-4 border-l-4 border-[#FFD600] rounded-bl-xl" />
                      <span className="absolute -bottom-0.5 -right-0.5 w-6 h-6 border-b-4 border-r-4 border-[#FFD600] rounded-br-xl" />
                      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-black/75 border border-[#FFD600]/30 text-[11px] text-[#FFD600] font-medium whitespace-nowrap">
                        Align all 4 paper edges inside frame
                      </div>
                    </div>
                  </div>
                </>
              ) : cameraState === 'starting' ? (
                <div className="flex flex-col items-center gap-3 p-6 text-center">
                  <Loader2 className="w-8 h-8 text-[#FFD600] animate-spin" />
                  <p className="text-[13.5px] text-[#C8C8C8]">Starting camera…</p>
                </div>
              ) : (
                <div className="max-w-md mx-auto p-6 text-center space-y-4">
                  <div className="w-14 h-14 mx-auto rounded-2xl bg-[#1A1A1A] border border-[#2F2F2F] flex items-center justify-center text-[#FFD600]">
                    <Camera className="w-7 h-7" />
                  </div>
                  <div className="space-y-1.5">
                    <h3 className="font-display font-bold text-[16px] text-white">
                      {cameraState === 'denied' ? 'Camera Permission Needed' : 'Camera Unavailable'}
                    </h3>
                    <p className="text-[12.5px] text-[#A3A3A3] leading-relaxed">
                      {cameraError}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={() => nativeCameraInputRef.current?.click()}
                      className="min-h-[42px] px-4 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[13px] inline-flex items-center gap-2 cursor-pointer"
                    >
                      <Camera className="w-4 h-4" />
                      <span>Use Device Camera</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => galleryInputRef.current?.click()}
                      className="min-h-[42px] px-4 rounded-xl bg-[#181818] border border-[#2F2F2F] text-white text-[13px] font-semibold inline-flex items-center gap-2 cursor-pointer"
                    >
                      <ImagePlus className="w-4 h-4 text-[#FFD600]" />
                      <span>Import from Gallery</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void startCamera(facingMode)}
                      className="min-h-[42px] px-3.5 rounded-xl bg-[#121212] border border-[#2A2A2A] text-[#B5B5B5] hover:text-white text-[12.5px] inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Retry</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Capture enhancement mode strip */}
            <div className="px-4 py-2 bg-[#0D0D0D] border-t border-[#1D1D1D] flex items-center justify-center gap-2 overflow-x-auto shrink-0">
              {MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setDefaultMode(opt.id)}
                  className={`px-3 py-1 rounded-lg text-[11.5px] font-semibold border cursor-pointer shrink-0 ${
                    defaultMode === opt.id
                      ? 'bg-[#FFD600]/15 border-[#FFD600] text-[#FFD600]'
                      : 'bg-[#151515] border-[#262626] text-[#9A9A9A]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* Camera bottom controls */}
            <div className="px-5 py-4 bg-[#0B0B0B] border-t border-[#1F1F1F] flex items-center justify-between gap-4 shrink-0">
              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                disabled={Boolean(busyMessage)}
                className="min-w-[84px] min-h-[46px] px-3 rounded-2xl bg-[#181818] border border-[#2A2A2A] text-[12px] font-semibold text-white inline-flex flex-col items-center justify-center gap-0.5 cursor-pointer disabled:opacity-50"
              >
                <ImagePlus className="w-4 h-4 text-[#FFD600]" />
                <span>Gallery</span>
              </button>

              <div className="flex items-center gap-3">
                {hasMultipleCameras && cameraState === 'active' && (
                  <button
                    type="button"
                    onClick={() =>
                      setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'))
                    }
                    aria-label="Switch camera"
                    className="w-11 h-11 rounded-full bg-[#1C1C1C] border border-[#323232] text-white flex items-center justify-center cursor-pointer"
                  >
                    <SwitchCamera className="w-4.5 h-4.5" />
                  </button>
                )}

                <button
                  type="button"
                  disabled={cameraState !== 'active' || Boolean(busyMessage)}
                  onClick={() => void handleCaptureFrame()}
                  aria-label="Capture page"
                  className="w-[68px] h-[68px] rounded-full border-4 border-[#FFD600] bg-white/10 p-1 flex items-center justify-center cursor-pointer disabled:opacity-35 active:scale-95 transition-transform"
                >
                  <span className="w-full h-full rounded-full bg-[#FFD600] flex items-center justify-center text-black">
                    <Camera className="w-6 h-6" />
                  </span>
                </button>
              </div>

              {pages.length > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setRetakeTargetId(null);
                    setStep('preview');
                  }}
                  className="min-w-[84px] min-h-[46px] px-3 rounded-2xl bg-[#1D1805] border border-[#FFD600]/50 text-[#FFD600] text-[12px] font-bold inline-flex flex-col items-center justify-center gap-0.5 cursor-pointer"
                >
                  <FileText className="w-4 h-4" />
                  <span>Done ({pages.length})</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => nativeCameraInputRef.current?.click()}
                  disabled={Boolean(busyMessage)}
                  className="min-w-[84px] min-h-[46px] px-3 rounded-2xl bg-[#181818] border border-[#2A2A2A] text-[12px] font-semibold text-[#C8C8C8] inline-flex flex-col items-center justify-center gap-0.5 cursor-pointer disabled:opacity-50"
                >
                  <Camera className="w-4 h-4 text-[#FFD600]" />
                  <span>Photo</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* STEP 2: PAGE EDIT, CROP, ENHANCE & COMPARE */}
        {step === 'edit' && activePage && (
          <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
            {/* Image stage */}
            <div className="flex-1 min-h-0 bg-[#050505] p-3 sm:p-5 flex items-center justify-center overflow-auto relative">
              {cropEditing && draftQuad ? (
                <div
                  ref={cropStageRef}
                  onPointerMove={handleStagePointerMove}
                  onPointerUp={handleStagePointerUp}
                  onPointerCancel={handleStagePointerUp}
                  className="relative inline-block max-w-full max-h-full select-none touch-none"
                >
                  <img
                    src={activePage.originalDataUrl}
                    alt="Adjust document corners"
                    draggable={false}
                    className="max-h-[58vh] lg:max-h-[68vh] w-auto object-contain rounded-xl border border-[#2C2C2C]"
                  />
                  <svg
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    className="absolute inset-0 w-full h-full pointer-events-none"
                  >
                    <polygon
                      points={polygonPointsAttr(draftQuad)}
                      fill="rgba(255,214,0,0.12)"
                      stroke="#FFD600"
                      strokeWidth="0.8"
                    />
                  </svg>
                  {draftQuad.map((pt, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onPointerDown={handleCornerPointerDown(idx)}
                      aria-label={`Corner ${idx + 1}`}
                      style={{
                        left: `${pt.x * 100}%`,
                        top: `${pt.y * 100}%`,
                      }}
                      className="absolute -translate-x-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-[#FFD600]/25 border-2 border-[#FFD600] flex items-center justify-center cursor-grab active:cursor-grabbing"
                    >
                      <span className="w-2.5 h-2.5 rounded-full bg-[#FFD600]" />
                    </button>
                  ))}
                </div>
              ) : compareMode ? (
                <div className="w-full max-w-4xl grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                  <div className="space-y-1.5 text-center">
                    <span className="inline-block px-2.5 py-0.5 rounded-full bg-[#1C1C1C] text-[11px] font-semibold text-[#C8C8C8]">
                      Original Photo
                    </span>
                    <img
                      src={activePage.originalDataUrl}
                      alt="Original capture"
                      className="w-full max-h-[56vh] object-contain rounded-xl border border-[#2A2A2A] bg-black"
                    />
                  </div>
                  <div className="space-y-1.5 text-center">
                    <span className="inline-block px-2.5 py-0.5 rounded-full bg-[#FFD600] text-black text-[11px] font-bold">
                      {activePage.useOriginal
                        ? 'Using Original'
                        : `Enhanced (${activePage.mode})`}
                    </span>
                    <img
                      src={activePage.enhancedDataUrl}
                      alt="Enhanced scan"
                      className="w-full max-h-[56vh] object-contain rounded-xl border border-[#FFD600]/45 bg-white"
                    />
                  </div>
                </div>
              ) : (
                <img
                  src={activePage.enhancedDataUrl}
                  alt={activePage.pageLabel}
                  className="max-h-[58vh] lg:max-h-[70vh] max-w-full object-contain rounded-xl border border-[#2A2A2A] bg-white shadow-2xl"
                />
              )}
            </div>

            {/* Right / bottom edit controls */}
            <aside className="w-full lg:w-[340px] border-t lg:border-t-0 lg:border-l border-[#1F1F1F] bg-[#101010] p-4 space-y-4 overflow-y-auto shrink-0 max-h-[45vh] lg:max-h-none">
              <div className="flex items-center justify-between gap-2">
                <span className="font-display font-bold text-[14px] text-white">
                  Page {pages.findIndex((p) => p.id === activePage.id) + 1} of {pages.length}
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 ${
                    activePage.quality.overall === 'good'
                      ? 'bg-[#0F2617] text-[#4CE58A]'
                      : activePage.quality.overall === 'warning'
                        ? 'bg-[#292006] text-[#FFD600]'
                        : 'bg-[#2D1111] text-[#FF8A8A]'
                  }`}
                >
                  {activePage.quality.overall === 'good' ? (
                    <CheckCircle2 className="w-3 h-3" />
                  ) : (
                    <AlertTriangle className="w-3 h-3" />
                  )}
                  {activePage.quality.overall === 'good'
                    ? 'Good quality'
                    : activePage.quality.overall === 'warning'
                      ? 'Check warnings'
                      : 'Retake advised'}
                </span>
              </div>

              {/* Quality warnings */}
              {activePage.quality.issues.length > 0 && (
                <div className="rounded-2xl bg-[#191407] border border-[#5B450B] p-3 space-y-2">
                  {activePage.quality.issues.map((issue, i) => (
                    <div key={`${issue.code}-${i}`} className="flex items-start gap-2">
                      <AlertTriangle
                        className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${
                          issue.severity === 'critical' ? 'text-[#FF7A7A]' : 'text-[#FFD600]'
                        }`}
                      />
                      <div>
                        <p className="text-[12px] font-semibold text-white">{issue.label}</p>
                        <p className="text-[11px] text-[#BEB79E] leading-snug">{issue.advice}</p>
                      </div>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() => handleStartRetake(activePage.id)}
                    className="w-full min-h-[34px] rounded-lg bg-[#FFD600]/15 border border-[#FFD600]/45 text-[#FFD600] text-[11.5px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Retake this page</span>
                  </button>
                </div>
              )}

              {/* Enhancement mode */}
              <div className="space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8E8E8E] flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[#FFD600]" />
                  <span>Enhancement Mode</span>
                </p>
                <div className="grid grid-cols-3 gap-1.5">
                  {MODE_OPTIONS.map((opt) => {
                    const selected = !activePage.useOriginal && activePage.mode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={Boolean(busyMessage)}
                        onClick={() =>
                          void reprocessActivePage(activePage, {
                            mode: opt.id,
                            useOriginal: false,
                          })
                        }
                        className={`min-h-[36px] rounded-xl text-[12px] font-semibold border cursor-pointer disabled:opacity-50 ${
                          selected
                            ? 'bg-[#FFD600] border-[#FFD600] text-black'
                            : 'bg-[#171717] border-[#2A2A2A] text-[#C8C8C8] hover:border-[#444]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
                <p className="text-[11px] text-[#7F7F7F]">
                  Original capture is always preserved so symbols, math notation, and diagrams stay recoverable.
                </p>
              </div>

              {/* Crop & compare actions */}
              {cropEditing ? (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setDraftQuad(FULL_FRAME_QUAD);
                    }}
                    className="flex-1 min-h-[38px] rounded-xl bg-[#1A1A1A] border border-[#2D2D2D] text-[12px] text-[#D4D4D4] cursor-pointer"
                  >
                    Full Frame
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCropEditing(false);
                      setDraftQuad(null);
                    }}
                    className="flex-1 min-h-[38px] rounded-xl bg-[#1A1A1A] border border-[#2D2D2D] text-[12px] text-[#A3A3A3] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleApplyCrop()}
                    className="flex-1 min-h-[38px] rounded-xl bg-[#FFD600] text-black font-bold text-[12px] inline-flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Apply</span>
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setCompareMode(false);
                      setDraftQuad(activePage.quad);
                      setCropEditing(true);
                    }}
                    className="min-h-[38px] px-3 rounded-xl bg-[#171717] border border-[#2A2A2A] text-[12px] text-white inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Crop className="w-3.5 h-3.5 text-[#FFD600]" />
                    <span>Crop & Straighten</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCompareMode((v) => !v)}
                    className={`min-h-[38px] px-3 rounded-xl border text-[12px] inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                      compareMode
                        ? 'bg-[#FFD600]/15 border-[#FFD600] text-[#FFD600]'
                        : 'bg-[#171717] border-[#2A2A2A] text-white'
                    }`}
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>{compareMode ? 'Hide Compare' : 'Compare Original'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyMessage)}
                    onClick={() => void handleRotate(activePage, -90)}
                    className="min-h-[38px] px-3 rounded-xl bg-[#171717] border border-[#2A2A2A] text-[12px] text-[#D4D4D4] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Rotate Left</span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyMessage)}
                    onClick={() => void handleRotate(activePage, 90)}
                    className="min-h-[38px] px-3 rounded-xl bg-[#171717] border border-[#2A2A2A] text-[12px] text-[#D4D4D4] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                    <span>Rotate Right</span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyMessage)}
                    onClick={() =>
                      void reprocessActivePage(activePage, {
                        useOriginal: !activePage.useOriginal,
                      })
                    }
                    className="min-h-[38px] px-3 rounded-xl bg-[#171717] border border-[#2A2A2A] text-[12px] text-[#D4D4D4] inline-flex items-center justify-center gap-1.5 cursor-pointer col-span-2"
                  >
                    <Undo2 className="w-3.5 h-3.5 text-[#FFD600]" />
                    <span>
                      {activePage.useOriginal
                        ? 'Re-apply Automatic Enhancement'
                        : 'Recover Original Unedited Photo'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleStartRetake(activePage.id)}
                    className="min-h-[38px] px-3 rounded-xl bg-[#171717] border border-[#2A2A2A] text-[12px] text-[#D4D4D4] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Camera className="w-3.5 h-3.5" />
                    <span>Retake</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => replacePageInputRef.current?.click()}
                    className="min-h-[38px] px-3 rounded-xl bg-[#171717] border border-[#2A2A2A] text-[12px] text-[#D4D4D4] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <ImagePlus className="w-3.5 h-3.5" />
                    <span>Replace</span>
                  </button>
                </div>
              )}

              {/* Bottom edit nav */}
              <div className="pt-2 border-t border-[#222] flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setRetakeTargetId(null);
                    setStep('capture');
                  }}
                  className="flex-1 min-h-[42px] px-3 rounded-xl bg-[#181818] border border-[#2E2E2E] text-[12.5px] font-semibold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Camera className="w-4 h-4 text-[#FFD600]" />
                  <span>Add Page</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStep('preview')}
                  className="flex-1 min-h-[42px] px-3 rounded-xl bg-[#FFD600] text-black font-display font-bold text-[13px] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <span>Preview PDF ({pages.length})</span>
                </button>
              </div>
            </aside>
          </div>
        )}

        {/* STEP 3: MULTI-PAGE DOCUMENT PREVIEW & SUBMIT */}
        {step === 'preview' && (
          <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6">
            <div className="max-w-4xl mx-auto space-y-4">
              {/* Quality banner */}
              {flaggedPages.length > 0 ? (
                <div className="rounded-2xl bg-[#1B1406] border border-[#6E5310] p-4 space-y-2.5">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle
                      className={`w-5 h-5 mt-0.5 shrink-0 ${
                        poorPagesCount > 0 ? 'text-[#FF7A7A]' : 'text-[#FFD600]'
                      }`}
                    />
                    <div className="space-y-1">
                      <p className="text-[13.5px] font-bold text-white">
                        {flaggedPages.length} page{flaggedPages.length > 1 ? 's' : ''} may have
                        quality issues
                      </p>
                      <p className="text-[12px] text-[#CFC3A4]">
                        Check flagged pages below before submitting so handwriting, diagrams, and
                        equations remain readable for marking.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {flaggedPages.map(({ page, index }) => (
                      <button
                        key={page.id}
                        type="button"
                        onClick={() => {
                          setActivePageId(page.id);
                          setStep('edit');
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-[#271E09] border border-[#7A5E14] text-[11.5px] text-[#FFD600] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <SlidersHorizontal className="w-3 h-3" />
                        <span>
                          Page {index + 1}: {page.quality.issues[0]?.label}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="rounded-2xl bg-[#0D2114] border border-[#1E5632] p-3.5 flex items-center gap-2.5 text-[12.5px] text-[#6AEAA0]">
                  <CheckCircle2 className="w-4.5 h-4.5 shrink-0" />
                  <span>All {pages.length} scanned page{pages.length > 1 ? 's' : ''} passed quality checks.</span>
                </div>
              )}

              {/* Filename + limit info */}
              <div className="rounded-2xl bg-[#121212] border border-[#242424] p-4 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                <label className="block flex-1 space-y-1.5">
                  <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#8E8E8E]">
                    PDF Document Name
                  </span>
                  <div className="flex items-center rounded-xl bg-[#191919] border border-[#2E2E2E] px-3 focus-within:border-[#FFD600]">
                    <input
                      type="text"
                      value={pdfFilename}
                      onChange={(e) => setPdfFilename(e.target.value)}
                      maxLength={80}
                      className="flex-1 min-h-[40px] bg-transparent text-[13.5px] text-white focus:outline-none"
                    />
                    <span className="text-[12px] text-[#888]">.pdf</span>
                  </div>
                </label>
                <div className="text-[11.5px] text-[#9A9A9A] shrink-0">
                  {pages.length} page{pages.length > 1 ? 's' : ''} · Max{' '}
                  {maxBytes >= 1024 * 1024
                    ? `${(maxBytes / (1024 * 1024)).toFixed(1)} MB`
                    : `${Math.round(maxBytes / 1024)} KB`}
                </div>
              </div>

              {/* Pages grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {pages.map((page, idx) => (
                  <div
                    key={page.id}
                    className={`rounded-2xl bg-[#121212] border overflow-hidden flex flex-col ${
                      page.quality.overall === 'poor'
                        ? 'border-[#8C2F2F]'
                        : page.quality.overall === 'warning'
                          ? 'border-[#6A5110]'
                          : 'border-[#262626]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActivePageId(page.id);
                        setStep('edit');
                      }}
                      className="relative bg-[#070707] aspect-[3/4] flex items-center justify-center p-2 cursor-pointer overflow-hidden"
                    >
                      <img
                        src={page.enhancedDataUrl}
                        alt={`Page ${idx + 1}`}
                        className="max-w-full max-h-full object-contain rounded-lg bg-white"
                      />
                      <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-full bg-black/80 border border-white/15 text-[11px] font-bold text-white">
                        Page {idx + 1}
                      </span>
                      {page.quality.overall !== 'good' && (
                        <span
                          className={`absolute top-2.5 right-2.5 px-2 py-0.5 rounded-full text-[10.5px] font-bold inline-flex items-center gap-1 ${
                            page.quality.overall === 'poor'
                              ? 'bg-[#3D1212] text-[#FF9090]'
                              : 'bg-[#342705] text-[#FFD600]'
                          }`}
                        >
                          <AlertTriangle className="w-3 h-3" />
                          {page.quality.issues[0]?.label}
                        </span>
                      )}
                    </button>

                    <div className="px-2.5 py-2 border-t border-[#222] flex items-center justify-between gap-1">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => handleMovePage(idx, -1)}
                          aria-label={`Move page ${idx + 1} left`}
                          className="w-7 h-7 rounded-lg bg-[#1A1A1A] text-[#C8C8C8] flex items-center justify-center cursor-pointer disabled:opacity-30"
                        >
                          <ArrowLeft className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === pages.length - 1}
                          onClick={() => handleMovePage(idx, 1)}
                          aria-label={`Move page ${idx + 1} right`}
                          className="w-7 h-7 rounded-lg bg-[#1A1A1A] text-[#C8C8C8] flex items-center justify-center cursor-pointer disabled:opacity-30"
                        >
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRotate(page, 90)}
                          aria-label={`Rotate page ${idx + 1}`}
                          className="w-7 h-7 rounded-lg bg-[#1A1A1A] text-[#C8C8C8] flex items-center justify-center cursor-pointer"
                        >
                          <RotateCw className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleStartRetake(page.id)}
                          className="h-7 px-2 rounded-lg bg-[#1D1805] text-[#FFD600] text-[11px] font-semibold cursor-pointer"
                        >
                          Retake
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeletePage(page.id)}
                          aria-label={`Delete page ${idx + 1}`}
                          className="w-7 h-7 rounded-lg bg-[#201414] text-[#FF8A8A] flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}

                {pages.length < maxPages && (
                  <button
                    type="button"
                    onClick={() => {
                      setRetakeTargetId(null);
                      setStep('capture');
                    }}
                    className="rounded-2xl border-2 border-dashed border-[#303030] hover:border-[#FFD600]/60 bg-[#0D0D0D] min-h-[220px] flex flex-col items-center justify-center gap-2 text-[#A3A3A3] hover:text-[#FFD600] cursor-pointer transition-colors"
                  >
                    <Camera className="w-6 h-6" />
                    <span className="text-[12.5px] font-semibold">Add another page</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Bottom thumbnail strip on edit / preview submit footer */}
      {step === 'edit' && pages.length > 0 && (
        <div className="px-4 py-2.5 bg-[#0C0C0C] border-t border-[#1F1F1F] flex items-center gap-2 overflow-x-auto shrink-0">
          {pages.map((p, idx) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                setActivePageId(p.id);
                setCropEditing(false);
                setDraftQuad(null);
              }}
              className={`relative w-12 h-16 rounded-lg overflow-hidden border-2 shrink-0 cursor-pointer bg-white ${
                activePage?.id === p.id ? 'border-[#FFD600]' : 'border-[#2B2B2B] opacity-75'
              }`}
            >
              <img src={p.enhancedDataUrl} alt={`Page ${idx + 1}`} className="w-full h-full object-cover" />
              <span className="absolute bottom-0.5 right-0.5 px-1 rounded bg-black/80 text-[9px] font-bold text-white">
                {idx + 1}
              </span>
              {p.quality.overall !== 'good' && (
                <span className="absolute top-0.5 left-0.5 w-2.5 h-2.5 rounded-full bg-[#FFD600] border border-black" />
              )}
            </button>
          ))}
        </div>
      )}

      {step === 'preview' && (
        <footer className="px-4 py-3 bg-[#0B0B0B] border-t border-[#1F1F1F] flex items-center justify-between gap-3 flex-wrap shrink-0">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setRetakeTargetId(null);
                setStep('capture');
              }}
              className="min-h-[42px] px-3.5 rounded-xl bg-[#181818] border border-[#2D2D2D] text-[12.5px] font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Camera className="w-4 h-4 text-[#FFD600]" />
              <span>Scan More</span>
            </button>
            <button
              type="button"
              onClick={() => galleryInputRef.current?.click()}
              className="min-h-[42px] px-3.5 rounded-xl bg-[#181818] border border-[#2D2D2D] text-[12.5px] font-semibold text-[#D4D4D4] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ImagePlus className="w-4 h-4 text-[#FFD600]" />
              <span>Import</span>
            </button>
          </div>

          <button
            type="button"
            disabled={exporting || pages.length === 0}
            onClick={() => void handleAttemptSubmit(false)}
            className="min-h-[44px] px-5 rounded-xl bg-[#FFD600] hover:bg-[#ffe033] text-black font-display font-extrabold text-[13.5px] inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
          >
            {exporting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <FileText className="w-4 h-4" />
            )}
            <span>{exporting ? 'Creating PDF…' : submitLabel}</span>
          </button>
        </footer>
      )}

      {/* Pre-submit quality warning confirmation modal */}
      {qualityConfirmOpen && (
        <div
          className="fixed inset-0 z-[80] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          role="alertdialog"
          aria-modal="true"
          aria-label="Scan quality warning"
        >
          <div className="w-full max-w-md rounded-3xl bg-[#121212] border border-[#6E5310] p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#2A1F06] text-[#FFD600] flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="font-display font-bold text-[16px] text-white">
                  Review Quality Warnings First?
                </h3>
                <p className="text-[12.5px] text-[#BEB7A6] leading-relaxed">
                  Some pages may be blurry, shadowy, dark, or cropped. Retaking them helps keep
                  handwriting, equations, and diagrams accurate.
                </p>
              </div>
            </div>

            <ul className="space-y-1.5 max-h-40 overflow-y-auto">
              {flaggedPages.map(({ page, index }) => (
                <li
                  key={page.id}
                  className="rounded-xl bg-[#1A1A1A] border border-[#2C2C2C] px-3 py-2 flex items-center justify-between gap-2 text-[12px]"
                >
                  <span className="text-white font-medium">
                    Page {index + 1}:{' '}
                    <span className="text-[#FFD600]">
                      {page.quality.issues.map((i) => i.label).join(', ')}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setQualityConfirmOpen(false);
                      handleStartRetake(page.id);
                    }}
                    className="text-[#FFD600] font-semibold cursor-pointer shrink-0"
                  >
                    Retake
                  </button>
                </li>
              ))}
            </ul>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setQualityConfirmOpen(false)}
                className="flex-1 min-h-[42px] rounded-xl bg-[#1D1D1D] border border-[#303030] text-[13px] font-semibold text-white cursor-pointer"
              >
                Go Back & Retake
              </button>
              <button
                type="button"
                onClick={() => void handleAttemptSubmit(true)}
                className="flex-1 min-h-[42px] rounded-xl bg-[#FFD600] text-black font-display font-bold text-[13px] cursor-pointer"
              >
                Submit Anyway
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
