// Tiny client-only stores (useSyncExternalStore) for UI state that several components share.
// Server data lives in TanStack Query; each app defines its own stores with createStore.

import { useSyncExternalStore } from 'react';

export function createStore<T>(initial: T) {
  let value = initial;
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set(next: T | ((prev: T) => T)) {
      const v = typeof next === 'function' ? (next as (p: T) => T)(value) : next;
      if (Object.is(v, value)) return;
      value = v;
      for (const s of subs) s();
    },
    subscribe(fn: () => void) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}

export type Store<T> = ReturnType<typeof createStore<T>>;

export function useStore<T>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/**
 * `select(store value)`, re-rendering only when the selected value changes. The selector must
 * return a stable value: a primitive, or an object already in the store. A selector that builds
 * a new object or array on each call makes React re-render forever.
 */
export function useStoreSelect<T, U>(store: Store<T>, select: (v: T) => U): U {
  const get = () => select(store.get());
  return useSyncExternalStore(store.subscribe, get, get);
}
