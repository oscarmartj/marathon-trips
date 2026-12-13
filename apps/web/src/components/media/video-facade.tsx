'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Task 15.2c (plan 15.2, section 5): click-to-load video. Nothing is requested from the provider, and no cookie can be
 * set, until the person presses play: before that the page shows our own poster (passed in as `poster`, never the
 * provider's thumbnail). Rendered on the server and without JavaScript it is a plain link to the provider's page; once
 * the page is interactive the link becomes a real button. Pressing it swaps in the player and moves focus to it.
 * The addresses are built by the server component from provider + id only (lib/race-media.ts).
 */
export function VideoFacade({
  embedUrl, watchUrl, title, playLabel, watchLabel, poster,
}: { embedUrl: string; watchUrl: string; title: string; playLabel: string; watchLabel: string; poster: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => setReady(true), []);
  useEffect(() => {
    if (playing) frame.current?.focus();
  }, [playing]);
  // The player is a new document in another site: when it commits, the browser may drop the focus given above (it can
  // be left on the page body). Once the frame has loaded, give it back, but only if nothing else has taken focus since
  // (a keyboard user who has already tabbed on is not pulled back).
  const keepFocusInPlayer = () => {
    const el = frame.current;
    const active = document.activeElement;
    if (el && (!active || active === document.body || active === el)) el.focus();
  };

  if (playing) {
    return (
      <div className="video-facade video-facade--playing">
        <iframe
          ref={frame}
          src={embedUrl}
          title={title}
          allow="autoplay; fullscreen; picture-in-picture"
          referrerPolicy="strict-origin-when-cross-origin"
          sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
          allowFullScreen
          onLoad={keepFocusInPlayer}
        />
      </div>
    );
  }
  return (
    <div className="video-facade">
      {poster}
      {ready ? (
        <button type="button" className="btn video-facade__play" onClick={() => setPlaying(true)}>
          {playLabel}
        </button>
      ) : (
        <a className="btn video-facade__play" href={watchUrl}>
          {watchLabel}
        </a>
      )}
    </div>
  );
}
