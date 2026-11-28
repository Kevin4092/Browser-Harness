import { useEffect, useRef, useState } from 'react';
import { app, type AppState } from '../state/app';
import { useStore } from '../state/store';

/** Ausschnitt des App-Zustands abonnieren */
export function useApp<S>(selector: (s: AppState) => S): S {
  return useStore(app.store, selector);
}

/** Wert verzögert übernehmen (z. B. Suchfelder) */
export function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Asynchron laden mit Neuladen bei geänderten Abhängigkeiten */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | undefined; error: string | undefined; loading: boolean; reload(): void } {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const [n, setN] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true, error: undefined }));
    fnRef.current().then(
      (data) => alive && setState({ data, loading: false }),
      (e) => alive && setState({ error: (e as Error).message, loading: false }),
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n]);
  return { data: state.data, error: state.error, loading: state.loading, reload: () => setN((x) => x + 1) };
}

/** Apple-Geräte: Cmd statt Strg */
export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** Anzeige des Palettenkürzels (Strg+K, auf dem Mac ⌘K) */
export const PALETTE_SHORTCUT = IS_MAC ? '⌘K' : 'Strg+K';
