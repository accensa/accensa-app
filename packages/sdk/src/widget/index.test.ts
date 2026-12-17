/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendToWidget } from './index';

describe('sendToWidget host id', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('generates host_<time>_<9 chars>', async () => {
    vi.useFakeTimers();
    const posted: Array<Record<string, unknown>> = [];
    const iframe = {
      contentWindow: {
        postMessage: (message: Record<string, unknown>) => posted.push(message),
      },
    } as unknown as HTMLIFrameElement;

    const pending = sendToWidget(iframe, { type: 'config' });
    expect(posted).toHaveLength(1);
    const id = posted[0]!.id as string;
    expect(id).toMatch(/^host_\d{13}_[a-z0-9]{9}$/);

    window.dispatchEvent(new MessageEvent('message', { data: { id, type: 'config' } }));
    await expect(pending).resolves.toMatchObject({ id, type: 'config' });
  });
});
