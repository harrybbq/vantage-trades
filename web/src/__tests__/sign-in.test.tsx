/**
 * Signing in with your Vantage account.
 *
 * The same ways Vantage offers: Google, Apple, or email and password. A
 * provider that refuses says why, and the screen never claims who the owner is.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as auth from '../lib/auth';
import { SignIn } from '../components/SignIn';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('the sign-in screen', () => {
  it('offers Google and Apple, the way Vantage does, before email', async () => {
    const go = vi.spyOn(auth, 'signInWith').mockResolvedValue();
    render(<SignIn />);
    const buttons = screen.getAllByRole('button').map((b) => b.textContent);
    expect(buttons.slice(0, 2)).toEqual(['Continue with Google', 'Continue with Apple']);

    await userEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));
    expect(go).toHaveBeenCalledWith('google');
    // The page is on its way to the provider: a second press does nothing.
    expect((screen.getByRole('button', { name: 'Continue with Apple' }) as HTMLButtonElement).disabled).toBe(true);

    cleanup();
    render(<SignIn />);
    await userEvent.click(screen.getByRole('button', { name: 'Continue with Apple' }));
    expect(go).toHaveBeenLastCalledWith('apple');
  });

  it('says why when the provider sends you back without signing in, once', () => {
    window.history.replaceState(null, '', '/#error=access_denied&error_description=The+user+cancelled+the+sign-in');
    render(<SignIn />);
    expect(screen.getByText('Sign-in did not finish: The user cancelled the sign-in')).toBeTruthy();
    // Cleared, so a reload does not show it again.
    expect(window.location.hash).toBe('');
  });

  it('shows the reason if a provider cannot be started, and lets you try again', async () => {
    vi.spyOn(auth, 'signInWith').mockRejectedValue(new Error('Unsupported provider: provider is not enabled'));
    render(<SignIn />);
    await userEvent.click(screen.getByRole('button', { name: 'Continue with Apple' }));
    expect(await screen.findByText('Unsupported provider: provider is not enabled')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Continue with Apple' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('never names the owner', () => {
    render(<SignIn />);
    expect(document.body.textContent).toMatch(/Only the owner's account can open this panel/);
    expect(document.body.textContent).not.toMatch(/@/);
  });
});
