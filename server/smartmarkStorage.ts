import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const SMARTMARK_MAX_FILE_BYTES = 10 * 1024 * 1024;

export const ALLOWED_SMARTMARK_MIMES = new Set<string>([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

const EXT_TO_MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

const UPLOAD_DIR = path.resolve(process.cwd(), '.data', 'smartmark_uploads');

function ensureUploadDir(): void {
  if (!fs.existsSync(UPLOAD_DIR)) {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  }
}

export function sanitizeFilename(raw: string): string {
  const base = path.basename(raw || 'file').replace(/[^a-zA-Z0-9._ -]/g, '_').trim();
  return (base || 'file').slice(0, 140);
}

export function resolveSmartMarkMimeType(rawMime: string, filename: string): string | null {
  const normalized = (rawMime || '').trim().toLowerCase();
  if (normalized === 'image/jpg') {
    return 'image/jpeg';
  }
  if (ALLOWED_SMARTMARK_MIMES.has(normalized)) {
    return normalized;
  }
  const ext = path.extname(filename || '').toLowerCase();
  const byExt = EXT_TO_MIME[ext];
  if (byExt && ALLOWED_SMARTMARK_MIMES.has(byExt)) {
    return byExt;
  }
  return null;
}

export function validateSmartMarkFileMagic(buffer: Buffer, mimeType: string): boolean {
  if (buffer.length < 4) return false;
  if (mimeType === 'application/pdf') {
    return buffer.subarray(0, 4).toString('ascii') === '%PDF';
  }
  if (mimeType === 'image/png') {
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    );
  }
  if (mimeType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return buffer[0] === 0x50 && buffer[1] === 0x4b; // ZIP container
  }
  if (mimeType === 'application/msword') {
    return (
      buffer[0] === 0xd0 &&
      buffer[1] === 0xcf &&
      buffer[2] === 0x11 &&
      buffer[3] === 0xe0
    );
  }
  return true;
}

function resolveConfinedUploadPath(storageKey: string): string | null {
  const safeKey = path.basename(storageKey || '');
  if (!safeKey || safeKey === '.' || safeKey === '..') return null;
  const resolved = path.resolve(UPLOAD_DIR, safeKey);
  if (!resolved.startsWith(UPLOAD_DIR + path.sep)) return null;
  return resolved;
}

export function saveSmartMarkBuffer(buffer: Buffer, originalName: string): string {
  ensureUploadDir();
  const ext = path.extname(sanitizeFilename(originalName)).toLowerCase().slice(0, 12);
  const storageKey = `${crypto.randomUUID()}${ext}`;
  const fullPath = resolveConfinedUploadPath(storageKey);
  if (!fullPath) {
    throw new Error('Invalid storage path.');
  }
  fs.writeFileSync(fullPath, buffer);
  return storageKey;
}

export function readSmartMarkBuffer(storageKey: string): Buffer | null {
  const fullPath = resolveConfinedUploadPath(storageKey);
  if (!fullPath || !fs.existsSync(fullPath)) return null;
  return fs.readFileSync(fullPath);
}

export function deleteSmartMarkFile(storageKey: string): void {
  const fullPath = resolveConfinedUploadPath(storageKey);
  if (!fullPath) return;
  try {
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  } catch {
    // Ignore cleanup errors on ephemeral disk
  }
}
