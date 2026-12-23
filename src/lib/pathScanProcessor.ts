export interface ScanPoint {
  x: number; // normalized 0..1 relative to original image dimensions
  y: number;
}

export type ScanQuad = [ScanPoint, ScanPoint, ScanPoint, ScanPoint]; // TL, TR, BR, BL

export type ScanEnhancementMode = 'document' | 'grayscale' | 'colour';

export type ScanQualityCode =
  | 'blurry'
  | 'too_dark'
  | 'overexposed'
  | 'excessive_shadows'
  | 'missing_edges'
  | 'cropped_edges'
  | 'low_contrast'
  | 'enhancement_failed';

export interface ScanQualityIssue {
  code: ScanQualityCode;
  severity: 'warning' | 'critical';
  label: string;
  advice: string;
}

export interface ScanQualityReport {
  overall: 'good' | 'warning' | 'poor';
  sharpnessScore: number; // 0..100
  brightnessScore: number; // 0..100
  contrastScore: number; // 0..100
  edgesDetected: boolean;
  touchesBorder: boolean;
  issues: ScanQualityIssue[];
}

export interface ScanPage {
  id: string;
  createdAt: number;
  originalDataUrl: string;
  originalBlob: Blob;
  originalWidth: number;
  originalHeight: number;
  originalFilename: string;
  quad: ScanQuad;
  edgesDetected: boolean;
  rotation: 0 | 90 | 180 | 270;
  mode: ScanEnhancementMode;
  useOriginal: boolean;
  enhancedDataUrl: string;
  enhancedFailed: boolean;
  quality: ScanQualityReport;
  pageLabel: string;
}

export const DEFAULT_INSET_QUAD: ScanQuad = [
  { x: 0.04, y: 0.04 },
  { x: 0.96, y: 0.04 },
  { x: 0.96, y: 0.96 },
  { x: 0.04, y: 0.96 },
];

export const FULL_FRAME_QUAD: ScanQuad = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function makeId(): string {
  return `pg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode captured image.'));
    img.src = src;
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Could not read image data.'));
    };
    reader.onerror = () => reject(new Error('Could not read image data.'));
    reader.readAsDataURL(blob);
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to encode canvas image.'));
      },
      mime,
      quality,
    );
  });
}

function distance(a: ScanPoint, b: ScanPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function orderQuadPoints(pts: ScanPoint[]): ScanQuad {
  const sumSorted = [...pts].sort((a, b) => a.x + a.y - (b.x + b.y));
  const diffSorted = [...pts].sort((a, b) => a.y - a.x - (b.y - b.x));
  const tl = sumSorted[0];
  const br = sumSorted[sumSorted.length - 1];
  const tr = diffSorted[0];
  const bl = diffSorted[diffSorted.length - 1];
  return [tl, tr, br, bl];
}

function polygonArea(q: ScanQuad): number {
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    area += q[i].x * q[j].y - q[j].x * q[i].y;
  }
  return Math.abs(area) * 0.5;
}

function isConvexQuad(q: ScanQuad): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    const c = q[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-6) return false;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }
  return true;
}

/**
 * Lightweight, mobile-friendly document edge detector.
 * Samples a downscaled canvas (<= 240px wide) combining brightness contrast
 * against border background and Sobel edge energy to find a likely bright paper quad.
 */
export function detectDocumentQuad(source: HTMLCanvasElement | HTMLImageElement): {
  quad: ScanQuad;
  edgesDetected: boolean;
  touchesBorder: boolean;
} {
  const srcW = source instanceof HTMLCanvasElement ? source.width : source.naturalWidth || source.width;
  const srcH = source instanceof HTMLCanvasElement ? source.height : source.naturalHeight || source.height;
  if (!srcW || !srcH) {
    return { quad: DEFAULT_INSET_QUAD, edgesDetected: false, touchesBorder: false };
  }

  const maxDim = 220;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const w = Math.max(24, Math.round(srcW * scale));
  const h = Math.max(24, Math.round(srcH * scale));

  const work = document.createElement('canvas');
  work.width = w;
  work.height = h;
  const ctx = work.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { quad: DEFAULT_INSET_QUAD, edgesDetected: false, touchesBorder: false };
  }
  ctx.drawImage(source, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);

  // Convert to grayscale
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    gray[i] = Math.round(data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114);
  }

  // Estimate border background luminance (median of outer 3px ring)
  const borderSamples: number[] = [];
  for (let x = 0; x < w; x += 2) {
    borderSamples.push(gray[x], gray[(h - 1) * w + x]);
  }
  for (let y = 0; y < h; y += 2) {
    borderSamples.push(gray[y * w], gray[y * w + (w - 1)]);
  }
  borderSamples.sort((a, b) => a - b);
  const borderMedian = borderSamples[Math.floor(borderSamples.length * 0.5)] ?? 100;

  // Estimate overall bright paper threshold via Otsu-inspired quantile
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const total = gray.length;
  let acc = 0;
  let p70 = 150;
  let p30 = 80;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= total * 0.3 && p30 === 80) p30 = v;
    if (acc >= total * 0.7) {
      p70 = v;
      break;
    }
  }

  const hasClearPaperContrast = p70 - Math.min(borderMedian, p30) >= 24;

  // Build binary mask of likely paper pixels (bright relative to border/dark scene)
  const threshold = clamp(Math.round((Math.min(borderMedian, p30) + p70) * 0.52), 75, 215);
  const mask = new Uint8Array(w * h);
  if (hasClearPaperContrast) {
    for (let i = 0; i < gray.length; i++) {
      mask[i] = gray[i] >= threshold ? 1 : 0;
    }
  }

  // Collect boundary candidate points via brightness mask or strong Sobel edges
  const candidates: ScanPoint[] = [];

  if (hasClearPaperContrast) {
    // 3x3 erosion-free neighbor test: pixel is in mask and touches non-mask
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = y * w + x;
        if (!mask[idx]) continue;
        if (
          !mask[idx - 1] ||
          !mask[idx + 1] ||
          !mask[idx - w] ||
          !mask[idx + w]
        ) {
          candidates.push({ x: x / w, y: y / h });
        }
      }
    }
  }

  // If brightness mask wasn't distinctive enough, check strong Sobel edges
  if (candidates.length < 40) {
    candidates.length = 0;
    for (let y = 2; y < h - 2; y++) {
      for (let x = 2; x < w - 2; x++) {
        const i = y * w + x;
        const gx =
          -gray[i - w - 1] +
          gray[i - w + 1] -
          2 * gray[i - 1] +
          2 * gray[i + 1] -
          gray[i + w - 1] +
          gray[i + w + 1];
        const gy =
          -gray[i - w - 1] -
          2 * gray[i - w] -
          gray[i - w + 1] +
          gray[i + w - 1] +
          2 * gray[i + w] +
          gray[i + w + 1];
        const mag = Math.abs(gx) + Math.abs(gy);
        if (mag > 140) {
          candidates.push({ x: x / w, y: y / h });
        }
      }
    }
  }

  if (candidates.length < 30) {
    return { quad: DEFAULT_INSET_QUAD, edgesDetected: false, touchesBorder: false };
  }

  // Robust extreme corner extraction using 2nd/98th percentile scores to avoid single-pixel outliers
  const bySum = [...candidates].sort((a, b) => a.x + a.y - (b.x + b.y));
  const byDiff = [...candidates].sort((a, b) => a.y - a.x - (b.y - b.x));
  const pickIdx = Math.min(Math.floor(candidates.length * 0.015), 12);

  const rawQuad = orderQuadPoints([
    bySum[pickIdx],
    byDiff[pickIdx],
    bySum[bySum.length - 1 - pickIdx],
    byDiff[byDiff.length - 1 - pickIdx],
  ]);

  const clampedQuad: ScanQuad = [
    { x: clamp(rawQuad[0].x, 0.005, 0.995), y: clamp(rawQuad[0].y, 0.005, 0.995) },
    { x: clamp(rawQuad[1].x, 0.005, 0.995), y: clamp(rawQuad[1].y, 0.005, 0.995) },
    { x: clamp(rawQuad[2].x, 0.005, 0.995), y: clamp(rawQuad[2].y, 0.005, 0.995) },
    { x: clamp(rawQuad[3].x, 0.005, 0.995), y: clamp(rawQuad[3].y, 0.005, 0.995) },
  ];

  const area = polygonArea(clampedQuad);
  const validShape = isConvexQuad(clampedQuad) && area >= 0.18 && area <= 0.98;

  if (!validShape) {
    return {
      quad: DEFAULT_INSET_QUAD,
      edgesDetected: false,
      touchesBorder: area > 0.95,
    };
  }

  const borderEps = 0.018;
  const touchesBorder = clampedQuad.some(
    (p) => p.x <= borderEps || p.x >= 1 - borderEps || p.y <= borderEps || p.y >= 1 - borderEps,
  );

  // Also ensure the paper quad wasn't just the whole frame uniformly bright
  const mostlyFullFrame = area > 0.92 && !hasClearPaperContrast;

  return {
    quad: mostlyFullFrame ? DEFAULT_INSET_QUAD : clampedQuad,
    edgesDetected: !mostlyFullFrame,
    touchesBorder: touchesBorder && hasClearPaperContrast,
  };
}

/**
 * Solves an 8x8 linear system (Gaussian elimination with partial pivoting)
 * to compute a projective homography mapping dst rect -> src quad.
 */
function solveHomography(src: ScanPoint[], dst: ScanPoint[]): number[] | null {
  const a: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const sx = src[i].x;
    const sy = src[i].y;
    const dx = dst[i].x;
    const dy = dst[i].y;
    a.push([dx, dy, 1, 0, 0, 0, -dx * sx, -dy * sx]);
    b.push(sx);
    a.push([0, 0, 0, dx, dy, 1, -dx * sy, -dy * sy]);
    b.push(sy);
  }

  const n = 8;
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivotRow][col])) {
        pivotRow = row;
      }
    }
    if (Math.abs(a[pivotRow][col]) < 1e-10) return null;
    if (pivotRow !== col) {
      [a[col], a[pivotRow]] = [a[pivotRow], a[col]];
      [b[col], b[pivotRow]] = [b[pivotRow], b[col]];
    }

    const piv = a[col][col];
    for (let j = col; j < n; j++) a[col][j] /= piv;
    b[col] /= piv;

    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = a[row][col];
      for (let j = col; j < n; j++) a[row][j] -= factor * a[col][j];
      b[row] -= factor * b[col];
    }
  }

  return [...b, 1];
}

function rotateCanvas(src: HTMLCanvasElement, rotation: 0 | 90 | 180 | 270): HTMLCanvasElement {
  if (rotation === 0) return src;
  const swap = rotation === 90 || rotation === 270;
  const out = document.createElement('canvas');
  out.width = swap ? src.height : src.width;
  out.height = swap ? src.width : src.height;
  const ctx = out.getContext('2d');
  if (!ctx) return src;
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return out;
}

/**
 * Computes a fast integral-image local mean background estimate
 * to gently remove uneven lamp shadows and glare without eroding handwriting strokes.
 */
function buildBoxBlurGrid(gray: Uint8Array, w: number, h: number, radius: number): Float32Array {
  const stride = w + 1;
  const integral = new Float64Array((w + 1) * (h + 1));

  for (let y = 1; y <= h; y++) {
    let rowSum = 0;
    const rowOff = (y - 1) * w;
    const intRow = y * stride;
    const prevIntRow = (y - 1) * stride;
    for (let x = 1; x <= w; x++) {
      rowSum += gray[rowOff + x - 1];
      integral[intRow + x] = integral[prevIntRow + x] + rowSum;
    }
  }

  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum =
        integral[(y1 + 1) * stride + (x1 + 1)] -
        integral[y0 * stride + (x1 + 1)] -
        integral[(y1 + 1) * stride + x0] +
        integral[y0 * stride + x0];
      out[y * w + x] = sum / area;
    }
  }
  return out;
}

/**
 * Safe, detail-preserving enhancement modes:
 * - 'colour': light white-balance & glare/shadow reduction keeping natural colours and diagrams.
 * - 'grayscale': clean shadow-reduced monochrome ideal for pencil/ink handwriting.
 * - 'document': CamScanner-style illumination normalization + gentle contrast & mild clarity boost
 *   tuned so thin strokes, fractions, chemical equations, and diagrams stay faithful.
 */
function applyEnhancementInPlace(
  imageData: ImageData,
  mode: ScanEnhancementMode,
): void {
  const { data, width: w, height: h } = imageData;
  const n = w * h;
  if (n === 0) return;

  const gray = new Uint8Array(n);
  let meanL = 0;
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const lum = data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114;
    gray[i] = Math.round(lum);
    meanL += lum;
  }
  meanL /= n;

  // Estimate bright paper baseline (90th percentile of luminance)
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) hist[gray[i]]++;
  let acc = 0;
  let paperWhite = 220;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= n * 0.9) {
      paperWhite = Math.max(120, v);
      break;
    }
  }

  if (mode === 'colour') {
    // Gentle white-point lift & subtle contrast while keeping full RGB fidelity
    const lift = clamp(248 / paperWhite, 1.0, 1.65);
    const gamma = meanL < 110 ? 0.88 : 0.96;
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      for (let c = 0; c < 3; c++) {
        const normalized = clamp((data[p + c] * lift) / 255, 0, 1);
        const curved = Math.pow(normalized, gamma);
        data[p + c] = Math.round(clamp(curved * 255, 0, 255));
      }
    }
    return;
  }

  // Illumination normalization grid (large radius so strokes never halo or vanish!)
  const radius = Math.max(18, Math.round(Math.min(w, h) * 0.055));
  const bg = buildBoxBlurGrid(gray, w, h, radius);

  if (mode === 'grayscale') {
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      const localBg = Math.max(45, bg[i]);
      // Softly divide out shadows (70% strength keeps pencil shading legible)
      const normalized = (gray[i] / localBg) * 238;
      const blended = normalized * 0.72 + (gray[i] * (244 / paperWhite)) * 0.28;
      // Gentle S-contrast preserving mid-grey pencil strokes
      const x = clamp(blended / 255, 0, 1);
      const out = clamp((x - 0.5) * 1.18 + 0.54, 0, 1) * 255;
      const v = Math.round(out);
      data[p] = v;
      data[p + 1] = v;
      data[p + 2] = v;
    }
    return;
  }

  // 'document' — CamScanner-inspired adaptive illumination normalization + ink clarity
  // Preserves ink colour tint faintly so coloured annotations & highlights remain distinguishable
  const outBuf = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const localBg = Math.max(42, bg[i]);
    // Soft shadow-removal ratio anchored to crisp bright paper (~248)
    const illumGain = clamp(248 / localBg, 0.92, 2.35);

    const rAdj = data[p] * illumGain;
    const gAdj = data[p + 1] * illumGain;
    const bAdj = data[p + 2] * illumGain;

    const lAdj = rAdj * 0.299 + gAdj * 0.587 + bAdj * 0.114;

    // Soft tone curve: lifts near-white paper to clean white, darkens faint handwriting safely
    let targetL: number;
    if (lAdj >= 224) {
      targetL = clamp(224 + (lAdj - 224) * 1.18, 224, 255);
    } else if (lAdj >= 165) {
      targetL = clamp((lAdj - 165) * 1.0 + 165, 0, 255);
    } else {
      targetL = clamp(lAdj * 0.84, 0, 255);
    }

    const scale = lAdj > 1 ? targetL / lAdj : 1;
    // Keep 35% of original chroma so red pen corrections/blue ink/highlights remain readable
    const satMix = 0.42;
    const nr = clamp((rAdj * scale) * satMix + targetL * (1 - satMix), 0, 255);
    const ng = clamp((gAdj * scale) * satMix + targetL * (1 - satMix), 0, 255);
    const nb = clamp((bAdj * scale) * satMix + targetL * (1 - satMix), 0, 255);

    outBuf[p] = Math.round(nr);
    outBuf[p + 1] = Math.round(ng);
    outBuf[p + 2] = Math.round(nb);
    outBuf[p + 3] = 255;
  }

  // Mild stroke-safe unsharp mask (amount 0.28 so math dots/minus signs are never invented or blown out)
  const amount = 0.28;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const center = outBuf[i + c];
        const avg =
          (outBuf[i - 4 + c] +
            outBuf[i + 4 + c] +
            outBuf[i - w * 4 + c] +
            outBuf[i + w * 4 + c]) *
          0.25;
        data[i + c] = Math.round(clamp(center + (center - avg) * amount, 0, 255));
      }
      data[i + 3] = 255;
    }
  }
  // Copy outer border unchanged
  for (let x = 0; x < w; x++) {
    const top = x * 4;
    const bot = ((h - 1) * w + x) * 4;
    data[top] = outBuf[top];
    data[top + 1] = outBuf[top + 1];
    data[top + 2] = outBuf[top + 2];
    data[bot] = outBuf[bot];
    data[bot + 1] = outBuf[bot + 1];
    data[bot + 2] = outBuf[bot + 2];
  }
  for (let y = 0; y < h; y++) {
    const left = (y * w) * 4;
    const right = (y * w + (w - 1)) * 4;
    data[left] = outBuf[left];
    data[left + 1] = outBuf[left + 1];
    data[left + 2] = outBuf[left + 2];
    data[right] = outBuf[right];
    data[right + 1] = outBuf[right + 1];
    data[right + 2] = outBuf[right + 2];
  }
}

export interface WarpEnhanceResult {
  canvas: HTMLCanvasElement;
  enhancedFailed: boolean;
}

export function warpAndEnhanceToCanvas(
  sourceImg: HTMLImageElement,
  quad: ScanQuad,
  rotation: 0 | 90 | 180 | 270,
  mode: ScanEnhancementMode,
  maxOutputEdge = 1500,
): WarpEnhanceResult {
  const srcW = sourceImg.naturalWidth || sourceImg.width;
  const srcH = sourceImg.naturalHeight || sourceImg.height;

  // Limit source canvas size for smooth mobile processing speed
  const workScale = Math.min(1, maxOutputEdge / Math.max(srcW, srcH));
  const sw = Math.max(1, Math.round(srcW * workScale));
  const sh = Math.max(1, Math.round(srcH * workScale));

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = sw;
  srcCanvas.height = sh;
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
  if (!srcCtx) {
    return { canvas: srcCanvas, enhancedFailed: true };
  }
  srcCtx.drawImage(sourceImg, 0, 0, sw, sh);

  try {
    const absQuad: ScanPoint[] = quad.map((p) => ({
      x: clamp(p.x, 0, 1) * (sw - 1),
      y: clamp(p.y, 0, 1) * (sh - 1),
    }));

    const topW = distance(absQuad[0], absQuad[1]);
    const botW = distance(absQuad[3], absQuad[2]);
    const leftH = distance(absQuad[0], absQuad[3]);
    const rightH = distance(absQuad[1], absQuad[2]);

    let outW = Math.max(160, Math.round(Math.max(topW, botW)));
    let outH = Math.max(160, Math.round(Math.max(leftH, rightH)));

    if (Math.max(outW, outH) > maxOutputEdge) {
      const ds = maxOutputEdge / Math.max(outW, outH);
      outW = Math.max(160, Math.round(outW * ds));
      outH = Math.max(160, Math.round(outH * ds));
    }

    const dstQuad: ScanPoint[] = [
      { x: 0, y: 0 },
      { x: outW - 1, y: 0 },
      { x: outW - 1, y: outH - 1 },
      { x: 0, y: outH - 1 },
    ];

    const hMatrix = solveHomography(absQuad, dstQuad);
    if (!hMatrix) {
      const rotated = rotateCanvas(srcCanvas, rotation);
      return { canvas: rotated, enhancedFailed: true };
    }

    const srcData = srcCtx.getImageData(0, 0, sw, sh).data;
    const dstCanvas = document.createElement('canvas');
    dstCanvas.width = outW;
    dstCanvas.height = outH;
    const dstCtx = dstCanvas.getContext('2d', { willReadFrequently: true });
    if (!dstCtx) {
      return { canvas: rotateCanvas(srcCanvas, rotation), enhancedFailed: true };
    }

    const dstImgData = dstCtx.createImageData(outW, outH);
    const dstData = dstImgData.data;

    const [h0, h1, h2, h3, h4, h5, h6, h7] = hMatrix;

    // Inverse projective warp with bilinear sampling
    for (let y = 0; y < outH; y++) {
      const h1y = h1 * y + h2;
      const h4y = h4 * y + h5;
      const h7y = h7 * y + 1;
      for (let x = 0; x < outW; x++) {
        const denom = h6 * x + h7y;
        const sx = (h0 * x + h1y) / denom;
        const sy = (h3 * x + h4y) / denom;

        const ix = Math.floor(sx);
        const iy = Math.floor(sy);
        const di = (y * outW + x) * 4;

        if (ix >= 0 && iy >= 0 && ix < sw - 1 && iy < sh - 1) {
          const fx = sx - ix;
          const fy = sy - iy;
          const w00 = (1 - fx) * (1 - fy);
          const w10 = fx * (1 - fy);
          const w01 = (1 - fx) * fy;
          const w11 = fx * fy;

          const p00 = (iy * sw + ix) * 4;
          const p10 = p00 + 4;
          const p01 = p00 + sw * 4;
          const p11 = p01 + 4;

          dstData[di] = srcData[p00] * w00 + srcData[p10] * w10 + srcData[p01] * w01 + srcData[p11] * w11;
          dstData[di + 1] =
            srcData[p00 + 1] * w00 +
            srcData[p10 + 1] * w10 +
            srcData[p01 + 1] * w01 +
            srcData[p11 + 1] * w11;
          dstData[di + 2] =
            srcData[p00 + 2] * w00 +
            srcData[p10 + 2] * w10 +
            srcData[p01 + 2] * w01 +
            srcData[p11 + 2] * w11;
          dstData[di + 3] = 255;
        } else {
          const cx = clamp(Math.round(sx), 0, sw - 1);
          const cy = clamp(Math.round(sy), 0, sh - 1);
          const p = (cy * sw + cx) * 4;
          dstData[di] = srcData[p];
          dstData[di + 1] = srcData[p + 1];
          dstData[di + 2] = srcData[p + 2];
          dstData[di + 3] = 255;
        }
      }
    }

    applyEnhancementInPlace(dstImgData, mode);
    dstCtx.putImageData(dstImgData, 0, 0);

    return {
      canvas: rotateCanvas(dstCanvas, rotation),
      enhancedFailed: false,
    };
  } catch {
    return {
      canvas: rotateCanvas(srcCanvas, rotation),
      enhancedFailed: true,
    };
  }
}

/**
 * Computes real image-quality metrics from the captured/processed scan canvas
 * so poor-quality pages are caught and clearly flagged before submission.
 */
export function analyzePageQuality(
  originalImg: HTMLImageElement,
  processedCanvas: HTMLCanvasElement,
  edgesDetected: boolean,
  touchesBorder: boolean,
  enhancedFailed: boolean,
): ScanQualityReport {
  const issues: ScanQualityIssue[] = [];

  if (enhancedFailed) {
    issues.push({
      code: 'enhancement_failed',
      severity: 'warning',
      label: 'Enhancement fallback',
      advice: 'Automatic enhancement could not complete. Your original capture is preserved safely.',
    });
  }

  // Analyze lighting & sharpness on downscaled processed canvas
  const sampleMax = 420;
  const s = Math.min(1, sampleMax / Math.max(processedCanvas.width, processedCanvas.height));
  const w = Math.max(32, Math.round(processedCanvas.width * s));
  const h = Math.max(32, Math.round(processedCanvas.height * s));

  const sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = w;
  sampleCanvas.height = h;
  const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });

  // Also sample original brightness so lighting warnings reflect the raw photo honestly
  const origCanvas = document.createElement('canvas');
  origCanvas.width = w;
  origCanvas.height = h;
  const origCtx = origCanvas.getContext('2d', { willReadFrequently: true });

  if (!ctx || !origCtx) {
    return {
      overall: enhancedFailed ? 'warning' : 'good',
      sharpnessScore: 70,
      brightnessScore: 70,
      contrastScore: 70,
      edgesDetected,
      touchesBorder,
      issues,
    };
  }

  ctx.drawImage(processedCanvas, 0, 0, w, h);
  origCtx.drawImage(originalImg, 0, 0, w, h);

  const pData = ctx.getImageData(0, 0, w, h).data;
  const oData = origCtx.getImageData(0, 0, w, h).data;

  const pGray = new Float32Array(w * h);
  const oGray = new Float32Array(w * h);
  const hist = new Uint32Array(256);

  let origSum = 0;
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    const pl = pData[p] * 0.299 + pData[p + 1] * 0.587 + pData[p + 2] * 0.114;
    const ol = oData[p] * 0.299 + oData[p + 1] * 0.587 + oData[p + 2] * 0.114;
    pGray[i] = pl;
    oGray[i] = ol;
    origSum += ol;
    hist[clamp(Math.round(pl), 0, 255)]++;
  }
  const origMean = origSum / (w * h);

  // Contrast spread (95th - 5th percentile of processed page)
  let acc = 0;
  let p05 = 0;
  let p95 = 255;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= w * h * 0.05 && p05 === 0) p05 = v;
    if (acc >= w * h * 0.95) {
      p95 = v;
      break;
    }
  }
  const contrastSpread = p95 - p05;

  // Blur detection via variance of discrete Laplacian
  let lapSum = 0;
  let lapSqSum = 0;
  let lapCount = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap =
        pGray[i - 1] + pGray[i + 1] + pGray[i - w] + pGray[i + w] - 4 * pGray[i];
      lapSum += lap;
      lapSqSum += lap * lap;
      lapCount++;
    }
  }
  const lapMean = lapCount > 0 ? lapSum / lapCount : 0;
  const lapVar = lapCount > 0 ? Math.max(0, lapSqSum / lapCount - lapMean * lapMean) : 0;

  // Shadow unevenness across 4x4 grid on original photo
  const gridMeans: number[] = [];
  const bw = Math.floor(w / 4);
  const bh = Math.floor(h / 4);
  for (let gy = 0; gy < 4; gy++) {
    for (let gx = 0; gx < 4; gx++) {
      let sum = 0;
      let cnt = 0;
      for (let y = gy * bh; y < (gy + 1) * bh; y++) {
        for (let x = gx * bw; x < (gx + 1) * bw; x++) {
          sum += oGray[y * w + x];
          cnt++;
        }
      }
      if (cnt > 0) gridMeans.push(sum / cnt);
    }
  }
  gridMeans.sort((a, b) => a - b);
  const shadowSpread =
    gridMeans.length >= 4 ? gridMeans[gridMeans.length - 1] - gridMeans[0] : 0;

  // 1. Blurry photograph
  const sharpnessScore = Math.round(clamp((lapVar / 260) * 100, 0, 100));
  if (lapVar < 42) {
    issues.push({
      code: 'blurry',
      severity: 'critical',
      label: 'Blurry image',
      advice: 'Hold steady and tap to focus before retaking this page so handwriting stays readable.',
    });
  } else if (lapVar < 78) {
    issues.push({
      code: 'blurry',
      severity: 'warning',
      label: 'Slightly soft focus',
      advice: 'Fine symbols or small handwriting may be harder to read. Consider retaking if unsure.',
    });
  }

  // 2. Poor lighting / exposure
  const brightnessScore = Math.round(clamp(100 - Math.abs(origMean - 172) * 0.72, 0, 100));
  if (origMean < 72) {
    issues.push({
      code: 'too_dark',
      severity: 'critical',
      label: 'Poor lighting',
      advice: 'This photo is very dark. Move to brighter even light and retake.',
    });
  } else if (origMean < 102) {
    issues.push({
      code: 'too_dark',
      severity: 'warning',
      label: 'Low light',
      advice: 'Lighting is dim. Enhancement helped brighten the page, but check text clarity.',
    });
  } else if (origMean > 240 && contrastSpread < 90) {
    issues.push({
      code: 'overexposed',
      severity: 'warning',
      label: 'Glare / overexposed',
      advice: 'Strong flash or glare may wash out faint handwriting or math symbols.',
    });
  }

  // 3. Excessive shadows
  if (shadowSpread > 86) {
    issues.push({
      code: 'excessive_shadows',
      severity: 'warning',
      label: 'Heavy shadows detected',
      advice: 'Angle your camera slightly away from your hand or overhead light to avoid dark shadows.',
    });
  }

  // 4. Low readability / contrast
  const contrastScore = Math.round(clamp((contrastSpread / 160) * 100, 0, 100));
  if (contrastSpread < 52) {
    issues.push({
      code: 'low_contrast',
      severity: 'critical',
      label: 'Low text clarity',
      advice: 'Handwriting or text may be too faint to read reliably. Try Document mode or retake closer.',
    });
  }

  // 5. Missing edges / cropped pages
  if (!edgesDetected) {
    issues.push({
      code: 'missing_edges',
      severity: 'warning',
      label: 'Paper edges unclear',
      advice: 'Automatic edge detection could not clearly lock onto all 4 corners. Adjust the corners manually if needed.',
    });
  }
  if (touchesBorder) {
    issues.push({
      code: 'cropped_edges',
      severity: 'warning',
      label: 'Page may be cropped',
      advice: 'One or more paper edges sit right against the photo border. Pull back slightly so nothing is cut off.',
    });
  }

  const hasCritical = issues.some((i) => i.severity === 'critical');
  const overall: 'good' | 'warning' | 'poor' = hasCritical
    ? 'poor'
    : issues.length > 0
      ? 'warning'
      : 'good';

  return {
    overall,
    sharpnessScore,
    brightnessScore,
    contrastScore,
    edgesDetected,
    touchesBorder,
    issues,
  };
}

export async function processScanPage(
  base: {
    id: string;
    createdAt: number;
    originalDataUrl: string;
    originalBlob: Blob;
    originalWidth: number;
    originalHeight: number;
    originalFilename: string;
    quad: ScanQuad;
    edgesDetected: boolean;
    touchesBorder?: boolean;
    rotation: 0 | 90 | 180 | 270;
    mode: ScanEnhancementMode;
    useOriginal: boolean;
    pageLabel: string;
  },
): Promise<ScanPage> {
  const img = await loadImageElement(base.originalDataUrl);
  const touchesBorder =
    base.touchesBorder ??
    base.quad.some((p) => p.x <= 0.015 || p.x >= 0.985 || p.y <= 0.015 || p.y >= 0.985);

  const result = warpAndEnhanceToCanvas(
    img,
    base.useOriginal ? FULL_FRAME_QUAD : base.quad,
    base.rotation,
    base.useOriginal ? 'colour' : base.mode,
    1480,
  );

  let enhancedDataUrl = base.originalDataUrl;
  let enhancedFailed = result.enhancedFailed;
  if (!base.useOriginal && !enhancedFailed) {
    try {
      const blob = await canvasToBlob(result.canvas, 'image/jpeg', 0.86);
      enhancedDataUrl = await blobToDataUrl(blob);
    } catch {
      enhancedFailed = true;
      enhancedDataUrl = base.originalDataUrl;
    }
  } else if (base.useOriginal && base.rotation !== 0) {
    try {
      const blob = await canvasToBlob(result.canvas, 'image/jpeg', 0.88);
      enhancedDataUrl = await blobToDataUrl(blob);
    } catch {
      enhancedDataUrl = base.originalDataUrl;
    }
  }

  const quality = analyzePageQuality(
    img,
    result.canvas,
    base.edgesDetected,
    touchesBorder,
    enhancedFailed,
  );

  return {
    id: base.id,
    createdAt: base.createdAt,
    originalDataUrl: base.originalDataUrl,
    originalBlob: base.originalBlob,
    originalWidth: base.originalWidth,
    originalHeight: base.originalHeight,
    originalFilename: base.originalFilename,
    quad: base.quad,
    edgesDetected: base.edgesDetected,
    rotation: base.rotation,
    mode: base.mode,
    useOriginal: base.useOriginal,
    enhancedDataUrl,
    enhancedFailed,
    quality,
    pageLabel: base.pageLabel,
  };
}

export async function createScanPageFromBlob(
  blob: Blob,
  filename: string,
  pageNumber: number,
  defaultMode: ScanEnhancementMode = 'document',
): Promise<ScanPage> {
  // Normalize large photos safely while preserving crisp readability & original aspect
  const rawUrl = await blobToDataUrl(blob);
  const rawImg = await loadImageElement(rawUrl);
  const natW = rawImg.naturalWidth || rawImg.width;
  const natH = rawImg.naturalHeight || rawImg.height;

  // Store full-ish original JPEG (max 2000px edge so multi-page mobile uploads stay fast)
  const maxOrig = 2000;
  const origScale = Math.min(1, maxOrig / Math.max(natW, natH));
  const ow = Math.max(1, Math.round(natW * origScale));
  const oh = Math.max(1, Math.round(natH * origScale));

  const origCanvas = document.createElement('canvas');
  origCanvas.width = ow;
  origCanvas.height = oh;
  const oCtx = origCanvas.getContext('2d');
  if (!oCtx) {
    throw new Error('Could not initialize image canvas.');
  }
  oCtx.drawImage(rawImg, 0, 0, ow, oh);

  const originalBlob =
    blob.type === 'image/jpeg' && origScale === 1
      ? blob
      : await canvasToBlob(origCanvas, 'image/jpeg', 0.88);
  const originalDataUrl =
    blob.type === 'image/jpeg' && origScale === 1 ? rawUrl : await blobToDataUrl(originalBlob);

  const detected = detectDocumentQuad(origCanvas);

  return processScanPage({
    id: makeId(),
    createdAt: Date.now(),
    originalDataUrl,
    originalBlob,
    originalWidth: ow,
    originalHeight: oh,
    originalFilename: filename || `scan-page-${pageNumber}.jpg`,
    quad: detected.quad,
    edgesDetected: detected.edgesDetected,
    touchesBorder: detected.touchesBorder,
    rotation: 0,
    mode: defaultMode,
    useOriginal: false,
    pageLabel: `Page ${pageNumber}`,
  });
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

const textEncoder = new TextEncoder();
function asciiBytes(s: string): Uint8Array {
  return textEncoder.encode(s);
}

interface PdfImageEntry {
  jpegBytes: Uint8Array;
  widthPx: number;
  heightPx: number;
}

/**
 * Zero-dependency pure-TypeScript multi-page PDF 1.4 encoder.
 * Embeds each scanned page as a DCTDecode JPEG stream fitting neatly on A4-sized pages
 * with exact aspect ratio preserved and zero distortion.
 */
function encodeJpegsToPdfBytes(images: PdfImageEntry[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0]; // obj 0 placeholder
  let cursor = 0;

  const push = (bytes: Uint8Array) => {
    chunks.push(bytes);
    cursor += bytes.length;
  };

  push(asciiBytes('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n'));

  const objects: Array<{ id: number; write: () => void }> = [];

  // Object 1: Catalog
  // Object 2: Pages
  const pageObjIds: number[] = [];
  let nextObjId = 3;

  const pageSpecs = images.map((img) => {
    const imgId = nextObjId++;
    const contentId = nextObjId++;
    const pageId = nextObjId++;
    pageObjIds.push(pageId);

    // A4 points (595.28 x 841.89) matching page orientation
    const landscape = img.widthPx > img.heightPx;
    const pageW = landscape ? 841.89 : 595.28;
    const pageH = landscape ? 595.28 : 841.89;
    const margin = 12;
    const maxW = pageW - margin * 2;
    const maxH = pageH - margin * 2;
    const scale = Math.min(maxW / img.widthPx, maxH / img.heightPx);
    const drawW = img.widthPx * scale;
    const drawH = img.heightPx * scale;
    const dx = (pageW - drawW) * 0.5;
    const dy = (pageH - drawH) * 0.5;

    return { img, imgId, contentId, pageId, pageW, pageH, drawW, drawH, dx, dy };
  });

  objects.push({
    id: 1,
    write: () => {
      push(asciiBytes('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'));
    },
  });

  objects.push({
    id: 2,
    write: () => {
      const kids = pageObjIds.map((id) => `${id} 0 R`).join(' ');
      push(asciiBytes(`2 0 obj\n<< /Type /Pages /Kids [ ${kids} ] /Count ${pageObjIds.length} >>\nendobj\n`));
    },
  });

  for (let i = 0; i < pageSpecs.length; i++) {
    const s = pageSpecs[i];
    const name = `/Im${i + 1}`;
    const contentStream = `q\n${s.drawW.toFixed(2)} 0 0 ${s.drawH.toFixed(2)} ${s.dx.toFixed(2)} ${s.dy.toFixed(2)} cm\n${name} Do\nQ\n`;
    const contentBytes = asciiBytes(contentStream);

    objects.push({
      id: s.imgId,
      write: () => {
        push(
          asciiBytes(
            `${s.imgId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${s.img.widthPx} /Height ${s.img.heightPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${s.img.jpegBytes.length} >>\nstream\n`,
          ),
        );
        push(s.img.jpegBytes);
        push(asciiBytes('\nendstream\nendobj\n'));
      },
    });

    objects.push({
      id: s.contentId,
      write: () => {
        push(asciiBytes(`${s.contentId} 0 obj\n<< /Length ${contentBytes.length} >>\nstream\n`));
        push(contentBytes);
        push(asciiBytes('endstream\nendobj\n'));
      },
    });

    objects.push({
      id: s.pageId,
      write: () => {
        push(
          asciiBytes(
            `${s.pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [ 0 0 ${s.pageW.toFixed(2)} ${s.pageH.toFixed(2)} ] /Resources << /XObject << ${name} ${s.imgId} 0 R >> >> /Contents ${s.contentId} 0 R >>\nendobj\n`,
          ),
        );
      },
    });
  }

  for (const obj of objects) {
    offsets[obj.id] = cursor;
    obj.write();
  }

  const xrefStart = cursor;
  const totalObjs = nextObjId;
  push(asciiBytes(`xref\n0 ${totalObjs}\n`));
  push(asciiBytes('0000000000 65535 f \n'));
  for (let id = 1; id < totalObjs; id++) {
    const off = String(offsets[id] ?? 0).padStart(10, '0');
    push(asciiBytes(`${off} 00000 n \n`));
  }

  push(
    asciiBytes(
      `trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`,
    ),
  );

  return concatUint8Arrays(chunks);
}

export interface BuildPdfResult {
  pdfFile: File;
  sizeBytes: number;
  pageCount: number;
  qualityUsed: number;
  compressedForLimit: boolean;
}

export async function buildMultiPagePdf(
  pages: ScanPage[],
  options?: {
    filename?: string;
    maxBytes?: number;
  },
): Promise<BuildPdfResult> {
  if (pages.length === 0) {
    throw new Error('Add at least one scanned page before generating a PDF.');
  }

  const maxBytes = options?.maxBytes ?? 9.5 * 1024 * 1024;
  const rawName = (options?.filename || `PATH-Scan-${new Date().toISOString().slice(0, 10)}`).trim();
  const safeBase = rawName.replace(/[^a-zA-Z0-9._ -]/g, '_').replace(/\.pdf$/i, '').trim() || 'PATH-Scan';
  const finalFilename = `${safeBase}.pdf`;

  // Render progressive quality attempts if needed to stay under maxBytes (e.g. 580 KB for chat/homework)
  const attempts: Array<{ maxEdge: number; quality: number }> = [
    { maxEdge: 1500, quality: 0.84 },
    { maxEdge: 1320, quality: 0.74 },
    { maxEdge: 1120, quality: 0.64 },
    { maxEdge: 920, quality: 0.56 },
    { maxEdge: 760, quality: 0.48 },
  ];

  const loadedImgs = await Promise.all(
    pages.map((page) => loadImageElement(page.enhancedDataUrl)),
  );

  let bestBytes: Uint8Array | null = null;
  let bestQuality = 0.84;

  for (let a = 0; a < attempts.length; a++) {
    const attempt = attempts[a];
    const entries: PdfImageEntry[] = [];

    for (const img of loadedImgs) {
      const natW = img.naturalWidth || img.width;
      const natH = img.naturalHeight || img.height;
      const scale = Math.min(1, attempt.maxEdge / Math.max(natW, natH));
      const w = Math.max(100, Math.round(natW * scale));
      const h = Math.max(100, Math.round(natH * scale));

      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      if (!ctx) throw new Error('Could not prepare PDF page canvas.');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);

      const blob = await canvasToBlob(c, 'image/jpeg', attempt.quality);
      const arr = new Uint8Array(await blob.arrayBuffer());
      entries.push({ jpegBytes: arr, widthPx: w, heightPx: h });
    }

    const pdfBytes = encodeJpegsToPdfBytes(entries);
    bestBytes = pdfBytes;
    bestQuality = attempt.quality;

    if (pdfBytes.length <= maxBytes) {
      const pdfFile = new File([pdfBytes.slice().buffer], finalFilename, {
        type: 'application/pdf',
        lastModified: Date.now(),
      });
      return {
        pdfFile,
        sizeBytes: pdfBytes.length,
        pageCount: pages.length,
        qualityUsed: attempt.quality,
        compressedForLimit: a > 0,
      };
    }
  }

  const limitKb = Math.round(maxBytes / 1024);
  const actualKb = Math.round((bestBytes?.length ?? 0) / 1024);
  throw new Error(
    `This ${pages.length}-page scan is ${actualKb} KB (limit: ${limitKb} KB at ${Math.round(bestQuality * 100)}% quality). Remove a page or upload it via SmartMark Assignments (10 MB limit).`,
  );
}
