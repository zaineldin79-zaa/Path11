# PATH Auth Broker (Free Spark-Compatible Dual Auth)

A tiny, stateless Node.js/TypeScript HTTPS service that lets PATH keep **original username + password login (optional recovery email, zero fake emails)** alongside **Firebase Google Sign-In** while keeping the Firebase project on the **free Spark plan** (no Blaze billing required).

## Endpoints

- `GET /health`
- `GET /auth/check-username?username=...`
- `POST /auth/register` — validates username (`^[a-zA-Z0-9]{3,24}$`), password (`8..128`), optional `recoveryEmail`; hashes with `scrypt` (`keylen=64`, random 16-byte salt); atomically reserves `/usernames/{lower}` and writes server-only `/authCredentials/{uid}`; returns a Firebase Custom Token.
- `POST /auth/login` — verifies `scrypt` hash with `timingSafeEqual` (dummy check when missing); returns a Firebase Custom Token.
- `POST /auth/set-password` — requires verified `Authorization: Bearer <Firebase ID Token>`; lets a Google user add a username + password without silent email merging.
- `POST /auth/forgot-password` — sends a 30-minute single-use SHA-256 hashed reset link via Resend (only if a `recoveryEmail` is set). Always returns generic `200`.
- `POST /auth/reset-password` — validates token expiry/unused state and rotates the `scrypt` password hash.

## Deploy on a Free HTTPS Host (Render Free, Koyeb, Fly.io)

1. Point the service root directory to `auth-broker/`.
2. Build command: `npm install && npm run build`
3. Start command: `npm start`
4. Set environment variables (never commit real secrets):
   - `FIREBASE_SERVICE_ACCOUNT_JSON` — service account JSON for Firebase project `gen-lang-client-0916526986`
   - `FIRESTORE_DATABASE_ID` — `ai-studio-android-path10-c9ce8a4e-c7d5-4125-9e19-4d1eff160499`
   - `CORS_ALLOWED_ORIGINS` — comma-separated allowlist (optional for mobile clients)
   - `RESEND_API_KEY`, `EMAIL_FROM`, `PASSWORD_RESET_URL_BASE` — optional, for password-reset emails
5. Pass the deployed HTTPS URL to the Android build via Gradle property:
   `-PPATH_AUTH_BROKER_BASE=https://your-broker-host.example`

## Honest Free-Tier Limitations

- Free HTTPS hosts may sleep after inactivity (cold-start latency ~10–30s on the first login).
- In-memory rate limiting resets on process restart (for multi-instance production, back rate limits with Firestore or Redis).
- Password-reset email delivery requires a free Resend API key & verified sender domain.
