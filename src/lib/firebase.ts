import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export const CALENDAR_SCOPES = ['https://www.googleapis.com/auth/calendar.events.owned'];

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);

// Keep primary sign-in minimal (no Calendar scope here) so Workspace/university accounts
// never get blocked by third-party Calendar consent during normal Drive login.
export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

// Keep Google Workspace OAuth access tokens strictly in memory (never localStorage/sessionStorage).
let cachedCalendarAccessToken: string | null = null;
const tokenListeners = new Set<(connected: boolean) => void>();

function notifyTokenListeners() {
  const connected = cachedCalendarAccessToken !== null;
  for (const listener of tokenListeners) listener(connected);
}

onAuthStateChanged(auth, (user) => {
  if (!user) {
    cachedCalendarAccessToken = null;
    notifyTokenListeners();
  }
});

export function formatAuthError(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';

  if (code === 'auth/popup-blocked') {
    return 'Sign-in popup was blocked by your browser. Please allow pop-ups for this site and try again.';
  }
  if (code === 'auth/popup-closed-by-user') {
    return 'Sign-in popup was closed before finishing. Please try again.';
  }
  if (code === 'auth/cancelled-popup-request') {
    return 'Another sign-in window is already open. Please finish or close it and try again.';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'This domain is not yet authorized in Firebase Authentication. Open the app from the official preview URL.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error while signing in. Please check your connection and try again.';
  }
  return err instanceof Error ? err.message : 'Sign-in cancelled or failed.';
}

export const signInWithGoogle = async () => {
  const result = await signInWithPopup(auth, googleAuthProvider);
  return result;
};

/**
 * Explicitly connect or refresh Google Calendar permission using incremental consent.
 */
export const connectGoogleCalendar = async (): Promise<string> => {
  const calendarProvider = new GoogleAuthProvider();
  for (const scope of CALENDAR_SCOPES) {
    calendarProvider.addScope(scope);
  }
  if (auth.currentUser?.email) {
    calendarProvider.setCustomParameters({ login_hint: auth.currentUser.email });
  }
  const result = await signInWithPopup(auth, calendarProvider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (!credential?.accessToken) {
    throw new Error('Could not obtain Google Calendar access. Please try signing in again.');
  }
  cachedCalendarAccessToken = credential.accessToken;
  notifyTokenListeners();
  return credential.accessToken;
};

export const getCalendarAccessToken = (): string | null => cachedCalendarAccessToken;

export const clearCalendarAccessToken = () => {
  cachedCalendarAccessToken = null;
  notifyTokenListeners();
};

export const subscribeCalendarConnection = (listener: (connected: boolean) => void) => {
  tokenListeners.add(listener);
  listener(cachedCalendarAccessToken !== null);
  return () => {
    tokenListeners.delete(listener);
  };
};

export const logOut = async () => {
  cachedCalendarAccessToken = null;
  notifyTokenListeners();
  await signOut(auth);
};

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Please sign in to continue.');
  }
  const token = await user.getIdToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(input, { ...init, headers });
}
