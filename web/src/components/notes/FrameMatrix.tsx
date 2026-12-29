'use client';

import { useEffect, useRef } from 'react';

import type { Dictation } from '@/lib/audio/dictation';
import { VOICE_BANDS } from '@/lib/audio/recorder';

const COLUMN_GAP = 8;
const ROW_GAP = 9;
/** How much later each column hears the voice than the one nearer the middle. Slow enough to see it travel. */
const COLUMN_DELAY = 0.035;
const SAMPLE_SECONDS = 0.045;
const SAMPLE_COUNT = 40;
/** Long enough for the bar to fold away before the drawing stops. */
const LINGER_SECONDS = 0.7;

/** The bar's height. The canvas is taller, so that frames can fly out of the top. */
const BAR_HEIGHT = 44;
const FLIGHT_HEIGHT = 60;
const FLIGHT_SECONDS = 0.38;
/** Lime can't be seen against the white field, so frames turn this green as they leave the bar. */
const OUTSIDE_COLOR = [23, 97, 79] as const;

/** Columns a second for the ripple that greets the clinician, after the bar has mostly opened. */
const GREETING_SPEED = 26;
const GREETING_DELAY = 0.15;

/** Loudness to color: deep green, green, mint, lime, near white. */
const COLORS = [[28, 74, 62], [36, 112, 89], [79, 184, 148], [190, 226, 150], [240, 250, 220]] as const;

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const mix = (from: number, to: number, amount: number) => from + (to - from) * amount;
const ease = (from: number, to: number, seconds: number, over: number) =>
  mix(from, to, 1 - Math.exp(-seconds / over));

/** The value `position` of the way through a list, from 0 to 1. */
function between(values: ArrayLike<number>, position: number): number {
  const at = clamp(position) * (values.length - 1);
  const index = Math.floor(at);
  const value = values[index] ?? 0;
  return mix(value, values[index + 1] ?? value, at - index);
}

function shade(loudness: number, outside: number): string {
  const channels = OUTSIDE_COLOR.map((channel, index) =>
    Math.round(mix(between(COLORS.map((color) => color[index] ?? 0), loudness), channel, outside)));
  return `rgb(${channels.join(',')})`;
}

/** Everything moves by elapsed time, so it runs at the same speed on any screen. */
class Voice {
  level = 0;
  finishing = 0;
  /** Seconds that the microphone has been on. */
  recorded = 0;
  time = 0;
  /** Seconds since the text arrived. Zero until then. */
  landed = 0;
  private wasFinishing = false;
  readonly bands = new Float32Array(VOICE_BANDS);
  private heard = new Float32Array(VOICE_BANDS);
  /** Recent levels, newest first. */
  private past = new Array<number>(SAMPLE_COUNT).fill(0);
  private sincePast = 0;

  advance(seconds: number, dictation: Dictation) {
    const { phase, muted } = dictation.getState();
    const heard = phase === 'recording' && !muted ? dictation.listen(this.heard) : 0;
    if (heard === 0) this.heard.fill(0);
    this.time += seconds;
    // A new dictation can start before the drawing of the last one has stopped
    if (phase === 'starting') this.recorded = this.landed = 0;
    if (this.landed > 0 || (this.wasFinishing && phase === 'idle')) this.landed += seconds;
    this.wasFinishing = phase === 'finishing';
    if (phase === 'recording' && !muted) this.recorded += seconds;
    // Up with the syllable, down slowly after it
    this.level = ease(this.level, heard, seconds, heard > this.level ? 0.045 : 0.22);
    this.bands.forEach((band, index) => {
      const next = this.heard[index] ?? 0;
      this.bands[index] = ease(band, next, seconds, next > band ? 0.04 : 0.18);
    });
    this.finishing = ease(this.finishing, phase === 'finishing' ? 1 : 0, seconds, 0.18);
    this.sincePast += seconds;
    while (this.sincePast >= SAMPLE_SECONDS) {
      this.sincePast -= SAMPLE_SECONDS;
      this.past.unshift(this.level);
      this.past.pop();
    }
  }

  /** How loud it was, moving smoothly between samples. */
  levelBefore(seconds: number): number {
    if (seconds < this.sincePast) return mix(this.level, this.past[0] ?? 0, seconds / this.sincePast);
    return between(this.past, (seconds - this.sincePast) / SAMPLE_SECONDS / (SAMPLE_COUNT - 1));
  }
}

function draw(c: CanvasRenderingContext2D, width: number, height: number, voice: Voice, still: boolean) {
  c.lineWidth = 0.75;
  // An odd number, so that one column is in the middle
  const reach = Math.max(0, Math.floor((width / COLUMN_GAP - 1) / 2));
  for (let column = -reach; column <= reach; column++) {
    const distance = Math.abs(column);
    const edge = distance / Math.max(1, reach);
    const arriving = still ? voice.level : voice.levelBefore(distance * COLUMN_DELAY);
    const swell = clamp(arriving * 1.1 * (1 - edge * 0.5) * (0.55 + 0.75 * between(voice.bands, edge * 0.85)));
    for (let row = -1; row <= 1; row++) {
      const cycle = voice.time * 5 - (column + reach) * 0.28 - row * 0.5;
      const wave = still ? 0.4 : Math.pow(0.5 + 0.5 * Math.sin(cycle), 4) * 0.8;
      // Half a turn while the wave passes. A frame looks the same upside down, so it can start over unseen.
      const passed = clamp((cycle / Math.PI + 100) % 2);
      const flip = Math.PI * passed * passed * (3 - 2 * passed);
      // The outer rows join in only once the voice is louder
      const speech = clamp((row === 0 ? swell * 1.05 : (swell - 0.2) * 1.15)
        * (0.82 + 0.3 * between(voice.bands, edge * 0.8 + (row + 1) * 0.09)));
      // One ripple from the microphone button across to the far side, as the recording starts
      const fromButton = (voice.recorded - GREETING_DELAY) * GREETING_SPEED - (reach - column) - Math.abs(row);
      const greeting = still ? 0 : 0.75 * clamp(1 - (fromButton / 4) ** 2) ** 2;
      // Up toward the notes as the text arrives, from the middle first
      const flight = still ? 0 : clamp((voice.landed - distance * 0.018 - (row + 1) * 0.03) / FLIGHT_SECONDS);
      const rise = flight * flight * FLIGHT_HEIGHT;
      const outside = clamp((rise - BAR_HEIGHT / 2 - row * ROW_GAP) / 6);
      const landing = still ? 0 : clamp(voice.landed / 0.06);
      const loudness = mix(mix(Math.max(speech, greeting), wave, voice.finishing), 0.85, landing);
      const size = still ? 2.4 : 1.7 + loudness * 2.5 + flight * 3;
      const visible = 1 - flight ** 3;

      c.save();
      c.translate(width / 2 + column * COLUMN_GAP, height - BAR_HEIGHT / 2 + row * ROW_GAP - rise);
      if (!still) c.rotate(mix((column < 0 ? -1 : 1) * loudness * 0.75, flip, voice.finishing) * (1 - landing));
      c.beginPath();
      c.roundRect(-1.5, -size, 3, size * 2, 1.5);
      if (loudness > 0.02) {
        // Lit from above
        const light = c.createLinearGradient(0, -size, 0, size);
        light.addColorStop(0, shade(loudness + 0.14, outside));
        light.addColorStop(1, shade(loudness * 0.72 - 0.04, outside));
        c.globalAlpha = clamp(loudness * 2.4) * visible;
        c.fillStyle = light;
        c.fill();
      }
      c.globalAlpha = (0.55 + 0.45 * loudness) * visible;
      c.strokeStyle = shade(loudness * 0.9 + 0.2, outside);
      c.stroke();
      c.restore();
    }
  }
}

/**
 * Rows of logo frames. The voice swells out from the middle, and the frames it reaches
 * grow, turn and brighten. It draws only while there is a dictation to show.
 */
export function FrameMatrix({ dictation }: { dictation: Dictation }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const c = canvas?.getContext('2d');
    if (!canvas || !c) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    let request = 0;

    function run(canvas: HTMLCanvasElement, c: CanvasRenderingContext2D) {
      const voice = new Voice();
      let last = performance.now();
      let idleSeconds = 0;
      function paint(now: number) {
        // A hidden tab stops painting, and carries on from where it was
        const seconds = Math.min(0.05, Math.max(0, now - last) / 1000);
        last = now;
        voice.advance(seconds, dictation);
        const { clientWidth: width, clientHeight: height } = canvas;
        const scale = Math.min(2, window.devicePixelRatio);
        const [pixelWidth, pixelHeight] = [Math.round(width * scale), Math.round(height * scale)];
        // Setting a size is slow, even to the same value
        if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
          canvas.width = pixelWidth;
          canvas.height = pixelHeight;
        }
        c.setTransform(scale, 0, 0, scale, 0, 0);
        c.clearRect(0, 0, width, height);
        draw(c, width, height, voice, still.matches);
        idleSeconds = dictation.getState().phase === 'idle' ? idleSeconds + seconds : 0;
        request = idleSeconds < LINGER_SECONDS ? requestAnimationFrame(paint) : 0;
      }
      request = requestAnimationFrame(paint);
    }

    const wake = () => {
      if (request === 0 && dictation.getState().phase !== 'idle') run(canvas, c);
    };
    wake();
    const unsubscribe = dictation.subscribe(wake);
    return () => {
      unsubscribe();
      cancelAnimationFrame(request);
    };
  }, [dictation]);

  return <canvas ref={canvasRef} aria-hidden="true" className="h-full w-full" />;
}
