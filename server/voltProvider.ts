import { GoogleGenAI } from '@google/genai';
import type { AppLanguage } from './settingsRoutes.ts';

export type VoltMood =
  | 'idle'
  | 'greeting'
  | 'thinking'
  | 'responding'
  | 'excited'
  | 'celebrating';

export type VoltMode = 'chat' | 'action' | 'tutorial';
export type VoltIntent = 'conversation' | 'tutorial' | 'action';

export interface VoltProposedActionRaw {
  actionType: string;
  title: string;
  summary: string;
  paramsJson: string;
}

export interface VoltStructuredReply {
  reply: string;
  mood: VoltMood;
  intent: VoltIntent;
  needsClarification?: boolean;
  proposedAction?: VoltProposedActionRaw | null;
}

export type VoltInputBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; mime_type: 'image/png' | 'image/jpeg' | 'image/webp'; data: string }
  | { type: 'document'; mime_type: 'application/pdf'; data: string };

export interface VoltProviderInput {
  systemInstruction: string;
  conversationText: string;
  inputBlocks?: VoltInputBlock[];
  mode?: VoltMode;
  language: AppLanguage;
  timeoutMs?: number;
}

export interface VoltProviderResult {
  ok: true;
  data: VoltStructuredReply;
}

export interface VoltProviderError {
  ok: false;
  code: 'not_configured' | 'timeout' | 'rate_limited' | 'invalid_media' | 'provider_error';
  message: string;
  retryAfterSeconds?: number;
}

export interface VoltAiProvider {
  isConfigured(): boolean;
  generate(input: VoltProviderInput): Promise<VoltProviderResult | VoltProviderError>;
}

const VALID_MOODS = new Set<VoltMood>([
  'idle',
  'greeting',
  'thinking',
  'responding',
  'excited',
  'celebrating',
]);

const VALID_INTENTS = new Set<VoltIntent>(['conversation', 'tutorial', 'action']);

const DEFAULT_MODEL = 'gemini-helium';
const DEFAULT_TIMEOUT_MS = 40_000;
const MIN_TIMEOUT_MS = 5_000;
const MAX_TIMEOUT_MS = 40_000;
const MAX_ATTEMPTS = 2;
const TRANSIENT_RETRY_DELAY_MS = 750;
const MAX_RATE_LIMIT_RETRY_DELAY_MS = 10_000;
const MIN_RETRY_ATTEMPT_BUDGET_MS = 1_000;

export interface VoltLatencyTelemetry {
  durationMs: number;
  attempts: number;
  resultCode: 'ok' | VoltProviderError['code'];
  hasBlocks: boolean;
  httpStatusCode?: number | null;
  retryAfterMs?: number | null;
}

export interface GeminiVoltProviderDeps {
  createInteraction?: (
    params: Record<string, unknown>,
    options: {
      timeout_ms: number;
      retries: { strategy: 'none' };
      signal: AbortSignal;
    },
  ) => Promise<unknown>;
  sleepFn?: (ms: number) => Promise<void>;
  telemetryFn?: (event: VoltLatencyTelemetry) => void;
  minTimeoutMsForTesting?: number;
}

export function localizedVoltText(
  lang: AppLanguage,
  en: string,
  ar: string,
  fr: string,
): string {
  if (lang === 'ar') return ar;
  if (lang === 'fr') return fr;
  return en;
}

function getResponseSchema(): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      reply: { type: 'string' },
      mood: {
        type: 'string',
        enum: ['greeting', 'responding', 'excited', 'celebrating'],
      },
      intent: {
        type: 'string',
        enum: ['conversation', 'tutorial', 'action'],
      },
      needsClarification: { type: 'boolean' },
      hasProposedAction: { type: 'boolean' },
      actionType: { type: 'string' },
      actionTitle: { type: 'string' },
      actionSummary: { type: 'string' },
      actionParamsJson: { type: 'string' },
    },
    required: ['reply', 'mood', 'intent', 'needsClarification', 'hasProposedAction'],
  };
}

function extractTextFromInteraction(interaction: unknown): string {
  if (!interaction || typeof interaction !== 'object') return '';
  const obj = interaction as {
    output_text?: unknown;
    outputs?: Array<{ type?: unknown; text?: unknown }>;
    steps?: Array<{
      type?: unknown;
      content?: Array<{ type?: unknown; text?: unknown }>;
    }>;
  };
  if (typeof obj.output_text === 'string' && obj.output_text.trim()) {
    return obj.output_text.trim();
  }
  if (Array.isArray(obj.outputs)) {
    const parts: string[] = [];
    for (const item of obj.outputs) {
      if (item && typeof item.text === 'string' && item.text.trim()) {
        parts.push(item.text);
      }
    }
    if (parts.length > 0) return parts.join('').trim();
  }
  if (Array.isArray(obj.steps)) {
    const parts: string[] = [];
    for (const step of obj.steps) {
      if (step?.type === 'model_output' && Array.isArray(step.content)) {
        for (const block of step.content) {
          if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
            parts.push(block.text);
          }
        }
      }
    }
    return parts.join('').trim();
  }
  return '';
}

function parseJsonResponse(rawText: string): VoltStructuredReply | null {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  if (!cleaned) return null;

  try {
    const parsed = JSON.parse(cleaned) as Record<string, unknown>;
    const reply = typeof parsed.reply === 'string' ? parsed.reply.trim() : '';
    if (!reply) return null;
    const rawMood = typeof parsed.mood === 'string' ? parsed.mood : 'responding';
    const mood: VoltMood = VALID_MOODS.has(rawMood as VoltMood)
      ? (rawMood as VoltMood)
      : 'responding';

    const rawIntent = typeof parsed.intent === 'string' ? parsed.intent : 'conversation';
    const intent: VoltIntent = VALID_INTENTS.has(rawIntent as VoltIntent)
      ? (rawIntent as VoltIntent)
      : 'conversation';

    const needsClarification = Boolean(parsed.needsClarification);
    const hasProposedAction = Boolean(parsed.hasProposedAction) && intent === 'action';
    let proposedAction: VoltProposedActionRaw | null = null;

    if (hasProposedAction && typeof parsed.actionType === 'string' && parsed.actionType.trim()) {
      const actionType = parsed.actionType.trim();
      const title =
        typeof parsed.actionTitle === 'string' && parsed.actionTitle.trim()
          ? parsed.actionTitle.trim()
          : actionType;
      const summary =
        typeof parsed.actionSummary === 'string' ? parsed.actionSummary.trim() : '';
      const paramsJson =
        typeof parsed.actionParamsJson === 'string' && parsed.actionParamsJson.trim()
          ? parsed.actionParamsJson.trim()
          : '{}';
      proposedAction = { actionType, title, summary, paramsJson };
    }

    return {
      reply,
      mood,
      intent,
      needsClarification,
      proposedAction,
    };
  } catch {
    if (rawText.trim()) {
      return {
        reply: rawText.trim().slice(0, 3000),
        mood: 'responding',
        intent: 'conversation',
        needsClarification: false,
        proposedAction: null,
      };
    }
    return null;
  }
}

function isInvalidMediaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/API_KEY_INVALID|permission_denied|403/i.test(msg)) return false;
  return /unable to process input|document has no pages|invalid.*(?:pdf|image|media|document)|unsupported.*(?:mime|media|content)|corrupt/i.test(
    msg,
  );
}

function isTimeoutError(err: unknown, localTimedOut: boolean): boolean {
  if (localTimedOut) return true;
  if (!err || typeof err !== 'object') return false;
  const name = 'name' in err ? String((err as { name?: unknown }).name ?? '') : '';
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    name === 'APIConnectionTimeoutError' ||
    name === 'RequestTimeoutError' ||
    name === 'ContinuationTimeoutError' ||
    msg === 'volt_timeout' ||
    /\b(timed out|timeout|ETIMEDOUT)\b/i.test(msg)
  );
}

function getHeaderValue(headers: unknown, name: string): string | null {
  if (!headers || typeof headers !== 'object') return null;
  if ('get' in headers && typeof (headers as { get?: unknown }).get === 'function') {
    const val = (headers as { get: (k: string) => unknown }).get(name);
    return typeof val === 'string' && val.trim() ? val.trim() : null;
  }
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    if (k.toLowerCase() === lower && typeof v === 'string' && v.trim()) {
      return v.trim();
    }
  }
  return null;
}

function extractHttpStatusCode(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const obj = err as {
    status?: unknown;
    statusCode?: unknown;
    rawResponse?: { status?: unknown };
  };
  for (const candidate of [obj.status, obj.statusCode, obj.rawResponse?.status]) {
    const n = Number(candidate);
    if (Number.isInteger(n) && n >= 100 && n <= 599) {
      return n;
    }
  }
  return null;
}

function extractRetryAfterMs(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const obj = err as {
    headers?: unknown;
    rawResponse?: { headers?: unknown };
  };
  const headerSources = [obj.headers, obj.rawResponse?.headers];

  for (const headers of headerSources) {
    const retryAfterMsVal = getHeaderValue(headers, 'retry-after-ms');
    if (retryAfterMsVal !== null) {
      const parsedMs = Number(retryAfterMsVal);
      if (Number.isFinite(parsedMs) && parsedMs >= 0) {
        return Math.ceil(parsedMs);
      }
    }
    const retryAfterVal = getHeaderValue(headers, 'retry-after');
    if (retryAfterVal !== null) {
      const parsedSeconds = Number(retryAfterVal);
      if (Number.isFinite(parsedSeconds) && parsedSeconds >= 0) {
        return Math.ceil(parsedSeconds * 1000);
      }
      const parsedDateMs = Date.parse(retryAfterVal);
      if (Number.isFinite(parsedDateMs)) {
        const deltaMs = parsedDateMs - Date.now();
        return deltaMs > 0 ? Math.ceil(deltaMs) : 0;
      }
    }
  }
  return null;
}

function isRateLimitedError(err: unknown, statusCode: number | null): boolean {
  if (statusCode === 429) return true;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /\b(429|resource_exhausted|quota)\b/i.test(msg);
}

function isNonRateLimitTransientError(
  err: unknown,
  statusCode: number | null,
  localTimedOut: boolean,
): boolean {
  if (localTimedOut || isTimeoutError(err, localTimedOut)) return false;
  if (isInvalidMediaError(err)) return false;
  if (isRateLimitedError(err, statusCode)) return false;
  if (statusCode === 500 || statusCode === 502 || statusCode === 503 || statusCode === 504) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /\b(500|502|503|504|overloaded|unavailable)\b/i.test(msg);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function defaultEmitTelemetry(event: VoltLatencyTelemetry): void {
  const payload: VoltLatencyTelemetry = {
    durationMs: event.durationMs,
    attempts: event.attempts,
    resultCode: event.resultCode,
    hasBlocks: event.hasBlocks,
  };
  if (event.httpStatusCode !== undefined && event.httpStatusCode !== null) {
    payload.httpStatusCode = event.httpStatusCode;
  }
  if (event.retryAfterMs !== undefined && event.retryAfterMs !== null) {
    payload.retryAfterMs = event.retryAfterMs;
  }
  console.info('[volt-provider]', JSON.stringify(payload));
}

export class GeminiVoltProvider implements VoltAiProvider {
  private client: GoogleGenAI | null = null;
  private readonly deps: GeminiVoltProviderDeps;

  constructor(deps: GeminiVoltProviderDeps = {}) {
    this.deps = deps;
  }

  private getClient(): GoogleGenAI | null {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) return null;
    if (!this.client) {
      this.client = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: { 'User-Agent': 'aistudio-build' },
          timeout: MAX_TIMEOUT_MS,
          retryOptions: { attempts: 1 },
        },
      });
    }
    return this.client;
  }

  isConfigured(): boolean {
    if (this.deps.createInteraction) return true;
    return Boolean(process.env.GEMINI_API_KEY?.trim());
  }

  async generate(input: VoltProviderInput): Promise<VoltProviderResult | VoltProviderError> {
    const startMs = Date.now();
    const hasBlocks = Array.isArray(input.inputBlocks) && input.inputBlocks.length > 0;
    const emitTelemetry = this.deps.telemetryFn ?? defaultEmitTelemetry;
    const sleepFn = this.deps.sleepFn ?? sleep;

    const finishWithError = (
      attempts: number,
      code: VoltProviderError['code'],
      message: string,
      meta?: {
        httpStatusCode?: number | null;
        retryAfterMs?: number | null;
      },
    ): VoltProviderError => {
      const httpStatusCode = meta?.httpStatusCode ?? null;
      const retryAfterMs = meta?.retryAfterMs ?? null;
      emitTelemetry({
        durationMs: Math.max(0, Date.now() - startMs),
        attempts,
        resultCode: code,
        hasBlocks,
        httpStatusCode,
        retryAfterMs,
      });
      const result: VoltProviderError = { ok: false, code, message };
      if (code === 'rate_limited' && retryAfterMs !== null && retryAfterMs > 0) {
        result.retryAfterSeconds = Math.ceil(retryAfterMs / 1000);
      }
      return result;
    };

    const customCreate = this.deps.createInteraction;
    const client = customCreate ? null : this.getClient();
    if (!customCreate && !client) {
      return finishWithError(
        0,
        'not_configured',
        localizedVoltText(
          input.language,
          'AI Volt is temporarily unavailable because the server AI service is not configured yet.',
          'AI Volt غير متاح مؤقتًا لأن خدمة الذكاء الاصطناعي غير مُعدّة على الخادم بعد.',
          "AI Volt est temporairement indisponible car le service d'IA du serveur n'est pas encore configuré.",
        ),
      );
    }

    const minTimeout = this.deps.minTimeoutMsForTesting ?? MIN_TIMEOUT_MS;
    const timeoutMs = Math.max(
      minTimeout,
      Math.min(MAX_TIMEOUT_MS, input.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    );
    const schema = getResponseSchema();
    const requestInput = hasBlocks ? input.inputBlocks : input.conversationText;
    const requestParams: Record<string, unknown> = {
      model: DEFAULT_MODEL,
      input: requestInput as never,
      system_instruction: input.systemInstruction,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema,
      } as never,
      generation_config: {
        thinking_level: 'medium',
      } as never,
    };

    let nextAttemptTimeoutMs = timeoutMs;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const attemptCount = attempt + 1;
      const attemptTimeoutMs = Math.max(1, Math.min(timeoutMs, nextAttemptTimeoutMs));
      const controller = new AbortController();
      let localTimedOut = false;
      const timer = setTimeout(() => {
        localTimedOut = true;
        controller.abort(new Error('volt_timeout'));
      }, attemptTimeoutMs);

      const requestOptions = {
        timeout_ms: attemptTimeoutMs,
        retries: { strategy: 'none' as const },
        signal: controller.signal,
      };

      try {
        const interaction = customCreate
          ? await customCreate(requestParams, requestOptions)
          : await client!.interactions.create(
              requestParams as unknown as Parameters<GoogleGenAI['interactions']['create']>[0],
              requestOptions,
            );

        clearTimeout(timer);

        const rawText = extractTextFromInteraction(interaction);
        const parsed = parseJsonResponse(rawText);
        if (!parsed) {
          return finishWithError(
            attemptCount,
            'provider_error',
            localizedVoltText(
              input.language,
              'AI Volt received an unexpected response. Please try rephrasing your request.',
              'تلقى AI Volt استجابة غير متوقعة. يرجى إعادة صياغة طلبك.',
              'AI Volt a reçu une réponse inattendue. Veuillez reformuler votre demande.',
            ),
          );
        }

        emitTelemetry({
          durationMs: Math.max(0, Date.now() - startMs),
          attempts: attemptCount,
          resultCode: 'ok',
          hasBlocks,
        });
        return { ok: true, data: parsed };
      } catch (err) {
        clearTimeout(timer);
        if (!controller.signal.aborted) {
          controller.abort();
        }
        const httpStatusCode = extractHttpStatusCode(err);
        const retryAfterMs = extractRetryAfterMs(err);

        if (isTimeoutError(err, localTimedOut)) {
          return finishWithError(
            attemptCount,
            'timeout',
            localizedVoltText(
              input.language,
              'AI Volt took too long to respond. Please try again.',
              'استغرق AI Volt وقتًا طويلًا للاستجابة. يرجى المحاولة مرة أخرى.',
              'AI Volt a mis trop de temps à répondre. Veuillez réessayer.',
            ),
            { httpStatusCode, retryAfterMs },
          );
        }

        if (hasBlocks && isInvalidMediaError(err)) {
          return finishWithError(
            attemptCount,
            'invalid_media',
            localizedVoltText(
              input.language,
              'The attached file could not be read by AI (it may be corrupted, password-protected, or unsupported). Please upload a valid PDF, image, DOCX, or TXT file.',
              'تعذر على الذكاء الاصطناعي قراءة الملف المرفق (قد يكون تالفًا أو محميًا بكلمة مرور أو غير مدعوم). يرجى رفع ملف PDF أو صورة أو DOCX أو TXT صالح.',
              'Le fichier joint n’a pas pu être lu par l’IA (corrompu, protégé ou non pris en charge). Veuillez envoyer un fichier PDF, image, DOCX ou TXT valide.',
            ),
            { httpStatusCode, retryAfterMs },
          );
        }

        if (isRateLimitedError(err, httpStatusCode)) {
          const elapsedMs = Math.max(0, Date.now() - startMs);
          const remainingBudgetMs = timeoutMs - elapsedMs;
          const canRetryRateLimit =
            attempt < MAX_ATTEMPTS - 1 &&
            retryAfterMs !== null &&
            retryAfterMs > 0 &&
            retryAfterMs <= MAX_RATE_LIMIT_RETRY_DELAY_MS &&
            retryAfterMs + MIN_RETRY_ATTEMPT_BUDGET_MS <= remainingBudgetMs;

          if (canRetryRateLimit) {
            nextAttemptTimeoutMs = Math.max(1, remainingBudgetMs - retryAfterMs);
            await sleepFn(retryAfterMs);
            continue;
          }

          return finishWithError(
            attemptCount,
            'rate_limited',
            localizedVoltText(
              input.language,
              'AI Volt is busy right now. Please wait a moment and try again.',
              'AI Volt مشغول الآن. يرجى الانتظار لحظة والمحاولة مرة أخرى.',
              'AI Volt est occupé pour le moment. Veuillez patienter un instant et réessayer.',
            ),
            { httpStatusCode, retryAfterMs },
          );
        }

        if (
          isNonRateLimitTransientError(err, httpStatusCode, localTimedOut) &&
          attempt < MAX_ATTEMPTS - 1
        ) {
          nextAttemptTimeoutMs = timeoutMs;
          await sleepFn(TRANSIENT_RETRY_DELAY_MS);
          continue;
        }

        return finishWithError(
          attemptCount,
          'provider_error',
          localizedVoltText(
            input.language,
            'AI Volt could not respond right now. Please try again shortly.',
            'تعذر على AI Volt الاستجابة الآن. يرجى المحاولة مرة أخرى بعد قليل.',
            "AI Volt n'a pas pu répondre pour le moment. Veuillez réessayer sous peu.",
          ),
          { httpStatusCode, retryAfterMs },
        );
      }
    }

    return finishWithError(
      MAX_ATTEMPTS,
      'provider_error',
      localizedVoltText(
        input.language,
        'AI Volt could not respond right now.',
        'تعذر على AI Volt الاستجابة الآن.',
        "AI Volt n'a pas pu répondre pour le moment.",
      ),
    );
  }
}

let activeProvider: VoltAiProvider = new GeminiVoltProvider();

export function getVoltProvider(): VoltAiProvider {
  return activeProvider;
}

export function setVoltProviderForTesting(provider: VoltAiProvider | null): void {
  activeProvider = provider ?? new GeminiVoltProvider();
}
