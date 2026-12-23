import crypto from 'node:crypto';
import { db } from './db.ts';

export const MAX_CLASSROOM_MEMBERS = 100;
export const MIN_CHALLENGE_PARTICIPANTS = 2;
export const MAX_CHALLENGE_PARTICIPANTS = 4;

// Unambiguous uppercase characters for classroom invite codes
const CLASS_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const ALLOWED_ATTACHMENT_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
  'text/plain',
]);

export interface AttachmentInput {
  filename: string;
  mimeType: string;
  dataUrl: string;
}

export function generateClassroomCode(): string {
  const bytes = crypto.randomBytes(6);
  let code = '';
  for (let i = 0; i < 6; i += 1) {
    code += CLASS_CODE_ALPHABET[bytes[i] % CLASS_CODE_ALPHABET.length];
  }
  return `CLS-${code}`;
}

export function generateClassroomToken(): string {
  return crypto.randomBytes(18).toString('base64url');
}

export function normalizeClassCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, '');
}

export function extractClassInvite(raw: string): {
  code: string | null;
  token: string | null;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { code: null, token: null };

  try {
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      const parsed = new URL(trimmed);
      const tokenParam = parsed.searchParams.get('classInvite');
      if (tokenParam && tokenParam.trim().length >= 16) {
        return { code: null, token: tokenParam.trim() };
      }
    }
  } catch {
    // Fall through
  }

  if (trimmed.includes('classInvite=')) {
    const match = /[?&]classInvite=([A-Za-z0-9_-]{16,64})/.exec(trimmed);
    if (match?.[1]) {
      return { code: null, token: match[1] };
    }
  }

  if (/^[A-Za-z0-9_-]{20,64}$/.test(trimmed)) {
    return { code: null, token: trimmed };
  }

  return { code: normalizeClassCode(trimmed), token: null };
}

export function validateShortText(
  raw: unknown,
  label: string,
  minLen: number,
  maxLen: number,
  required: boolean,
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    if (required) return { ok: false, error: `${label} is required.` };
    return { ok: true, value: null };
  }
  if (typeof raw !== 'string') {
    return { ok: false, error: `${label} must be text.` };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    if (required) return { ok: false, error: `${label} is required.` };
    return { ok: true, value: null };
  }
  if (trimmed.length < minLen) {
    return { ok: false, error: `${label} must be at least ${minLen} characters.` };
  }
  if (trimmed.length > maxLen) {
    return { ok: false, error: `${label} must be ${maxLen} characters or fewer.` };
  }
  return { ok: true, value: trimmed };
}

export function validateAttachments(
  raw: unknown,
): { ok: true; value: Array<AttachmentInput & { sizeBytes: number }> } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: [] };
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'Attachments must be a list.' };
  }
  if (raw.length > 3) {
    return { ok: false, error: 'You can attach up to 3 files at a time.' };
  }

  const parsed: Array<AttachmentInput & { sizeBytes: number }> = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      return { ok: false, error: 'Invalid attachment entry.' };
    }
    const obj = item as Record<string, unknown>;
    const rawName = typeof obj.filename === 'string' ? obj.filename.trim() : 'attachment';
    const filename = rawName.replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 80) || 'attachment';
    const mimeType = typeof obj.mimeType === 'string' ? obj.mimeType.trim().toLowerCase() : '';
    const dataUrl = typeof obj.dataUrl === 'string' ? obj.dataUrl.trim() : '';

    if (!ALLOWED_ATTACHMENT_MIMES.has(mimeType)) {
      return {
        ok: false,
        error: 'Only PNG, JPEG, WebP images, PDF, and plain text files are supported.',
      };
    }

    const expectedPrefix = `data:${mimeType};base64,`;
    if (!dataUrl.startsWith(expectedPrefix)) {
      return { ok: false, error: 'Attachment data format is invalid.' };
    }

    const base64Body = dataUrl.slice(expectedPrefix.length);
    if (!/^[A-Za-z0-9+/=]+$/.test(base64Body)) {
      return { ok: false, error: 'Attachment encoding is invalid.' };
    }

    const sizeBytes = Math.floor((base64Body.length * 3) / 4);
    if (sizeBytes > 600_000) {
      return {
        ok: false,
        error: 'Each attachment must be under 600 KB in this version.',
      };
    }

    parsed.push({ filename, mimeType, dataUrl, sizeBytes });
  }

  return { ok: true, value: parsed };
}

export function saveAttachments(
  ownerId: string,
  scopeType: 'classroom_message' | 'homework_assignment' | 'homework_submission',
  scopeId: string,
  attachments: Array<AttachmentInput & { sizeBytes: number }>,
): void {
  if (attachments.length === 0) return;
  const nowIso = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT INTO storage_attachments (id, owner_id, scope_type, scope_id, filename, mime_type, size_bytes, data_url, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const att of attachments) {
    stmt.run(
      crypto.randomUUID(),
      ownerId,
      scopeType,
      scopeId,
      att.filename,
      att.mimeType,
      att.sizeBytes,
      att.dataUrl,
      nowIso,
    );
  }
}

export function getAttachmentsForScope(
  scopeType: 'classroom_message' | 'homework_assignment' | 'homework_submission',
  scopeIds: string[],
): Map<
  string,
  Array<{
    id: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    dataUrl: string;
    createdAt: string;
  }>
> {
  const map = new Map<
    string,
    Array<{
      id: string;
      filename: string;
      mimeType: string;
      sizeBytes: number;
      dataUrl: string;
      createdAt: string;
    }>
  >();
  if (scopeIds.length === 0) return map;

  const placeholders = scopeIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT id, scope_id, filename, mime_type, size_bytes, data_url, created_at
       FROM storage_attachments
       WHERE scope_type = ? AND scope_id IN (${placeholders})
       ORDER BY created_at ASC`,
    )
    .all(scopeType, ...scopeIds) as Array<{
    id: string;
    scope_id: string;
    filename: string;
    mime_type: string;
    size_bytes: number;
    data_url: string;
    created_at: string;
  }>;

  for (const row of rows) {
    const list = map.get(row.scope_id) ?? [];
    list.push({
      id: row.id,
      filename: row.filename,
      mimeType: row.mime_type,
      sizeBytes: row.size_bytes,
      dataUrl: row.data_url,
      createdAt: row.created_at,
    });
    map.set(row.scope_id, list);
  }
  return map;
}
