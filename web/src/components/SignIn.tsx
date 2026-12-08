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
          <button type="button" className="btn-provider" onClick={() => void withProvider('google')} disabled={busy}>
            Continue with Google
          </button>
          <button type="button" className="btn-provider" onClick={() => void withProvider('apple')} disabled={busy}>
            Continue with Apple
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
