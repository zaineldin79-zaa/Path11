import { cert, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { createBrokerServer } from "./broker.js";
import { FirestoreAuthBrokerStore } from "./store.js";

const serviceAccountRaw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
if (!serviceAccountRaw) {
  throw new Error("Missing FIREBASE_SERVICE_ACCOUNT_JSON environment variable.");
}
const databaseId =
  process.env.FIRESTORE_DATABASE_ID?.trim() ||
  "ai-studio-android-path10-c9ce8a4e-c7d5-4125-9e19-4d1eff160499";
const port = Number.parseInt(process.env.PORT ?? "8080", 10);

const app = initializeApp({
  credential: cert(JSON.parse(serviceAccountRaw)),
});
const auth = getAuth(app);
const db = getFirestore(app, databaseId);
const store = new FirestoreAuthBrokerStore(db);

async function sendResetEmailViaResend(params: {
  to: string;
  username: string;
  resetUrl: string;
}): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  if (!apiKey || !from) return false;
  const resp = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [params.to],
      subject: "Reset your PATH password",
      text: `Hi ${params.username},\n\nReset your PATH password using this link (valid for 30 minutes):\n${params.resetUrl}\n\nIf you did not request this, you can safely ignore this email.`,
    }),
  });
  return resp.ok;
}

const allowedOrigins = (process.env.CORS_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const diagnosticToken = process.env.DIAGNOSTIC_TOKEN?.trim() || "";

const server = createBrokerServer({
  store,
  createCustomToken: (uid) => auth.createCustomToken(uid),
  verifyIdToken: async (idToken) => {
    const decoded = await auth.verifyIdToken(idToken);
    return {
      uid: decoded.uid,
      email: decoded.email,
      signInProvider: decoded.firebase?.sign_in_provider,
    };
  },
  sendResetEmail:
    process.env.RESEND_API_KEY && process.env.EMAIL_FROM ? sendResetEmailViaResend : undefined,
  allowedOrigins,
  resetUrlBase: process.env.PASSWORD_RESET_URL_BASE?.trim() || undefined,
  diagnostic:
    diagnosticToken.length >= 24
      ? {
          token: diagnosticToken,
          databaseId,
          firebaseAdminInitialized: Boolean(app && auth),
          probeFirestore: () => store.probeConnectivity(),
        }
      : undefined,
});

server.listen(port, "0.0.0.0", () => {
  console.log(`PATH Auth Broker listening on :${port} (db: ${databaseId})`);
});
