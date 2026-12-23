import { useSyncExternalStore } from 'react'

/**
 * A value told to the one component that draws it, past those between: they
 * are not drawn again for it. Told before that one is there, it is kept.
 */
export interface Told<T> {
  current: () => T
  subscribe: (heard: () => void) => () => void
  tell: (next: T) => void
}

export function told<T>(first: T): Told<T> {
  let now = first
  const listeners = new Set<() => void>()
  return {
    current: () => now,
    subscribe: heard => {
      listeners.add(heard)
      return () => {
        listeners.delete(heard)
      }
    },
    tell: next => {
      if (next === now) return
      now = next
      for (const heard of listeners) heard()
    }
  }
}

export const useTold = <T>(value: Told<T>): T =>
  useSyncExternalStore(value.subscribe, value.current, value.current)
