import { useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import {
  Camera,
  Download,
  Eye,
  FileText,
  History,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  SMARTMARK_FILE_ACCEPT,
  deleteSmartMarkFile,
  fetchScanOriginals,
  formatSmartMarkFileSize,
  formatSmartMarkPurpose,
  isAllowedSmartMarkFile,
  replaceSmartMarkFile,
  uploadScanOriginals,
  uploadSmartMarkFile,
} from '../../lib/smartmarkApi';
import type {
  SmartMarkFileMeta,
  SmartMarkFilePurpose,
  SmartMarkScanOriginalMeta,
} from '../../lib/smartmarkApi';
import { PathScanModal } from '../scanner/PathScanModal';
import type { PathScanResult } from '../scanner/PathScanModal';
import { useLanguage } from '../../lib/languageContext';

const PURPOSE_AR: Record<SmartMarkFilePurpose, string> = {
  question_paper: 'ورقة الأسئلة',
  mark_scheme: 'نموذج التصحيح',
  supporting_material: 'مواد مساعدة',
  student_submission: 'تسليم طالب',
  attachment: 'مرفق',
};

interface SmartMarkFileManagerProps {
  assignmentId: string;
  files: SmartMarkFileMeta[];
  canManage: boolean;
  allowedPurposes?: SmartMarkFilePurpose[];
  defaultPurpose?: SmartMarkFilePurpose;
  label?: string;
  onChanged: (nextFiles: SmartMarkFileMeta[]) => void;
}

function canInlinePreview(mimeType: string): 'image' | 'pdf' | null {
  if (mimeType === 'image/png' || mimeType === 'image/jpeg') return 'image';
  if (mimeType === 'application/pdf') return 'pdf';
  return null;
}

export function SmartMarkFileManager({
  assignmentId,
  files,
  canManage,
  allowedPurposes = ['attachment'],
  defaultPurpose = 'attachment',
  label,
  onChanged,
}: SmartMarkFileManagerProps) {
  const { language, tx } = useLanguage();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const [replaceTargetId, setReplaceTargetId] = useState<string | null>(null);
  const [purpose, setPurpose] = useState<SmartMarkFilePurpose>(defaultPurpose);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [previewFile, setPreviewFile] = useState<SmartMarkFileMeta | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [originalsModal, setOriginalsModal] = useState<{
    file: SmartMarkFileMeta;
    items: SmartMarkScanOriginalMeta[];
    loading: boolean;
  } | null>(null);

  const purposeLabel = (p: SmartMarkFilePurpose) =>
    language === 'ar' ? (PURPOSE_AR[p] ?? formatSmartMarkPurpose(p)) : formatSmartMarkPurpose(p);

  const resolvedLabel = label ?? tx('Files', 'الملفات');

  const handleSelectFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (selected.length === 0) return;

    setError(null);
    setUploading(true);
    let current = [...files];

    for (const file of selected) {
      const validationErr = isAllowedSmartMarkFile(file);
      if (validationErr) {
        setError(validationErr);
        continue;
      }
      setProgress(5);
      const res = await uploadSmartMarkFile({
        assignmentId,
        file,
        purpose,
        onProgress: setProgress,
      });
      if (!res.ok) {
        setError(res.error);
      } else {
        current = [res.file, ...current];
        onChanged(current);
      }
    }

    setUploading(false);
    setProgress(0);
  };

  const handleReplaceFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const targetId = replaceTargetId;
    setReplaceTargetId(null);
    if (!file || !targetId) return;

    const validationErr = isAllowedSmartMarkFile(file);
    if (validationErr) {
      setError(validationErr);
      return;
    }

    setError(null);
    setUploading(true);
    setProgress(5);
    const res = await replaceSmartMarkFile({
      fileId: targetId,
      file,
      onProgress: setProgress,
    });
    setUploading(false);
    setProgress(0);

    if (!res.ok) {
      setError(res.error);
      return;
    }
    onChanged(files.map((f) => (f.id === targetId ? res.file : f)));
  };

  const handleDelete = async (fileId: string) => {
    setError(null);
    const res = await deleteSmartMarkFile(fileId);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    if (previewFile?.id === fileId) {
      setPreviewFile(null);
    }
    onChanged(files.filter((f) => f.id !== fileId));
  };

  const handleScanComplete = async (result: PathScanResult) => {
    setError(null);
    setUploading(true);
    setProgress(10);
    const upRes = await uploadSmartMarkFile({
      assignmentId,
      file: result.pdfFile,
      purpose,
      onProgress: (pct) => setProgress(Math.min(80, pct)),
    });
    if (!upRes.ok) {
      setUploading(false);
      setProgress(0);
      setError(upRes.error);
      throw new Error(upRes.error);
    }

    let uploadedFile: SmartMarkFileMeta = upRes.file;
    if (result.originals.length > 0) {
      setProgress(88);
      const origRes = await uploadScanOriginals(uploadedFile.id, result.originals);
      if (origRes.ok) {
        uploadedFile = { ...uploadedFile, originalsCount: origRes.originalsCount };
      } else {
        setError(
          tx(
            `Scanned PDF uploaded, but original raw images could not be archived: ${origRes.error}`,
            `تم رفع ملف PDF الممسوح، لكن تعذّر حفظ الصور الأصلية: ${origRes.error}`,
          ),
        );
      }
    }

    setProgress(100);
    onChanged([uploadedFile, ...files]);
    setUploading(false);
    setProgress(0);
  };

  const handleOpenOriginals = async (file: SmartMarkFileMeta) => {
    setOriginalsModal({ file, items: [], loading: true });
    const res = await fetchScanOriginals(file.id);
    if (!res.ok) {
      setOriginalsModal(null);
      setError(res.error);
      return;
    }
    setOriginalsModal({ file, items: res.data.originals, loading: false });
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-[12px] font-semibold uppercase tracking-[0.06em] rtl:tracking-normal text-[#9A9A9A]">
          {resolvedLabel}
        </p>

        {canManage && (
          <div className="flex items-center gap-2 flex-wrap">
            {allowedPurposes.length > 1 && (
              <select
                value={purpose}
                onChange={(e) => setPurpose(e.target.value as SmartMarkFilePurpose)}
                aria-label={tx('File category', 'فئة الملف')}
                className="min-h-[34px] px-2.5 rounded-lg bg-[#181818] border border-[#2C2C2C] text-[12px] text-white focus:border-[#FFD600] focus:outline-none"
              >
                {allowedPurposes.map((p) => (
                  <option key={p} value={p}>
                    {purposeLabel(p)}
                  </option>
                ))}
              </select>
            )}
            <input
              ref={inputRef}
              type="file"
              accept={SMARTMARK_FILE_ACCEPT}
              multiple
              className="hidden"
              onChange={(e) => void handleSelectFiles(e)}
            />
            <input
              ref={replaceInputRef}
              type="file"
              accept={SMARTMARK_FILE_ACCEPT}
              className="hidden"
              onChange={(e) => void handleReplaceFile(e)}
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => setScannerOpen(true)}
              className="min-h-[34px] px-3 rounded-lg bg-[#FFD600] text-black text-[12px] font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Camera className="w-3.5 h-3.5" />
              <span>{tx('Scan with Camera', 'مسح بالكاميرا')}</span>
            </button>
            <button
              type="button"
              disabled={uploading}
              onClick={() => inputRef.current?.click()}
              className="min-h-[34px] px-3 rounded-lg bg-[#1D1805] border border-[#FFD600]/40 text-[#FFD600] text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>
                {uploading
                  ? tx(`Uploading ${progress}%…`, `جارٍ الرفع ${progress}%…`)
                  : tx('Upload File', 'رفع ملف')}
              </span>
            </button>
          </div>
        )}
      </div>

      {uploading && (
        <div className="h-1.5 w-full rounded-full bg-[#242424] overflow-hidden">
          <div
            className="h-full bg-[#FFD600] transition-[width] duration-150"
            style={{ width: `${progress}%` }}
          />
        </div>
      )}

      {canManage && (
        <p className="text-[11px] text-[#7A7A7A]">
          {tx(
            'Accepted: PDF, DOC, DOCX, JPG, PNG · Max 10 MB per file.',
            'الأنواع المقبولة: PDF, DOC, DOCX, JPG, PNG · بحد أقصى 10 MB لكل ملف.',
          )}
        </p>
      )}

      {error && (
        <p role="alert" className="text-[12.5px] text-[#FF7A7A]">
          {error}
        </p>
      )}

      {files.length === 0 ? (
        <p className="text-[12.5px] text-[#7A7A7A]">
          {tx('No files attached yet.', 'لا توجد ملفات مرفقة بعد.')}
        </p>
      ) : (
        <ul className="space-y-2">
          {files.map((file) => {
            const previewMode = canInlinePreview(file.mimeType);
            return (
              <li
                key={file.id}
                className="rounded-xl bg-[#161616] border border-[#262626] px-3 py-2.5 flex items-center justify-between gap-3 flex-wrap"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-[#202020] flex items-center justify-center text-[#FFD600] shrink-0">
                    <FileText className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-white truncate path-ltr">
                      {file.originalName}
                    </p>
                    <p className="text-[11px] text-[#8C8C8C]">
                      {purposeLabel(file.purpose)} ·{' '}
                      <span className="path-ltr">{formatSmartMarkFileSize(file.sizeBytes)}</span>
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                  {(file.originalsCount ?? 0) > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleOpenOriginals(file)}
                      aria-label={tx(
                        `View original scans for ${file.originalName}`,
                        `عرض النسخ الأصلية للملف ${file.originalName}`,
                      )}
                      title={tx(
                        'Compare / recover original captures',
                        'مقارنة / استعادة اللقطات الأصلية',
                      )}
                      className="min-h-[32px] px-2.5 rounded-lg bg-[#1D1805] border border-[#FFD600]/35 hover:border-[#FFD600]/70 text-[12px] text-[#FFD600] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <History className="w-3.5 h-3.5" />
                      <span>{tx(`Originals (${file.originalsCount})`, `الأصول (${file.originalsCount})`)}</span>
                    </button>
                  )}
                  {previewMode && (
                    <button
                      type="button"
                      onClick={() => setPreviewFile(file)}
                      aria-label={tx(`Preview ${file.originalName}`, `معاينة ${file.originalName}`)}
                      className="min-h-[32px] px-2.5 rounded-lg bg-[#202020] hover:bg-[#2B2B2B] text-[12px] text-white inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>{tx('Preview', 'معاينة')}</span>
                    </button>
                  )}
                  <a
                    href={file.downloadUrl}
                    download={file.originalName}
                    className="min-h-[32px] px-2.5 rounded-lg bg-[#242424] hover:bg-[#2F2F2F] text-[12px] text-[#FFD600] inline-flex items-center gap-1"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{tx('Open', 'فتح')}</span>
                  </a>
                  {canManage && (
                    <>
                      <button
                        type="button"
                        disabled={uploading}
                        onClick={() => {
                          setReplaceTargetId(file.id);
                          replaceInputRef.current?.click();
                        }}
                        aria-label={tx(`Replace ${file.originalName}`, `استبدال ${file.originalName}`)}
                        title={tx('Replace file', 'استبدال الملف')}
                        className="w-8 h-8 rounded-lg bg-[#1F1F1F] hover:bg-[#2B2B2B] text-[#D4D4D4] flex items-center justify-center cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(file.id)}
                        aria-label={tx(`Delete ${file.originalName}`, `حذف ${file.originalName}`)}
                        className="w-8 h-8 rounded-lg bg-[#201414] hover:bg-[#2E1A1A] text-[#FF8A8A] flex items-center justify-center cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {previewFile && (
        <div
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={tx(`Preview ${previewFile.originalName}`, `معاينة ${previewFile.originalName}`)}
        >
          <div className="w-full max-w-[900px] max-h-[90vh] rounded-3xl bg-[#111111] border border-[#2A2A2A] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#242424] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="font-display font-bold text-[15px] text-white truncate path-ltr">
                  {previewFile.originalName}
                </p>
                <p className="text-[11.5px] text-[#8C8C8C]">
                  {purposeLabel(previewFile.purpose)} ·{' '}
                  <span className="path-ltr">{formatSmartMarkFileSize(previewFile.sizeBytes)}</span>
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={previewFile.downloadUrl}
                  download={previewFile.originalName}
                  className="min-h-[34px] px-3 rounded-xl bg-[#242424] text-[12px] text-[#FFD600] inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{tx('Download', 'تنزيل')}</span>
                </a>
                <button
                  type="button"
                  onClick={() => setPreviewFile(null)}
                  aria-label={tx('Close preview', 'إغلاق المعاينة')}
                  className="w-9 h-9 rounded-xl bg-[#1A1A1A] text-[#A3A3A3] hover:text-white flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto bg-[#0B0B0B] flex items-center justify-center p-4">
              {canInlinePreview(previewFile.mimeType) === 'image' ? (
                <img
                  src={previewFile.downloadUrl}
                  alt={previewFile.originalName}
                  className="max-w-full max-h-[75vh] object-contain rounded-xl"
                />
              ) : (
                <iframe
                  title={previewFile.originalName}
                  src={previewFile.downloadUrl}
                  className="w-full h-[75vh] rounded-xl bg-white"
                />
              )}
            </div>
          </div>
        </div>
      )}
      {scannerOpen && (
        <PathScanModal
          title={tx('Scan with Camera', 'مسح بالكاميرا')}
          subtitle={tx(
            `Category: ${purposeLabel(purpose)} · Originals preserved for comparison`,
            `الفئة: ${purposeLabel(purpose)} · يتم حفظ الأصول للمقارنة`,
          )}
          submitLabel={tx(`Save as ${purposeLabel(purpose)} PDF`, `حفظ كـ ${purposeLabel(purpose)} PDF`)}
          onClose={() => setScannerOpen(false)}
          onComplete={handleScanComplete}
        />
      )}

      {originalsModal && (
        <div
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label={tx(
            `Original scans for ${originalsModal.file.originalName}`,
            `النسخ الأصلية للملف ${originalsModal.file.originalName}`,
          )}
        >
          <div className="w-full max-w-[900px] max-h-[90vh] rounded-3xl bg-[#111111] border border-[#2A2A2A] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#242424] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="font-display font-bold text-[15px] text-white truncate">
                  {tx('Original Captures', 'اللقطات الأصلية')} ·{' '}
                  <span className="path-ltr">{originalsModal.file.originalName}</span>
                </p>
                <p className="text-[11.5px] text-[#8C8C8C]">
                  {tx(
                    'Unenhanced original pages preserved alongside the enhanced PDF.',
                    'صفحات أصلية غير معدّلة محفوظة بجانب ملف PDF المحسّن.',
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOriginalsModal(null)}
                aria-label={tx('Close originals viewer', 'إغلاق عارض الأصول')}
                className="w-9 h-9 rounded-xl bg-[#1A1A1A] text-[#A3A3A3] hover:text-white flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-auto bg-[#0B0B0B] p-4">
              {originalsModal.loading ? (
                <p className="text-[13px] text-[#A3A3A3] text-center py-8">
                  {tx('Loading original pages…', 'جارٍ تحميل الصفحات الأصلية…')}
                </p>
              ) : originalsModal.items.length === 0 ? (
                <p className="text-[13px] text-[#8C8C8C] text-center py-8">
                  {tx('No original images found.', 'لم يتم العثور على صور أصلية.')}
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {originalsModal.items.map((orig, idx) => (
                    <div
                      key={orig.id}
                      className="rounded-2xl bg-[#141414] border border-[#262626] overflow-hidden"
                    >
                      <div className="px-3 py-2 border-b border-[#222] flex items-center justify-between gap-2 text-[12px]">
                        <span className="text-white font-semibold">
                          {tx(`Page ${idx + 1}`, `صفحة ${idx + 1}`)} ·{' '}
                          <span className="path-ltr">{formatSmartMarkFileSize(orig.sizeBytes)}</span>
                        </span>
                        <a
                          href={orig.downloadUrl}
                          download={orig.originalName}
                          className="text-[#FFD600] font-semibold inline-flex items-center gap-1"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>{tx('Save', 'حفظ')}</span>
                        </a>
                      </div>
                      <div className="p-2 bg-black flex items-center justify-center">
                        <img
                          src={orig.downloadUrl}
                          alt={tx(`Original scan page ${idx + 1}`, `الصورة الأصلية للصفحة ${idx + 1}`)}
                          className="max-w-full max-h-[55vh] object-contain rounded-lg"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
