// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';

/**
 * The pairing opt-in on an incoming Nearby BookDrop request. Every account can
 * pair a cert-verified sender; a cert-less one (spoofable fingerprint) is never
 * offered the opt-in.
 */

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, o?: Record<string, unknown>) =>
    s.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(o?.[k] ?? '')),
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { osPlatform: 'macos' } }),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: { top: 0, bottom: 0, left: 0, right: 0 } }),
}));

import ReceiveRequestDialog from '@/components/localsend/ReceiveRequestDialog';
import en from '../../../../public/locales/en/translation.json';

const request = {
  sessionId: 's1',
  sender: {
    alias: 'Kalponik',
    deviceModel: 'macOS',
    deviceType: 'desktop',
    fingerprint: 'fp',
    certVerified: true,
  },
  files: [
    { id: 'f1', fileName: 'Moby-Dick.epub', size: 1_550_000, fileType: 'epub', preview: null },
  ],
};

const renderDialog = (certVerified = true) =>
  render(
    <ReceiveRequestDialog
      request={{ ...request, sender: { ...request.sender, certVerified } } as never}
      onAccept={vi.fn()}
      onDecline={vi.fn()}
    />,
  );

afterEach(cleanup);

describe('ReceiveRequestDialog pairing opt-in', () => {
  it('offers a single opt-in, with no separate "accept once" choice', () => {
    renderDialog();
    expect(screen.getByText('Always accept from Kalponik')).toBeTruthy();
    expect(screen.queryByText('Accept once')).toBeNull();
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
  });

  it('offers the opt-in to every account, with no Premium badge', () => {
    renderDialog();
    expect(screen.queryByText('Premium')).toBeNull();
    const box = document.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
    expect(box).not.toBeNull();
    expect(box!.disabled).toBe(false);
    expect(box!.checked).toBe(false);
  });

  it('hides the opt-in for a cert-less sender', () => {
    renderDialog(false);
    expect(screen.queryByText('Always accept from Kalponik')).toBeNull();
    expect(document.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it('passes the book count to the title so i18next can pluralise it', () => {
    renderDialog();
    // The mock translator only interpolates, so this proves `count` reaches
    // the key; the plural forms themselves are asserted below.
    expect(screen.getByText('Kalponik wants to send you 1 book(s)')).toBeTruthy();
    // The total size used to be repeated here even though every row shows one.
    expect(screen.queryByText(/1 book\(s\), /)).toBeNull();
  });

  it('ships English plural forms for the title, or it renders as "1 book(s)"', () => {
    const key = '{{alias}} wants to send you {{count}} book(s)';
    expect(en[`${key}_one` as keyof typeof en]).toBe('{{alias}} wants to send you {{count}} book');
    expect(en[`${key}_other` as keyof typeof en]).toBe(
      '{{alias}} wants to send you {{count}} books',
    );
  });
});
