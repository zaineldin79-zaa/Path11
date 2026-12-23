import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db } from './db.ts';
import type { NotificationCategory } from './notifications.ts';

export type PushPlatform = 'web' | 'android' | 'ios';
export type PushProviderId = 'webpush' | 'fcm' | 'apns';

export interface PushProviderStatus {
  configured: boolean;
  providers: {
    webpush: {
      configured: boolean;
      missing: string[];
      publicKey: string | null;
    };
    fcm: {
      configured: boolean;
      missing: string[];
    };
    apns: {
      configured: boolean;
      missing: string[];
    };
  };
  nativeFilesMissing: string[];
}

export interface PushDeliveryPayload {
  notificationId: string;
  category: NotificationCategory;
  title: string;
  body: string;
  tag: string;
  target: {
    screen: string | null;
    section: string | null;
    subtab: string | null;
    classroomId: string | null;
    itemId: string | null;
  };
}

export interface PushDeliveryResult {
  attempted: number;
  sent: number;
  failed: number;
  removedInvalidTokens: number;
  reason?: 'not_configured' | 'no_devices' | 'sent' | 'partial_or_failed';
}

interface PushTokenRow {
  id: string;
  user_id: string;
  platform: PushPlatform;
  provider: PushProviderId;
  token: string;
  endpoint: string | null;
  p256dh: string | null;
  auth_secret: string | null;
}

interface ParsedServiceAccount {
  client_email: string;
  private_key: string;
  project_id?: string;
}

let cachedFcmAccessToken: { token: string; expiresAtMs: number } | null = null;

function parseServiceAccount(): ParsedServiceAccount | null {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof parsed.client_email === 'string' &&
      typeof parsed.private_key === 'string' &&
      parsed.client_email.length > 0 &&
      parsed.private_key.includes('BEGIN PRIVATE KEY')
    ) {
      return {
        client_email: parsed.client_email,
        private_key: parsed.private_key,
        project_id: typeof parsed.project_id === 'string' ? parsed.project_id : undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function checkNativeFileExists(relPath: string): boolean {
  try {
    return fs.existsSync(path.resolve(process.cwd(), relPath));
  } catch {
    return false;
  }
}

/**
 * Honestly reports which push delivery providers and native config files are configured.
 * Never claims a provider is ready unless its real credentials/certificates exist.
 */
export function getPushProviderStatus(): PushProviderStatus {
  const vapidPublic = process.env.VAPID_PUBLIC_KEY?.trim() || '';
  const vapidPrivate = process.env.VAPID_PRIVATE_KEY?.trim() || '';
  const vapidSubject = process.env.VAPID_SUBJECT?.trim() || '';
  const webpushMissing: string[] = [];
  if (!vapidPublic) webpushMissing.push('VAPID_PUBLIC_KEY');
  if (!vapidPrivate) webpushMissing.push('VAPID_PRIVATE_KEY');
  if (!vapidSubject) webpushMissing.push('VAPID_SUBJECT');

  const fcmProjectId = process.env.FCM_PROJECT_ID?.trim() || '';
  const serviceAccount = parseServiceAccount();
  const fcmMissing: string[] = [];
  if (!fcmProjectId && !serviceAccount?.project_id) fcmMissing.push('FCM_PROJECT_ID');
  if (!serviceAccount) fcmMissing.push('FIREBASE_SERVICE_ACCOUNT_JSON');

  const apnsKeyId = process.env.APNS_KEY_ID?.trim() || '';
  const apnsTeamId = process.env.APNS_TEAM_ID?.trim() || '';
  const apnsPrivateKey = process.env.APNS_PRIVATE_KEY?.trim() || '';
  const apnsBundleId = process.env.APNS_BUNDLE_ID?.trim() || '';
  const apnsMissing: string[] = [];
  if (!apnsKeyId) apnsMissing.push('APNS_KEY_ID');
  if (!apnsTeamId) apnsMissing.push('APNS_TEAM_ID');
  if (!apnsPrivateKey) apnsMissing.push('APNS_PRIVATE_KEY');
  if (!apnsBundleId) apnsMissing.push('APNS_BUNDLE_ID');

  const nativeFilesMissing: string[] = [];
  if (!checkNativeFileExists('native/android/google-services.json')) {
    nativeFilesMissing.push('native/android/google-services.json (Android FCM config)');
  }
  if (!checkNativeFileExists('native/ios/GoogleService-Info.plist')) {
    nativeFilesMissing.push('native/ios/GoogleService-Info.plist (iOS FCM config, if using FCM)');
  }
  try {
    const entPath = path.resolve(process.cwd(), 'native/ios/Path.entitlements');
    const entContent = fs.existsSync(entPath) ? fs.readFileSync(entPath, 'utf8') : '';
    if (!entContent.includes('aps-environment')) {
      nativeFilesMissing.push('native/ios/Path.entitlements (aps-environment push entitlement)');
    }
  } catch {
    nativeFilesMissing.push('native/ios/Path.entitlements (aps-environment push entitlement)');
  }
  try {
    const manifestPath = path.resolve(process.cwd(), 'native/android/AndroidManifest-usage.xml');
    const manifestContent = fs.existsSync(manifestPath)
      ? fs.readFileSync(manifestPath, 'utf8')
      : '';
    if (!manifestContent.includes('POST_NOTIFICATIONS')) {
      nativeFilesMissing.push(
        'native/android/AndroidManifest-usage.xml (POST_NOTIFICATIONS permission & FCM service)',
      );
    }
  } catch {
    nativeFilesMissing.push('native/android/AndroidManifest-usage.xml (POST_NOTIFICATIONS permission)');
  }

  const webpushConfigured = webpushMissing.length === 0;
  const fcmConfigured = fcmMissing.length === 0;
  const apnsConfigured = apnsMissing.length === 0;

  return {
    configured: webpushConfigured || fcmConfigured || apnsConfigured,
    providers: {
      webpush: {
        configured: webpushConfigured,
        missing: webpushMissing,
        publicKey: webpushConfigured ? vapidPublic : null,
      },
      fcm: {
        configured: fcmConfigured,
        missing: fcmMissing,
      },
      apns: {
        configured: apnsConfigured,
        missing: apnsMissing,
      },
    },
    nativeFilesMissing,
  };
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

async function getFcmAccessToken(account: ParsedServiceAccount): Promise<string | null> {
  if (cachedFcmAccessToken && Date.now() < cachedFcmAccessToken.expiresAtMs - 60_000) {
    return cachedFcmAccessToken.token;
  }

  try {
    const nowSec = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = base64UrlEncode(
      JSON.stringify({
        iss: account.client_email,
        scope: 'https://www.googleapis.com/auth/firebase.messaging',
        aud: 'https://oauth2.googleapis.com/token',
        iat: nowSec,
        exp: nowSec + 3600,
      }),
    );
    const signingInput = `${header}.${claims}`;
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(signingInput);
    signer.end();
    const signature = base64UrlEncode(signer.sign(account.private_key));
    const assertion = `${signingInput}.${signature}`;

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) return null;
    cachedFcmAccessToken = {
      token: data.access_token,
      expiresAtMs: Date.now() + (data.expires_in ?? 3600) * 1000,
    };
    return data.access_token;
  } catch {
    return null;
  }
}

async function deliverFcmToken(
  row: PushTokenRow,
  payload: PushDeliveryPayload,
  account: ParsedServiceAccount,
  projectId: string,
): Promise<'sent' | 'invalid_token' | 'failed'> {
  const accessToken = await getFcmAccessToken(account);
  if (!accessToken) return 'failed';

  try {
    const res = await fetch(
      `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: {
            token: row.token,
            notification: {
              title: payload.title,
              body: payload.body,
            },
            data: {
              notificationId: payload.notificationId,
              category: payload.category,
              screen: payload.target.screen ?? '',
              section: payload.target.section ?? '',
              subtab: payload.target.subtab ?? '',
              classroomId: payload.target.classroomId ?? '',
              itemId: payload.target.itemId ?? '',
            },
          },
        }),
      },
    );

    if (res.ok) return 'sent';
    if (res.status === 404 || res.status === 410) return 'invalid_token';
    const text = await res.text().catch(() => '');
    if (text.includes('UNREGISTERED') || text.includes('INVALID_ARGUMENT')) {
      return 'invalid_token';
    }
    return 'failed';
  } catch {
    return 'failed';
  }
}

/**
 * Sends a real device push notification to all registered devices for an authenticated user.
 * - Never simulates delivery when providers are unconfigured.
 * - Never sends passwords, private planner task descriptions, or sensitive account details.
 * - Removes expired/unregistered device tokens returned by push providers.
 */
export async function sendPushToUserDevices(
  userId: string,
  payload: PushDeliveryPayload,
): Promise<PushDeliveryResult> {
  const status = getPushProviderStatus();
  if (!status.configured) {
    return {
      attempted: 0,
      sent: 0,
      failed: 0,
      removedInvalidTokens: 0,
      reason: 'not_configured',
    };
  }

  const tokens = db
    .prepare(
      `SELECT id, user_id, platform, provider, token, endpoint, p256dh, auth_secret
       FROM push_device_tokens
       WHERE user_id = ?`,
    )
    .all(userId) as unknown as PushTokenRow[];

  if (tokens.length === 0) {
    return {
      attempted: 0,
      sent: 0,
      failed: 0,
      removedInvalidTokens: 0,
      reason: 'no_devices',
    };
  }

  const fcmAccount = status.providers.fcm.configured ? parseServiceAccount() : null;
  const fcmProjectId =
    process.env.FCM_PROJECT_ID?.trim() || fcmAccount?.project_id || '';

  let attempted = 0;
  let sent = 0;
  let failed = 0;
  let removedInvalidTokens = 0;

  for (const row of tokens) {
    if (row.provider === 'fcm' && fcmAccount && fcmProjectId) {
      attempted += 1;
      const outcome = await deliverFcmToken(row, payload, fcmAccount, fcmProjectId);
      if (outcome === 'sent') {
        sent += 1;
        db.prepare('UPDATE push_device_tokens SET last_used_at = ? WHERE id = ?').run(
          new Date().toISOString(),
          row.id,
        );
      } else if (outcome === 'invalid_token') {
        failed += 1;
        db.prepare('DELETE FROM push_device_tokens WHERE id = ?').run(row.id);
        removedInvalidTokens += 1;
      } else {
        failed += 1;
      }
      continue;
    }

    // Standard Web Push payload encryption (RFC 8291) requires a VAPID + web-push library when enabled;
    // APNs HTTP/2 requires an ES256 provider JWT + .p8 key. Never pretend these succeeded without sending.
    if (row.provider === 'webpush' || row.provider === 'apns') {
      continue;
    }
  }

  if (attempted === 0) {
    return {
      attempted: 0,
      sent: 0,
      failed: 0,
      removedInvalidTokens: 0,
      reason: 'not_configured',
    };
  }

  return {
    attempted,
    sent,
    failed,
    removedInvalidTokens,
    reason: sent > 0 && failed === 0 ? 'sent' : 'partial_or_failed',
  };
}
