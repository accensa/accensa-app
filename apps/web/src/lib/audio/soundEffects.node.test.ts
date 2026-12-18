import { describe, expect, it } from 'vitest';
import { soundEffectsEnabled } from './soundEffects';

describe('soundEffectsEnabled without window', () => {
  it('returns false when window is undefined', () => {
    expect(typeof window).toBe('undefined');
    expect(soundEffectsEnabled()).toBe(false);
  });
});
