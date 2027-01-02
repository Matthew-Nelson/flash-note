import { describe, expect, it } from 'vitest';

import { pointerDegrees, pulledFlexion } from './knee-flexion';

describe('knee flexion', () => {
  it.each([[60, 95], [120, 120], [200, 140]])('keeps a pull to %i° in range as %i°', (degrees, expected) => {
    expect(pulledFlexion(degrees)).toBe(expected);
  });

  it('is the same after any number of full turns', () => {
    expect(pulledFlexion(120 + 360)).toBe(120);
    expect(pulledFlexion(120 - 720)).toBe(120);
  });

  it('grows as the pointer goes from below the knee toward the thigh', () => {
    expect(pointerDegrees({ x: 100, y: 100 }) - pointerDegrees({ x: 0, y: 100 })).toBeCloseTo(45);
  });
});
