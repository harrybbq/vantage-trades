import { useEffect, useState } from 'react';
import { signIn, signInWith, takeReturnedAuthError, type Provider } from '../lib/auth';
import { Mark } from './Mark';

/**
 * Sign in with the same account you use for Vantage, the same ways Vantage
 * offers: Google, Apple, or email and password.
 *
 * Deliberately says nothing about who the owner is. Signing in successfully
 * as anyone else produces a valid session and then a 401 from the API, which
 * is the correct outcome — the server decides, not this screen.
 */
/**
 * The providers' own marks, the same artwork Vantage's sign-in uses, so the
 * two screens look alike. Google's G keeps its four colours on a white
 * button; Apple's logo takes the button's text colour, on black or white as
 * Apple's guidelines allow.
 */
function GoogleGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.79 2.72v2.26h2.9c1.7-1.56 2.69-3.86 2.69-6.62Z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.81 5.96-2.18l-2.9-2.26c-.8.54-1.83.86-3.06.86-2.35 0-4.34-1.58-5.05-3.71H.96v2.33A9 9 0 0 0 9 18Z" />
      <path fill="#FBBC05" d="M3.95 10.71A5.41 5.41 0 0 1 3.66 9c0-.6.1-1.17.29-1.71V4.96H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.04l2.99-2.33Z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.51.45 3.44 1.35l2.58-2.58A8.94 8.94 0 0 0 9 0 9 9 0 0 0 .96 4.96l2.99 2.33C4.66 5.16 6.65 3.58 9 3.58Z" />
    </svg>
  );
}

function AppleGlyph() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M14.04 9.56c-.02-2.04 1.67-3.02 1.74-3.07-.95-1.39-2.42-1.58-2.95-1.6-1.26-.13-2.45.74-3.09.74-.65 0-1.63-.72-2.68-.7-1.38.02-2.65.8-3.36 2.04-1.43 2.48-.37 6.15 1.03 8.16.68.98 1.5 2.09 2.56 2.05 1.03-.04 1.42-.66 2.66-.66 1.24 0 1.59.66 2.68.64 1.11-.02 1.81-1 2.49-1.98.78-1.14 1.11-2.24 1.13-2.3-.02-.01-2.18-.83-2.21-3.32ZM12.05 3.7c.56-.69.95-1.64.84-2.59-.81.03-1.81.54-2.4 1.22-.52.6-.99 1.57-.87 2.49.91.07 1.85-.46 2.43-1.12Z" />
    </svg>
  );
}

export function SignIn() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A provider that refused sends the reason back in the address.
  useEffect(() => {
    const returned = takeReturnedAuthError();
    if (returned) setError(`Sign-in did not finish: ${returned}`);
  }, []);

  const withProvider = async (provider: Provider) => {
    setBusy(true);
    setError(null);
    try {
      // Leaves the page; the session arrives when the provider sends it back.
      await signInWith(provider);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'could not start sign-in');
      setBusy(false);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await signIn(email.trim(), password);
      // No navigation: the auth listener swaps this screen out.
    } catch (e) {
      setError(e instanceof Error ? e.message : 'could not sign in');
      setBusy(false);
    }
  };

  return (
    <div className="signin-page">
      <form className="signin-card" onSubmit={(e) => void submit(e)}>
        <div className="signin-head">
          <Mark size={56} />
          <span className="label">Digital factory</span>
          <h1>Vantage: Trades</h1>
          <p className="hint">Sign in with your Vantage account, the same way you sign in to Vantage.</p>
        </div>

        {error && (
          <div className="banner-error">
            <span>{error}</span>
          </div>
        )}

        <div className="signin-providers" role="group" aria-label="Sign in with your Vantage account">
          <button type="button" className="btn-provider btn-google" onClick={() => void withProvider('google')} disabled={busy}>
            <GoogleGlyph />
            <span>Continue with Google</span>
          </button>
          <button type="button" className="btn-provider btn-apple" onClick={() => void withProvider('apple')} disabled={busy}>
            <AppleGlyph />
            <span>Continue with Apple</span>
          </button>
        </div>

        <div className="signin-or" aria-hidden="true">
          <span>or with email</span>
        </div>

        <label className="field">
          <span className="label">Email</span>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="username"
            required
          />
        </label>

        <label className="field">
          <span className="label">Password</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
          />
        </label>

        <button className="btn-primary" type="submit" disabled={busy || !email || !password}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>

        <p className="hint">
          Only the owner's account can open this panel. It can move capital between agents and sell
          positions, so access is checked on the server for every request.
        </p>
      </form>
    </div>
  );
}
