import { useCallback, useEffect, useState } from 'react'

import { deviceStorage } from '../platform/deviceStorage'

/**
 * The version of the recording consent this device agreed to. A new wording
 * gets a new value, and everyone is asked again before their next recording.
 */
export const CONTENT_RIGHTS_VERSION = '2026-12-01'

/** Where the agreement is kept, on this device. */
export const CONTENT_RIGHTS_KEY = 'stream.contentRights'

/** The full terms the consent sheet links to. */
export const TERMS_URL = 'https://web.teamstation.app/terms.html#content'

export interface ConsentStorage {
  getItem: (key: string) => Promise<string | null>
  setItem: (key: string, value: string) => Promise<void>
}

/** Whether this device has agreed to the current recording consent. */
export async function hasAgreed(storage: ConsentStorage): Promise<boolean> {
  try {
    return (
      (await storage.getItem(CONTENT_RIGHTS_KEY)) === CONTENT_RIGHTS_VERSION
    )
  } catch {
    return false
  }
}

/** Keeps the agreement. A storage that refuses only means asking again. */
export async function recordAgreement(storage: ConsentStorage): Promise<void> {
  try {
    await storage.setItem(CONTENT_RIGHTS_KEY, CONTENT_RIGHTS_VERSION)
  } catch {
    // Asked again next time.
  }
}

export interface ContentRights {
  /** Undefined until storage answers. */
  agreed: boolean | undefined
  agree: () => void
}

/**
 * The recording consent: whether it has been given here, and giving it. Until
 * storage answers, `agreed` is undefined and a tap on Record asks.
 */
export function useContentRights(
  storage: ConsentStorage = deviceStorage
): ContentRights {
  const [agreed, setAgreed] = useState<boolean | undefined>(undefined)
  useEffect(() => {
    let live = true
    hasAgreed(storage).then(
      answer => {
        if (live) setAgreed(current => current ?? answer)
      },
      () => undefined
    )
    return () => {
      live = false
    }
  }, [storage])
  const agree = useCallback((): void => {
    setAgreed(true)
    recordAgreement(storage).catch(() => undefined)
  }, [storage])
  return { agreed, agree }
}
