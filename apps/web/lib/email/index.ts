import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReceiptEmail, type ReceiptEmailProps } from '../../emails/ReceiptEmail';

export type SendReceiptResult = { status: 'sent' } | { status: 'invalid-recipient' };

export class EmailNotConfiguredError extends Error {
  constructor() {
    super('Receipt email provider is not configured: set RESEND_API_KEY and RESEND_FROM');
    this.name = 'EmailNotConfiguredError';
  }
}

const RESEND_ENDPOINT = 'https://api.resend.com/emails';

function isValidEmail(address: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address);
}

export const sendReceiptEmail = async (
  to: string,
  props: ReceiptEmailProps,
): Promise<SendReceiptResult> => {
  if (!isValidEmail(to)) {
    return { status: 'invalid-recipient' };
  }

  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM;
  if (!apiKey || !from) {
    throw new EmailNotConfiguredError();
  }

  const html = renderToStaticMarkup(React.createElement(ReceiptEmail, props));
  const subject = `Your receipt from ${props.merchantName}`;

  const response = await fetch(RESEND_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from, to: [to], subject, html }),
  });

  if (!response.ok) {
    throw new Error(`Receipt email provider returned HTTP ${response.status}`);
  }

  return { status: 'sent' };
};
