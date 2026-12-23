const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_RAW_FILE_BYTES = 10 * 1024 * 1024; // 10 MB raw limit before client resize
const MAX_DATA_URL_LENGTH = 210_000; // comfortably below server's 220,000 char cap
const TARGET_SIZE_PX = 256;

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode that image.'));
    img.src = src;
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Could not read the selected file.'));
    };
    reader.onerror = () => reject(new Error('Could not read the selected file.'));
    reader.readAsDataURL(file);
  });
}

/**
 * Validates, center-crops to a square, resizes, and compresses a user-selected image
 * into a safe PNG/JPEG/WebP base64 data URL ready for PATCH /api/settings/profile.
 * Explicitly rejects SVG files and unsafe formats.
 */
export async function processAvatarFile(
  file: File,
): Promise<{ ok: true; dataUrl: string } | { ok: false; error: string }> {
  if (!ALLOWED_MIME_TYPES.has(file.type)) {
    return {
      ok: false,
      error: 'Please choose a PNG, JPEG, or WebP image.',
    };
  }

  if (file.size > MAX_RAW_FILE_BYTES) {
    return {
      ok: false,
      error: 'That file is too large. Please pick an image under 10 MB.',
    };
  }

  let rawDataUrl: string;
  try {
    rawDataUrl = await readFileAsDataUrl(file);
  } catch {
    return { ok: false, error: 'Could not read that image file.' };
  }

  let img: HTMLImageElement;
  try {
    img = await loadImageElement(rawDataUrl);
  } catch {
    return { ok: false, error: 'That file does not appear to be a valid image.' };
  }

  const naturalW = img.naturalWidth || img.width;
  const naturalH = img.naturalHeight || img.height;
  if (naturalW <= 0 || naturalH <= 0) {
    return { ok: false, error: 'Invalid image dimensions.' };
  }

  // Center-crop square region
  const cropSide = Math.min(naturalW, naturalH);
  const sx = Math.floor((naturalW - cropSide) / 2);
  const sy = Math.floor((naturalH - cropSide) / 2);

  const canvas = document.createElement('canvas');
  canvas.width = TARGET_SIZE_PX;
  canvas.height = TARGET_SIZE_PX;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { ok: false, error: 'Image processing is unavailable in this browser.' };
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, cropSide, cropSide, 0, 0, TARGET_SIZE_PX, TARGET_SIZE_PX);

  // Try WebP first (small & crisp), fall back to JPEG if browser encodes PNG/oversized
  const attempts: Array<{ mime: 'image/webp' | 'image/jpeg'; quality: number }> = [
    { mime: 'image/webp', quality: 0.86 },
    { mime: 'image/webp', quality: 0.72 },
    { mime: 'image/jpeg', quality: 0.84 },
    { mime: 'image/jpeg', quality: 0.68 },
    { mime: 'image/jpeg', quality: 0.5 },
  ];

  for (const { mime, quality } of attempts) {
    const candidate = canvas.toDataURL(mime, quality);
    if (
      /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(candidate) &&
      candidate.length <= MAX_DATA_URL_LENGTH
    ) {
      return { ok: true, dataUrl: candidate };
    }
  }

  return {
    ok: false,
    error: 'Could not compress that image small enough. Please try another photo.',
  };
}

export function getInitials(name: string): string {
  const cleaned = name.trim().replace(/^@/, '');
  if (!cleaned) return 'P';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}
