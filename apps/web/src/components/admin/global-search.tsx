'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { PanelSearchResult } from '@mt/shared';
import { api } from '@/lib/api-client';
import { t } from '@/lib/i18n-admin';
import { LatestRequest, SEARCH_MIN, type SearchSection, announcement, isAbort, isSearchShortcut, moveActive, optionsOf, readAnswer } from './global-search-model';

const DEBOUNCE_MS = 300;

/** The list of results: a listbox of links grouped by kind (WAI-ARIA combobox pattern). Pure, so it renders in tests. */
export function SearchResultsView({ listId, sections, activeId, onPick }: {
  listId: string;
  sections: readonly SearchSection[];
  activeId: string | null;
  onPick?: () => void;
}) {
  return (
    <div id={listId} role="listbox" aria-label={t('admin.search.results')} className="global-search__list">
      {sections.map((s) => (
        <div key={s.type} role="group" aria-labelledby={`${listId}-${s.type}`} className="global-search__group">
          <div role="presentation" id={`${listId}-${s.type}`} className="global-search__group-label">
            {s.label}
            {s.more ? <span className="global-search__more"> · {t('admin.search.more', { count: s.options.length })}</span> : null}
          </div>
          {s.options.map((o) => (
            <a
              key={o.id}
              id={o.id}
              role="option"
              aria-selected={o.id === activeId}
              tabIndex={-1}
              href={o.href}
              className="global-search__option"
              onClick={onPick}
            >
              <span className="global-search__primary">{o.primary}</span>
              {o.secondary ? <span className="global-search__secondary">{o.secondary}</span> : null}
            </a>
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * The search at the top of every panel page (task 19.3). Typing asks the API (debounced, from two characters) for
 * customers, bookings, races, packages and tasks; the API returns only the kinds this person may read. Arrow keys choose a
 * result and Enter opens it; Escape closes the list, then clears the field; `/` or Ctrl+K (Cmd+K) jumps here from anywhere.
 * The words are sent in the body of a POST, never in a URL, and are not kept anywhere.
 */
export function GlobalSearch() {
  const base = useId().replace(/:/g, '');
  const inputId = `${base}-q`;
  const listId = `${base}-list`;
  const hintId = `${base}-hint`;
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const inFlight = useRef(new LatestRequest());
  const [q, setQ] = useState('');
  const [sections, setSections] = useState<SearchSection[] | null>(null);
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isSearchShortcut(e)) return;
      e.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const text = q.trim();
    const mine = ++seq.current;
    const latest = inFlight.current;
    if (text.length < SEARCH_MIN) {
      latest.cancel();
      setSections(null);
      setActive(-1);
      setStatus(text.length > 0 ? t('admin.search.tooShort', { min: SEARCH_MIN }) : '');
      return;
    }
    const timer = setTimeout(async () => {
      setStatus(t('admin.search.searching'));
      let r: Awaited<ReturnType<typeof api<PanelSearchResult>>>;
      try {
        r = await api<PanelSearchResult>('/admin/search/records', { method: 'POST', body: { q: text }, signal: latest.start() });
      } catch (e) {
        if (isAbort(e) || mine !== seq.current) return; // a newer search replaced this one
        setSections([]);
        setStatus(t('admin.search.failed'));
        return;
      }
      if (mine !== seq.current) return; // a newer search has started: this answer is stale
      const answer = readAnswer(r, latest.last, listId);
      if (answer.kind === 'ignore') return; // aborted (the field was closed or left the page): nothing to show
      if (answer.kind === 'error') {
        setSections([]);
        setStatus(t(answer.key));
        return;
      }
      const next = answer.sections;
      setSections(next);
      setActive(-1);
      setOpen(true);
      setStatus(announcement(next, text));
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      latest.cancel();
    };
  }, [q, listId]);

  const options = sections ? optionsOf(sections) : [];
  const expanded = open && options.length > 0;
  const activeId = expanded && active >= 0 ? (options[active]?.id ?? null) : null;

  function go(index: number) {
    const o = options[index];
    if (o) window.location.assign(o.href);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (expanded) setOpen(false);
      else {
        setQ('');
        setStatus('');
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (options.length > 0) go(active >= 0 ? active : 0);
      return;
    }
    if (e.key === 'Home' || e.key === 'End') {
      if (!expanded) return;
    }
    const next = moveActive(e.key, active, options.length);
    if (next === null) return;
    e.preventDefault();
    setOpen(true);
    setActive(next);
    document.getElementById(options[next]!.id)?.scrollIntoView({ block: 'nearest' });
  }

  return (
    <div role="search" className="global-search">
      <form method="post" onSubmit={(e) => e.preventDefault()} className="field global-search__field">
        <label htmlFor={inputId} className="visually-hidden">{t('admin.search.label')}</label>
        <input
          ref={input}
          id={inputId}
          type="text"
          role="combobox"
          autoComplete="off"
          spellCheck={false}
          aria-autocomplete="list"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-activedescendant={activeId ?? undefined}
          aria-describedby={hintId}
          aria-keyshortcuts="/ Control+K Meta+K"
          placeholder={t('admin.search.placeholder')}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onKeyDown={onKeyDown}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
        />
        <span id={hintId} className="global-search__hint">{t('admin.search.shortcut')}</span>
      </form>
      {/* Pressing on a result must not move focus out of the field first (its blur closes the list). */}
      <div className="global-search__popup" hidden={!expanded} onMouseDown={(e) => e.preventDefault()}>
        <SearchResultsView listId={listId} sections={expanded && sections ? sections : []} activeId={activeId} onPick={() => setOpen(false)} />
      </div>
      <p role="status" className="visually-hidden">{status}</p>
    </div>
  );
}
