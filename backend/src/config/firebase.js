import admin from "firebase-admin";

/**
 * Firebase Admin (push notifications), configured only from environment variables:
 *   - FIREBASE_SERVICE_ACCOUNT: the whole service-account JSON (raw, or base64-encoded), or
 *   - FIREBASE_PROJECT_ID + FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY.
 * If neither is set (or the value is invalid), the server still starts and push is disabled.
 */
const readCredentials = () => {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT?.trim();
  if (raw) {
    const json = raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
    return JSON.parse(json);
  }
  const { FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY } = process.env;
  if (FIREBASE_PROJECT_ID && FIREBASE_CLIENT_EMAIL && FIREBASE_PRIVATE_KEY) {
    return {
      projectId: FIREBASE_PROJECT_ID,
      clientEmail: FIREBASE_CLIENT_EMAIL,
      privateKey: FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
    };
  }
  return null;
};

export let firebaseEnabled = false;

try {
  const credentials = readCredentials();
  if (credentials) {
    admin.initializeApp({ credential: admin.credential.cert(credentials) });
    firebaseEnabled = true;
  } else {
    console.warn("Warning: Firebase env vars not set; push notifications are disabled.");
  }
} catch (error) {
  console.warn(`Warning: Firebase credentials invalid (${error.message}); push notifications are disabled.`);
}

export default admin;
