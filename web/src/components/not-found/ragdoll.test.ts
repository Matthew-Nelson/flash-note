import { describe, expect, it } from 'vitest';

import { POINTS, Ragdoll, STAGE_HEIGHT, STANDING } from './ragdoll';

const FRAME = 1 / 60;

function settle(ragdoll: Ragdoll, seconds = 12): number {
  for (let time = 0; time < seconds; time += FRAME) {
    if (ragdoll.resting) return time;
    ragdoll.advance(FRAME);
  }
  throw new Error('It never came to rest');
}

function expectInside(ragdoll: Ragdoll) {
  for (const name of POINTS) {
    const { x, y, radius } = ragdoll.points[name];
    expect(Math.abs(x)).toBeLessThanOrEqual(ragdoll.halfWidth - radius + 1e-9);
    expect(y).toBeGreaterThanOrEqual(radius - 1e-9);
    expect(y).toBeLessThanOrEqual(STAGE_HEIGHT - radius + 1e-9);
  }
}

function thigh({ points: { leftHip, leftKnee } }: Ragdoll) {
  return Math.hypot(leftHip.x - leftKnee.x, leftHip.y - leftKnee.y, leftHip.z - leftKnee.z);
}

describe('Ragdoll', () => {
  it('holds its pose while standing, then collapses and comes to rest', () => {
    const ragdoll = new Ragdoll();
    ragdoll.stand(0.5);
    for (let i = 0; i < 25; i++) ragdoll.advance(FRAME);
    expect(ragdoll.points.crown.y).toBeCloseTo(STANDING.crown.y);
    settle(ragdoll);
    expect(ragdoll.points.crown.y).toBeLessThan(3);
    expectInside(ragdoll);
  });

  it('comes to rest every time it is helped up', () => {
    const ragdoll = new Ragdoll();
    for (let i = 0; i < 6; i++) {
      ragdoll.stand(1);
      expect(ragdoll.resting).toBe(false);
      settle(ragdoll);
    }
  });

  it('gets back up where it fell', () => {
    const ragdoll = new Ragdoll();
    ragdoll.halfWidth = 8;
    ragdoll.grab(0, STANDING.crown.y, 1);
    ragdoll.drag(5, 4);
    for (let i = 0; i < 60; i++) ragdoll.advance(FRAME);
    ragdoll.release();
    settle(ragdoll);
    const fellAt = ragdoll.points.pelvis.x;
    ragdoll.stand(2);
    for (let i = 0; i < 100; i++) ragdoll.advance(FRAME);
    expect(fellAt).toBeGreaterThan(2);
    expect(ragdoll.points.crown.y).toBeCloseTo(STANDING.crown.y, 1);
    expect(ragdoll.points.pelvis.x).toBeCloseTo(fellAt, 1);
  });

  it('follows the point that was grabbed, and only grabs within reach', () => {
    const ragdoll = new Ragdoll();
    expect(ragdoll.grab(3.5, 7, 1)).toBe(false);
    expect(ragdoll.grab(1.6, 2.5, 1)).toBe(true);
    ragdoll.drag(2, 6);
    for (let i = 0; i < 90; i++) ragdoll.advance(FRAME);
    expect(ragdoll.resting).toBe(false);
    // The last pass moves the held hand slightly, so that the arm keeps its length
    expect(Math.hypot(ragdoll.points.rightHand.x - 2, ragdoll.points.rightHand.y - 6)).toBeLessThan(0.25);
  });

  it('stays in one piece and on the stage when flung as hard as possible', () => {
    const ragdoll = new Ragdoll();
    const length = thigh(ragdoll);
    ragdoll.grab(0, STANDING.crown.y, 1);
    for (let i = 0; i < 120; i++) {
      ragdoll.drag(i % 20 < 10 ? 500 : -500, i % 14 < 7 ? 500 : -500);
      ragdoll.advance(FRAME);
      expectInside(ragdoll);
      expect(Math.abs(thigh(ragdoll) - length)).toBeLessThan(length * 0.35);
    }
    ragdoll.release();
    settle(ragdoll);
    expect(thigh(ragdoll)).toBeCloseTo(length, 1);
  });

  it.each([75, 90, 120, 144])('moves on every frame of a %i Hz screen', (rate) => {
    const ragdoll = new Ragdoll();
    ragdoll.advance(0.2);
    const heights = Array.from({ length: 24 }, () => {
      ragdoll.advance(1 / rate);
      return ragdoll.pose.crown.y;
    });
    // It is falling the whole time, so a frame that stays where the last one was is a stutter
    heights.slice(1).forEach((height, i) => expect(height).toBeLessThan(heights[i] ?? 0));
  });

  it('moves back inside when the walls close in', () => {
    const ragdoll = new Ragdoll();
    ragdoll.stand(0.1);
    settle(ragdoll);
    ragdoll.halfWidth = 2.5;
    ragdoll.wake();
    settle(ragdoll);
    expectInside(ragdoll);
  });
});
