'use client';

import { type PointerEvent, useEffect, useRef, useState } from 'react';

import { Movement } from '@/components/Movement';
import { reportActionFailure } from '@/lib/telemetry';
import type { GoniometerScene } from './goniometer-scene';
import { BASELINE_DEGREES, clampFlexion, dragDegrees, INITIAL_DEGREES, KNEE, MAX_DEGREES } from './knee-flexion';

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The landing page example: bend the knee, and the shorthand and note follow.
 * The sentence is a fixed template, not AI output. The 3D leg is an extra: until it
 * loads, or without WebGL, the still artwork stays and the slider works the same.
 */
export function HeroNoteDemo() {
  const [flexion, setFlexion] = useState(INITIAL_DEGREES);
  const [legVisible, setLegVisible] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<GoniometerScene | null>(null);
  const latestRef = useRef(flexion);
  const dragRef = useRef<{ x: number; y: number; flexion: number } | null>(null);

  useEffect(() => {
    latestRef.current = flexion;
    sceneRef.current?.setAngle(flexion);
  }, [flexion]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let left = false;

    async function load(stage: HTMLElement) {
      try {
        const { createGoniometerScene } = await import('./goniometer-scene');
        if (left) return;
        sceneRef.current = createGoniometerScene(stage, {
          angle: latestRef.current,
          reducedMotion,
          onVisibleChange: setLegVisible,
        });
        setLegVisible(sceneRef.current !== null);
      } catch (error) {
        reportActionFailure(error);
      }
    }

    // On a phone the example starts below the fold, so three.js waits until it is scrolled to
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      void load(stage);
    });
    observer.observe(stage);

    return () => {
      left = true;
      observer.disconnect();
      sceneRef.current?.dispose();
      sceneRef.current = null;
    };
  }, []);

  function fromKnee(event: PointerEvent<HTMLElement>) {
    const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - left - width * KNEE.x, y: event.clientY - top - height * KNEE.y };
  }

  function startDrag(event: PointerEvent<HTMLElement>) {
    if (!legVisible || !event.isPrimary || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { ...fromKnee(event), flexion };
  }

  function drag(event: PointerEvent<HTMLElement>) {
    const from = dragRef.current;
    if (!from || !event.isPrimary) return;
    const to = fromKnee(event);
    const next = clampFlexion(from.flexion + dragDegrees(from, to));
    // Kept unrounded, so that a slow drag still adds up
    dragRef.current = { ...to, flexion: next };
    setFlexion(Math.round(next));
  }

  function endDrag() {
    dragRef.current = null;
  }

  const improved = flexion > BASELINE_DEGREES;
  const change = improved ? `${BASELINE_DEGREES}° to ${flexion}°` : `${BASELINE_DEGREES}°`;
  const finding = improved ? 'Left knee flexion improved from' : 'Left knee flexion unchanged at';

  return (
    <figure className="relative overflow-hidden bg-fn-sidebar-bg text-white rounded-fn-lg px-5 sm:px-12 py-10 sm:py-14">
      <div
        aria-hidden="true"
        className={`absolute -right-1/4 -top-16 sm:-top-32 w-[85%] text-[#bcde99] transition-opacity duration-500 motion-reduce:transition-none ${legVisible ? 'opacity-0' : ''}`}
      >
        <Movement />
      </div>
      <div
        ref={stageRef}
        aria-hidden="true"
        data-testid="goniometer"
        onPointerDown={startDrag}
        onPointerMove={drag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        className={`absolute inset-x-0 top-0 h-[24rem] touch-pan-y select-none ${legVisible ? 'cursor-grab active:cursor-grabbing' : ''}`}
      />
      <figcaption className="relative eyebrow w-fit bg-fn-sidebar-bg pointer-events-none">Session shorthand</figcaption>
      <p className="relative font-mono text-sm mt-4 w-fit bg-fn-sidebar-bg leading-relaxed pointer-events-none">
        L knee flex {BASELINE_DEGREES}° → {flexion}°<br />stairs easier, cont HEP
      </p>
      <div className="relative mt-60 mb-6 bg-fn-sidebar-bg/90 rounded-fn-sm">
        <label htmlFor="hero-flexion" className="flex justify-between text-sm font-semibold">
          Bend the knee <span aria-hidden="true" className="font-mono">{flexion}°</span>
        </label>
        {/* Its value text reads out the finished sentence, so the note below needs no live region of its own. */}
        <input
          id="hero-flexion"
          type="range"
          min={BASELINE_DEGREES}
          max={MAX_DEGREES}
          value={flexion}
          onChange={(event) => setFlexion(event.currentTarget.valueAsNumber)}
          aria-valuetext={`${flexion} degrees. ${finding} ${change}.`}
          className="block h-11 w-full cursor-pointer accent-[#d2edaa]"
        />
      </div>
      <div className="relative bg-fn-bg-card text-fn-text-primary px-6 sm:px-8 py-7 rounded-fn-sm">
        <div className="flex justify-between items-baseline pb-4 mb-4 border-b border-fn-border">
          <span className="display-type text-3xl">Daily note</span>
          <span className="eyebrow text-fn-primary">Draft example</span>
        </div>
        <p className="eyebrow text-fn-text-secondary mb-2">Objective</p>
        <p className="leading-relaxed">{finding} <mark>{change}</mark>.</p>
      </div>
    </figure>
  );
}
