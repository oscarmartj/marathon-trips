'use client';

import { useEffect, useRef, useState } from 'react';

const INTERVAL_MS = 7000;

/**
 * Task 17.5: the only script of the home hero. The slides and their captions are server-rendered with the first one showing,
 * so with no JavaScript the hero is complete. Once mounted this adds one button per slide and a pause button, and moves
 * `data-active` between the server-rendered elements that share a `data-slide` index. It turns itself off for people who
 * ask for reduced motion (no automatic change; they can still choose a slide), pauses while the pointer or keyboard focus is
 * in the hero, and stops for good when someone picks a slide (WCAG 2.2.2).
 */
export function HeroControls({ labels, groupLabel, pauseLabel, playLabel }: { labels: readonly string[]; groupLabel: string; pauseLabel: string; playLabel: string }) {
  const [ready, setReady] = useState(false);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [held, setHeld] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const count = labels.length;

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) setPaused(true);
    setReady(true);
  }, []);

  useEffect(() => {
    const root = ref.current?.closest('[data-hero]');
    if (!root) return;
    root.querySelectorAll<HTMLElement>('[data-slide]').forEach((el) => {
      if (Number(el.dataset.slide) === index) el.setAttribute('data-active', 'true');
      else el.removeAttribute('data-active');
    });
    root.querySelector('[data-captions]')?.setAttribute('aria-live', paused ? 'polite' : 'off');
  }, [index, paused, ready]);

  useEffect(() => {
    const root = ref.current?.closest('[data-hero]');
    if (!root) return;
    const on = () => setHeld(true);
    const off = () => setHeld(false);
    root.addEventListener('mouseenter', on);
    root.addEventListener('mouseleave', off);
    root.addEventListener('focusin', on);
    root.addEventListener('focusout', off);
    return () => {
      root.removeEventListener('mouseenter', on);
      root.removeEventListener('mouseleave', off);
      root.removeEventListener('focusin', on);
      root.removeEventListener('focusout', off);
    };
  }, [ready]);

  useEffect(() => {
    if (!ready || paused || held || count < 2) return;
    const id = window.setInterval(() => setIndex((i) => (i + 1) % count), INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [ready, paused, held, count]);

  if (!ready) return null;
  return (
    <div ref={ref} className="home-hero__controls" role="group" aria-label={groupLabel}>
      {labels.map((label, i) => (
        <button
          key={i}
          type="button"
          className="home-hero__dot"
          aria-pressed={i === index}
          onClick={() => {
            setIndex(i);
            setPaused(true);
          }}
        >
          {label}
        </button>
      ))}
      <button type="button" className="home-hero__dot home-hero__pause" onClick={() => setPaused((p) => !p)}>
        {paused ? playLabel : pauseLabel}
      </button>
    </div>
  );
}
