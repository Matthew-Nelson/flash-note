'use client';

import { useEffect, useRef } from 'react';

import type { Dictation } from '@/lib/audio/dictation';

/** Pixels between frames, and the speech each one stands for. */
const FRAME_GAP = 14;
const FRAME_SECONDS = 0.135;
/** More than the widest tape shows. */
const FRAME_COUNT = 100;
/** A frame holds its lean this long before it falls upright. */
const HOLD_SECONDS = 0.35;

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const ease = (from: number, to: number, seconds: number, over: number) =>
  from + (to - from) * (1 - Math.exp(-seconds / over));

/** One frame of the logo, turned around a joint near its foot. */
function drawFrame(c: CanvasRenderingContext2D, x: number, y: number, degrees: number, length: number, opacity: number) {
  c.save();
  c.translate(x, y);
  c.rotate((degrees * Math.PI) / 180);
  c.globalAlpha = opacity;
  c.beginPath();
  c.roundRect(-4, -length, 8, length + 4, 4);
  c.stroke();
  c.restore();
}

/**
 * Logo frames that pass by while the clinician talks. Each leans and stretches with the
 * voice, then settles, so the last few seconds show that speech was heard.
 */
export function DictationTape({ dictation }: { dictation: Dictation }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const c = canvas?.getContext('2d');
    if (!canvas || !c) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    const color = getComputedStyle(canvas).color;

    // Newest first. Quiet ones to begin with, so the tape is never empty.
    const frames = Array.from({ length: FRAME_COUNT }, (_, id) => ({ id, loudness: 0 }));
    let nextId = FRAME_COUNT;
    let sinceNewest = 0;
    let level = 0;
    /** Loudness so far of the frame being made, times its length. */
    let sum = 0;
    let finishing = 0;
    let finishingSeconds = 0;
    let time = 0;
    let last = performance.now();

    function advance(seconds: number) {
      const state = dictation.getState();
      const recording = state.phase === 'recording';
      const heard = recording && !state.muted ? state.level : 0;
      time += seconds;
      // Up with the syllable, down slowly after it
      level = ease(level, heard, seconds, heard > level ? 0.035 : 0.2);
      finishing = ease(finishing, recording ? 0 : 1, seconds, 0.18);
      if (!recording) {
        finishingSeconds += seconds;
        return;
      }
      sum += level * seconds;
      sinceNewest += seconds;
      if (sinceNewest < FRAME_SECONDS) return;
      sinceNewest -= FRAME_SECONDS;
      frames.unshift({ id: nextId++, loudness: Math.pow(clamp(sum / FRAME_SECONDS), 1.5) });
      frames.pop();
      sum = 0;
    }

    function draw(context: CanvasRenderingContext2D, width: number, height: number) {
      context.strokeStyle = color;
      context.fillStyle = color;
      context.lineWidth = 1.4;
      const middle = height / 2;
      const right = width - 16;

      for (const [index, { id, loudness }] of frames.entries()) {
        const age = still.matches ? index : index + sinceNewest / FRAME_SECONDS;
        const x = right - 8 - age * FRAME_GAP;
        if (x < 6) break;
        if (still.matches) {
          // A plain meter that lights from the left, with nothing sliding or turning
          drawFrame(context, x, middle + 5, 0, 14, x / right < level ? 1 : 0.35);
          continue;
        }
        const wave = finishing * Math.pow(0.5 + 0.5 * Math.sin(time * 5 - x * 0.02), 3);
        const size = loudness * clamp(age * 1.5);
        // Falls upright like a damped spring, each at a slightly different speed
        const falling = Math.max(0, age * FRAME_SECONDS + finishingSeconds - HOLD_SECONDS);
        const speed = 3 + (id % 5) * 0.14;
        const lean = Math.exp(-2.1 * falling) * (Math.cos(speed * falling) + (2.1 / speed) * Math.sin(speed * falling));
        const length = 9 + size * 24 + wave * 4;
        const light = (0.4 + 0.6 * size) * (1 - finishing) + (0.3 + 0.7 * wave) * finishing;
        drawFrame(context, x, middle + length * 0.36, size * 40 * lean + wave * 8, length, clamp(x / 60) * light);
      }

      context.globalAlpha = 1 - finishing;
      context.beginPath();
      context.arc(right + 4, middle, 2.5 + (still.matches ? 0 : level * 3.5), 0, Math.PI * 2);
      context.fill();
    }

    let request = requestAnimationFrame(function paint(now) {
      // A hidden tab stops painting, and the tape carries on from where it was
      advance(Math.min(0.05, Math.max(0, now - last) / 1000));
      last = now;
      const { clientWidth: width, clientHeight: height } = canvas;
      const scale = window.devicePixelRatio;
      // Setting the size also clears it
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      c.scale(scale, scale);
      draw(c, width, height);
      request = requestAnimationFrame(paint);
    });
    return () => cancelAnimationFrame(request);
  }, [dictation]);

  return <canvas ref={canvasRef} aria-hidden="true" className="h-full w-full" />;
}
