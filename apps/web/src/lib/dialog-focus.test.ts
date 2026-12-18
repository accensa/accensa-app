import { describe, expect, it, vi } from 'vitest';
import { focusRestorer, getFocusable, wrapTabTarget } from './dialog-focus';

/** A stand-in for an HTMLElement that records focus() calls. */
function el(overrides: Partial<HTMLElement> = {}): HTMLElement {
  return { focus: vi.fn(), getAttribute: () => null, ...overrides } as unknown as HTMLElement;
}

describe('getFocusable', () => {
  it('returns the container’s focusable elements and drops aria-hidden ones', () => {
    const visible = el();
    const hidden = el({ getAttribute: (name: string) => (name === 'aria-hidden' ? 'true' : null) });
    const container = { querySelectorAll: () => [visible, hidden] } as unknown as ParentNode;

    expect(getFocusable(container)).toEqual([visible]);
  });

  it('drops elements hidden via display: none, visibility: hidden, or the hidden attribute', () => {
    const visible = el();
    const displayNone = el({ style: { display: 'none' } as CSSStyleDeclaration });
    const visibilityHidden = el({ style: { visibility: 'hidden' } as CSSStyleDeclaration });
    const visibilityCollapse = el({ style: { visibility: 'collapse' } as CSSStyleDeclaration });
    const hiddenProp = el({ hidden: true });
    const hiddenAttr = el({
      getAttribute: (name: string) => (name === 'hidden' ? '' : null),
    });
    const container = {
      querySelectorAll: () => [
        visible,
        displayNone,
        visibilityHidden,
        visibilityCollapse,
        hiddenProp,
        hiddenAttr,
      ],
    } as unknown as ParentNode;

    expect(getFocusable(container)).toEqual([visible]);
  });

  it('drops elements inside a hidden, display: none, or aria-hidden ancestor', () => {
    const visibleSibling = el();
    const hiddenAncestor = el({ hidden: true });
    const childOfHidden = el({ parentElement: hiddenAncestor });

    const displayNoneAncestor = el({ style: { display: 'none' } as CSSStyleDeclaration });
    const wrapper = el({ parentElement: displayNoneAncestor });
    const grandchildOfDisplayNone = el({ parentElement: wrapper });

    const ariaHiddenAncestor = el({
      getAttribute: (name: string) => (name === 'aria-hidden' ? 'true' : null),
    });
    const childOfAriaHidden = el({ parentElement: ariaHiddenAncestor });

    const container = {
      querySelectorAll: () => [
        childOfHidden,
        grandchildOfDisplayNone,
        childOfAriaHidden,
        visibleSibling,
      ],
    } as unknown as ParentNode;

    expect(getFocusable(container)).toEqual([visibleSibling]);
  });

  it('uses getComputedStyle when available in browser environments', () => {
    const visible = el();
    const classHidden = el();
    const original = globalThis.getComputedStyle;
    globalThis.getComputedStyle = ((node: Element) =>
      node === (classHidden as unknown as Element)
        ? { display: 'none', visibility: 'visible' }
        : { display: 'block', visibility: 'visible' }) as unknown as typeof getComputedStyle;

    try {
      const container = {
        querySelectorAll: () => [visible, classHidden],
      } as unknown as ParentNode;
      expect(getFocusable(container)).toEqual([visible]);
    } finally {
      globalThis.getComputedStyle = original;
    }
  });
});

describe('wrapTabTarget', () => {
  const a = el();
  const b = el();
  const c = el();
  const focusable = [a, b, c];

  it('does nothing while focus is mid-dialog', () => {
    expect(wrapTabTarget(focusable, b, false)).toBeNull();
    expect(wrapTabTarget(focusable, b, true)).toBeNull();
  });

  it('wraps forward from the last element to the first', () => {
    expect(wrapTabTarget(focusable, c, false)).toBe(a);
  });

  it('wraps backward from the first element to the last', () => {
    expect(wrapTabTarget(focusable, a, true)).toBe(c);
  });

  it('pulls focus back in when it has escaped the dialog', () => {
    expect(wrapTabTarget(focusable, el(), false)).toBe(a);
    expect(wrapTabTarget(focusable, null, true)).toBe(c);
  });

  it('is a no-op when the dialog has nothing focusable', () => {
    expect(wrapTabTarget([], a, false)).toBeNull();
  });
});

describe('focusRestorer', () => {
  it('returns focus to the captured element', () => {
    const opener = el();
    focusRestorer(opener)();
    expect(opener.focus).toHaveBeenCalledTimes(1);
  });

  it('is a no-op when nothing was focused', () => {
    expect(() => focusRestorer(null)()).not.toThrow();
  });
});
