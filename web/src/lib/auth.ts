/**
 * Sign-in, using the same Supabase project Vantage uses.
 *
 * Two things that look like secrets here and are not: the project URL and the
 * anon key. The anon key is designed to be public — it identifies the project
 * and nothing more, and every real permission decision is made server-side
 * against the caller's own token. That is why these two, and only these two,
 * are allowed a `VITE_` prefix.
 *
 * Nothing else may ever carry that prefix. The database URL, the broker
 * credentials and the report token are server-side only; `VITE_` would bundle
 * them into JavaScript anyone can read.
 *
 * The signed-in session proves who you are. It does not prove you are allowed
 * here — the server compares your user id against OWNER_USER_ID on every
 * request. Signing in as somebody else gets you a valid session and a 401.
 */

import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Trimmed, and the URL's trailing slash removed.
 *
 * Both are classic silent failures: an environment variable pasted with a
 * trailing newline produces "Invalid API key" with nothing on screen to
 * suggest whitespace, and `https://x.supabase.co/` builds request URLs with a
 * double slash.
 */
const clean = (value: string | undefined): string | undefined => value?.trim() || undefined;

const url = clean(import.meta.env['VITE_SUPABASE_URL'] as string | undefined)?.replace(/\/+$/, '');
const anonKey = clean(import.meta.env['VITE_SUPABASE_ANON_KEY'] as string | undefined);

/**
 * Auth is configured only when both are present.
 *
 * When they are absent the app is running against the local dev API, which has
 * its own explicit bypass, so there is nothing to sign in to. This is a
 * build-time constant rather than a runtime check: a deployed build always has
 * them, and a local one never does.
 */
export const authConfigured = Boolean(url && anonKey);

let client: SupabaseClient | undefined;

export function supabase(): SupabaseClient {
  if (!authConfigured) {
    throw new Error('Supabase is not configured in this build');
  }
  client ??= createClient(url!, anonKey!, {
    auth: { persistSession: true, autoRefreshToken: true },
  });
  return client;
}

export async function currentSession(): Promise<Session | null> {
  if (!authConfigured) return null;
  const { data } = await supabase().auth.getSession();
  return data.session;
}

export function onAuthChange(handler: (session: Session | null) => void): () => void {
  if (!authConfigured) return () => undefined;
  const { data } = supabase().auth.onAuthStateChange((_event, session) => handler(session));
  return () => data.subscription.unsubscribe();
}

export async function signIn(email: string, password: string): Promise<void> {
  const { error } = await supabase().auth.signInWithPassword({ email, password });
  if (!error) return;

  // "Invalid API key" is a configuration problem, not a wrong password, and
  // saying so saves an hour of retyping credentials that were always correct.
  if (/invalid api key/i.test(error.message)) {
    throw new Error(
      'Invalid API key — the sign-in key does not match the project. Check ' +
        'VITE_SUPABASE_ANON_KEY is the anon/publishable key for ' +
        `${url ?? 'this project'}, with no stray whitespace, then redeploy ` +
        '(it is read at build time).',
    );
  }

  throw new Error(error.message);
}

/**
 * Sign in the way Vantage offers: Google or Apple, on the same account.
 *
 * Trades and Vantage share one Supabase project, so this is the same account
 * whichever app it starts from: same user id, same owner check on the server.
 * Supabase sends the browser to the provider and back to this page, where the
 * client picks the session up from the address. The page's own address must
 * be in the project's allowed redirect URLs, or Supabase sends the browser to
 * the project's main site (Vantage) instead; docs/DEPLOY.md says how.
 *
 * An account created this way is a Vantage account. Vantage asks any account
 * that has only ever signed in with Google or Apple to accept its Terms on
 * first visit, so starting here skips nothing it requires.
 */
export type Provider = 'google' | 'apple';

export async function signInWith(provider: Provider): Promise<void> {
  const { error } = await supabase().auth.signInWithOAuth({
    provider,
    options: {
      redirectTo: window.location.origin,
      // Google otherwise signs straight into whichever account the browser
      // last used, which is the wrong one surprisingly often.
      ...(provider === 'google' ? { queryParams: { prompt: 'select_account' } } : {}),
    },
  });
  if (error) throw new Error(error.message);
}

/**
 * A sign-in that failed at the provider comes back with the reason in the
 * address. Read it once, then clear it so a reload does not show it again.
 */
export function takeReturnedAuthError(): string | null {
  try {
    const params = new URLSearchParams(window.location.hash.replace(/^#/, '') || window.location.search);
    const message = params.get('error_description') ?? params.get('error');
    if (!message) return null;
    window.history.replaceState(null, '', window.location.pathname);
    return message.replace(/\+/g, ' ');
  } catch {
    return null;
  }
}

/** The signed-in account's email, for saying which account the server refused. */
export async function signedInEmail(): Promise<string | null> {
  const session = await currentSession();
  return session?.user.email ?? null;
}

export async function signOut(): Promise<void> {
  if (!authConfigured) return;
  await supabase().auth.signOut();
}

/**
 * The bearer token for API calls, or undefined when running locally.
 *
 * Read fresh on every request rather than cached: the client refreshes tokens
 * in the background, and a cached one goes stale mid-session and produces a
 * 401 that looks like a permissions problem.
 */
export async function accessToken(): Promise<string | undefined> {
  const session = await currentSession();
  return session?.access_token;
}
