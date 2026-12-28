import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'

import { useSceneShown } from '../components/sceneShown'
import {
  ReadUntilAnswered,
  type ReadUntilAnsweredOptions
} from '../readUntilAnswered'
import type { AppStateLike } from '../stream/useResumePendingUploads'

/**
 * The app's state, as React Native's `AppState` has it: on the web, whether
 * the page is visible. One that does not say what it is now counts as in front
 * until it changes.
 */
export type AppStateNow = AppStateLike & { readonly currentState?: string }

export interface UseReadUntilAnsweredOptions extends ReadUntilAnsweredOptions {
  appState?: AppStateNow
}

export interface UntilAnswered {
  /**
   * Reads now, and again after a failure until a read is answered. Never
   * rejects. Another function whenever `read` is, so that what depends on it
   * asks again.
   */
  read: () => Promise<void>
  /** Tells it that a part of the read, made by another way, failed. */
  failed: (error: unknown) => void
}

/**
 * A screen's whole read (`read`, which throws when it fails), made again
 * after a failure that may pass until one is answered (`ReadUntilAnswered`).
 * Retries wait while the screen is covered, and while the app is in the
 * background or the page hidden. The clock and jitter are those first given.
 */
export function useReadUntilAnswered(
  read: () => Promise<void>,
  options: UseReadUntilAnsweredOptions = {}
): UntilAnswered {
  const { appState = AppState as AppStateNow, clock, random } = options
  const latest = useRef(read)
  latest.current = read
  const [retries] = useState(
    () =>
      new ReadUntilAnswered(
        async () => {
          await latest.current()
        },
        { clock, random }
      )
  )
  useEffect(() => {
    retries.start()
    return () => {
      retries.stop()
    }
  }, [retries])

  const shown = useSceneShown()
  const inFront = useRef(true)
  useEffect(() => {
    const turn = (state: string | undefined): void => {
      if (state != null) inFront.current = state !== 'background'
      if (shown && inFront.current) retries.resume()
      else retries.pause()
    }
    turn(appState.currentState)
    const listening = appState.addEventListener('change', turn)
    return () => {
      listening.remove()
    }
  }, [appState, retries, shown])

  return {
    read: useCallback(async () => {
      await retries.read()
      // `read` is run through `latest`. It is a dependency so that a new one
      // makes a new function, and the effects that call it ask again.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [retries, read]),
    failed: useCallback(
      (error: unknown) => {
        retries.failed(error)
      },
      [retries]
    )
  }
}
