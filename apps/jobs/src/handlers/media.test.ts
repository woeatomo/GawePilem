import { describe, expect, it } from 'vitest';
import type { Row } from '@atomo/db';
import { billedAiShots, effectiveMotion } from './media';

const shot = (id: string, motion: string) => ({ id, motion }) as Row<'shots'>;

describe('cara gerak saat render klip mengikuti tagihan', () => {
  it('snapshot shot AI dibaca dari input job', () => {
    expect(billedAiShots({ params: {}, aiShotIds: ['a', 5] })).toEqual(new Set(['a']));
    expect(billedAiShots({ params: {} })).toBeNull();
  });
  it('shot yang tidak ditagih tidak pernah memakai video AI walau motion diubah setelah estimasi', () => {
    const billed = new Set(['a']);
    expect(effectiveMotion(shot('a', 'camera'), billed)).toBe('ai');
    expect(effectiveMotion(shot('b', 'ai'), billed)).toBe('unbilled');
    expect(effectiveMotion(shot('b', 'camera'), billed)).toBe('camera');
    expect(effectiveMotion(shot('b', 'graphic'), billed)).toBe('graphic');
  });
  it('job lama tanpa snapshot memakai motion saat ini', () => {
    expect(effectiveMotion(shot('a', 'ai'), null)).toBe('ai');
    expect(effectiveMotion(shot('a', 'graphic'), null)).toBe('graphic');
  });
});
