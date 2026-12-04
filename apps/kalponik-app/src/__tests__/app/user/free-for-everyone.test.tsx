// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AccountActions from '@/app/user/components/AccountActions';
import UserInfo from '@/app/user/components/UserInfo';

/**
 * Kalponik has one version, free, with every feature, and no payment code. The
 * account page shows no plans, upgrade prompts or subscription controls on any
 * build, self-hosted flag or not.
 */

// The old AccountActions read the platform for in-app purchases.
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: {} }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

beforeEach(() => {
  // A build without the self-hosted flag: it used to offer Readest's plans.
  vi.stubEnv('SELF_HOSTED', '');
  vi.stubEnv('NEXT_PUBLIC_SELF_HOSTED', '');
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('account page without plans', () => {
  it('has no subscription or purchase controls', () => {
    render(
      <AccountActions
        userEmail='reader@example.test'
        onLogout={vi.fn()}
        onResetPassword={vi.fn()}
        onUpdateEmail={vi.fn()}
        onConfirmDelete={vi.fn()}
        onConfirmDeleteAllBooks={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Manage Subscription' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Restore Purchase' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Delete Account' }));
    const dialog = screen.getByText('Delete Your Account?').parentElement!;
    expect(dialog.textContent).toContain('reader@example.test');
    expect(dialog.textContent).not.toContain('This account has a paid plan or purchases.');
  });

  it('shows no plan badge on the profile', () => {
    render(<UserInfo userFullName='Reader' userEmail='reader@example.test' />);
    expect(screen.queryByText('Free Plan')).toBeNull();
    expect(document.querySelector('.rounded-full')).toBeNull();
  });
});
