export interface RateLimitRule {
  maxRequests: number;
  windowMs: number;
}

export const AUTH_RATE_LIMITS: Record<string, RateLimitRule> = {
  "check-username": { maxRequests: 60, windowMs: 15 * 60 * 1000 },
  register: { maxRequests: 20, windowMs: 15 * 60 * 1000 },
  login: { maxRequests: 25, windowMs: 15 * 60 * 1000 },
  "set-password": { maxRequests: 10, windowMs: 15 * 60 * 1000 },
  "forgot-password": { maxRequests: 10, windowMs: 15 * 60 * 1000 },
  "reset-password": { maxRequests: 15, windowMs: 15 * 60 * 1000 },
  "volt-action": { maxRequests: 40, windowMs: 15 * 60 * 1000 },
  "volt-chat": { maxRequests: 30, windowMs: 15 * 60 * 1000 },
  "scoring-award": { maxRequests: 60, windowMs: 15 * 60 * 1000 },
  "parent-weekly-report": { maxRequests: 20, windowMs: 15 * 60 * 1000 },
};

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  check(bucket: string, clientKey: string, nowMs = Date.now()): RateLimitResult {
    const rule = AUTH_RATE_LIMITS[bucket] ?? { maxRequests: 30, windowMs: 15 * 60 * 1000 };
    const composite = `${bucket}:${clientKey}`;
    const cutoff = nowMs - rule.windowMs;
    const recent = (this.buckets.get(composite) ?? []).filter((ts) => ts > cutoff);

    if (recent.length >= rule.maxRequests) {
      const oldest = recent[0] ?? nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + rule.windowMs - nowMs) / 1000));
      this.buckets.set(composite, recent);
      return { allowed: false, retryAfterSeconds };
    }

    recent.push(nowMs);
    this.buckets.set(composite, recent);

    // Opportunistic cleanup to keep memory bounded on free-tier hosts
    if (this.buckets.size > 5000) {
      for (const [key, list] of this.buckets.entries()) {
        if (list.length === 0 || list[list.length - 1] <= cutoff) {
          this.buckets.delete(key);
        }
      }
    }

    return { allowed: true, retryAfterSeconds: 0 };
  }
}
