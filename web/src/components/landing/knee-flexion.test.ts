import { describe, expect, it } from 'vitest';

import { clampFlexion, dragDegrees } from './knee-flexion';

describe('knee flexion', () => {
  it.each([[60, 95], [120, 120], [200, 140]])('keeps %i° in range as %i°', (degrees, expected) => {
    expect(clampFlexion(degrees)).toBe(expected);
  });

  it('bends the knee when the pointer goes from below it toward the thigh', () => {
    expect(dragDegrees({ x: 0, y: 100 }, { x: 100, y: 100 })).toBeCloseTo(45);
    expect(dragDegrees({ x: 100, y: 100 }, { x: 0, y: 100 })).toBeCloseTo(-45);
  });

  it('does not jump by a full turn when the pointer crosses the left of the knee', () => {
    expect(dragDegrees({ x: -100, y: -1 }, { x: -100, y: 1 })).toBeCloseTo(1.146, 2);
  });
});
