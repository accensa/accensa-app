// @vitest-environment jsdom
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MerchantSubscriptionsPage from './page';

const fetchMock = vi.fn();

function sessionResponse(merchantId?: string) {
  return {
    ok: true,
    json: async () => (merchantId ? { role: 'admin', merchantId } : { role: 'admin' }),
  };
}

describe('MerchantSubscriptionsPage session handling', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the not-signed-in state when the session has no merchant id', async () => {
    fetchMock.mockResolvedValueOnce(sessionResponse());

    render(<MerchantSubscriptionsPage />);

    expect(
      await screen.findByText(/You are not signed in\. Sign in to manage subscription plans\./),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create plan' })).not.toBeInTheDocument();
  });

  it('creates a plan under the merchant id from the session', async () => {
    fetchMock.mockResolvedValueOnce(sessionResponse('GMERCHANT123'));

    render(<MerchantSubscriptionsPage />);

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Create plan' })).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByLabelText('Plan name'), { target: { value: 'Pro' } });
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Asset'), { target: { value: 'USDC' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create plan' }));

    expect(await screen.findByText('Pro')).toBeInTheDocument();
    expect(screen.queryByText('No plans yet.')).not.toBeInTheDocument();
  });
});
