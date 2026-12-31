'use client';

import { useEffect, useRef, useState } from 'react';

import { reportActionFailure } from '@/lib/telemetry';
import { JOINTS, limbEnds, LIMBS, STAGE_HEIGHT, STANDING } from './ragdoll';
import type { RagdollScene } from './ragdoll-scene';

const CAPTIONS = [
  'Limited range of motion.',
  'Tolerated standing for one second.',
  'Sit-to-stand: maximum assistance.',
  'Good effort. Continue home exercise program.',
];

/**
 * A figure that stands for a moment, then collapses, and can be thrown around. An extra:
 * it stays a still drawing until three.js loads, without WebGL, and with reduced motion.
 */
export function LimpFigure() {
  const [limp, setLimp] = useState(false);
  const [timesHelped, setTimesHelped] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<RagdollScene | null>(null);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let left = false;

    async function load(stage: HTMLElement) {
      try {
        const { createRagdollScene } = await import('./ragdoll-scene');
        if (left) return;
        sceneRef.current = createRagdollScene(stage, setLimp);
        setLimp(sceneRef.current !== null);
      } catch (error) {
        reportActionFailure(error);
      }
    }
    void load(stage);

    return () => {
      left = true;
      sceneRef.current?.dispose();
      sceneRef.current = null;
    };
  }, []);

  function helpUp() {
    sceneRef.current?.helpUp();
    setTimesHelped((times) => times + 1);
  }

  return (
    <figure className="w-full">
      <div ref={stageRef} aria-hidden="true" data-testid="limp-figure" className="relative h-80 overflow-hidden rounded-fn-lg bg-fn-sidebar-bg">
        {!limp && (
          <svg viewBox={`${-STAGE_HEIGHT / 2} ${-STAGE_HEIGHT} ${STAGE_HEIGHT} ${STAGE_HEIGHT}`} className="h-full w-full">
            <g stroke="#D2EDAA" strokeLinecap="round">
              {LIMBS.map((limb) => {
                const [from, to] = limbEnds(STANDING, limb);
                return (
                  <line
                    key={`${limb.from}-${limb.to}`}
                    x1={from.x} y1={-from.y} x2={to.x} y2={-to.y}
                    strokeWidth={limb.radius * 2}
                  />
                );
              })}
            </g>
            {JOINTS.map((name) => <circle key={name} cx={STANDING[name].x} cy={-STANDING[name].y} r="0.09" fill="#123B32" />)}
          </svg>
        )}
      </div>
      <div className="mt-3 flex min-h-11 flex-wrap items-center justify-between gap-x-4">
        <figcaption aria-live="polite" className="text-sm text-fn-text-secondary">
          {CAPTIONS[timesHelped % CAPTIONS.length]}
        </figcaption>
        {limp && (
          <button type="button" onClick={helpUp} className="btn-secondary min-h-11 px-4 text-sm">
            Help it up
          </button>
        )}
      </div>
    </figure>
  );
}
