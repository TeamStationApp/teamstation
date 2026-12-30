import { useCallback, useEffect, useRef, useState } from 'react'

import type { AttachmentRef } from '../../common/chatContent'
import { lstrings, sprintf } from '../locales/strings'
import type { ChatFileOps } from './AttachmentView'
import type { ChatHold } from './chatHold'
import { type PhotoAction, photosOf } from './chatPhotoModel'
import type { HandedOver, PhotoSaving } from './chatPhotos'
import type { MessageView } from './engine/apply'
import { type HeldFile, type OpenedMedia, openedMediaOf } from './openedMedia'
import type { ChatScreenEngine } from './screenEngine'

/**
 * The message menu's work with a message's photos: Save to Photos, Download
 * and Copy photo. Each opens all of them and hands them over together, for as
 * long as the engine stands by the view they were asked for from. Leaving the
 * conversation does not stop it.
 */

/** How many photos are opened at once, and what they may measure together. */
const AT_ONCE = 3
export const OPENING_BYTES = 48 * 1024 * 1024

/** Work that takes longer than this says so. */
export const SLOW_MS = 1000

/** How long a failure stays over the newest message, as the app's toast does. */
export const FAILURE_MS = 5000

type Engine = Pick<
  ChatScreenEngine,
  'view' | 'subscribe' | 'openAttachment' | 'blockRevision' | 'live' | 'keep'
>

/**
 * Opens photos in their order and holds them all, or none: a phone has a file
 * three times over in memory while it opens it, so one larger than the limit
 * is opened alone.
 */
export async function openPhotos(
  store: Pick<OpenedMedia, 'acquire'>,
  photos: AttachmentRef[],
  signal: AbortSignal
): Promise<HeldFile[]> {
  const opened: HeldFile[] = []
  const stop = new AbortController()
  const leave = (): void => {
    stop.abort()
  }
  signal.addEventListener('abort', leave)
  if (signal.aborted) leave()
  let failed: { error: unknown } | undefined
  let next = 0
  let running = 0
  let bytes = 0
  await new Promise<void>(resolve => {
    const more = (): void => {
      while (
        failed == null &&
        !stop.signal.aborted &&
        next < photos.length &&
        running < AT_ONCE &&
        (running === 0 || bytes + photos[next].size <= OPENING_BYTES)
      ) {
        const at = next++
        const { size } = photos[at]
        running += 1
        bytes += size
        store
          .acquire(photos[at], stop.signal)
          .then(
            held => {
              opened[at] = held
            },
            (error: unknown) => {
              failed ??= { error }
              leave()
            }
          )
          .finally(() => {
            running -= 1
            bytes -= size
            more()
          })
      }
      if (running === 0) resolve()
    }
    more()
  })
  signal.removeEventListener('abort', leave)
  if (signal.aborted) failed ??= { error: new Error('No longer wanted') }
  if (failed == null) return opened
  for (const held of opened) held?.release()
  throw failed.error
}

/** How a photo action ended, for the screen, or the app, to tell. */
export interface PhotoOutcome {
  action: PhotoAction
  conversationId: string
  photos: number
  result: 'done' | 'refused' | 'failed'
}

/** What an outcome says to the person, of one photo or of several. */
export function photoWords(outcome: PhotoOutcome): string {
  const { action, photos, result } = outcome
  if (result === 'refused') return lstrings.chat_photos_refused
  const [one, several] =
    action === 'downloadPhotos'
      ? result === 'done'
        ? [lstrings.chat_photo_downloaded, lstrings.chat_photos_downloaded]
        : [
            lstrings.chat_photo_download_failed,
            lstrings.chat_photos_download_failed
          ]
      : result === 'done'
        ? [lstrings.chat_photo_saved, lstrings.chat_photos_saved]
        : [lstrings.chat_photo_save_failed, lstrings.chat_photos_save_failed]
  return photos === 1 ? one : sprintf(several, photos)
}

/** What runs, by its message and action, whatever screen began it. */
const underWay = new WeakMap<object, Map<string, Promise<void>>>()

export function usePhotoActions(given: {
  engine: Engine
  files: ChatFileOps
  hold: ChatHold
  conversationId: string
  saving: PhotoSaving
  /** Hears each end but a copy's, which whoever started it hears. */
  onEnd: (outcome: PhotoOutcome) => void
}): {
  /** Something has been under way for a while. */
  slow: boolean
  /**
   * Starts an action at once, inside the press. Rejects when it failed; the
   * same one under way is answered with, and nothing more is started.
   */
  start: (action: PhotoAction, message: MessageView) => Promise<void>
} {
  const latest = useRef(given)
  latest.current = given
  const [slowOnes, setSlowOnes] = useState(0)
  const live = useRef(false)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  const start = useCallback(
    async (action: PhotoAction, message: MessageView): Promise<void> => {
      const { engine, files, hold, conversationId, saving } = latest.current
      let runs = underWay.get(engine)
      if (runs == null) underWay.set(engine, (runs = new Map()))
      const key = `${conversationId} ${message.id} ${action}`
      const same = runs.get(key)
      if (same != null) {
        await same
        return
      }
      const doubt = hold.current()
      const may = (): boolean =>
        doubt !== undefined &&
        hold.current() === doubt &&
        engine.live !== false &&
        engine
          .view(conversationId)
          ?.messages.find(({ id }) => id === message.id)?.status === 'ok'
      const stop = new AbortController()
      const look = (): void => {
        if (!may()) stop.abort()
      }
      const photos = photosOf(message)
      let held: HeldFile[] = []
      const work = async (): Promise<HandedOver> =>
        await saving[action]({
          photos,
          may: () => !stop.signal.aborted && may(),
          open: async () => {
            const store = openedMediaOf(engine, files)
            held = await openPhotos(store, photos, stop.signal)
            return held.map(({ file }) => file.uri)
          }
        })
      const copies = action === 'copyPhoto'
      let slow = false
      const timer = setTimeout(() => {
        // A copy's own button says that it is under way.
        slow = !copies && live.current
        if (slow) setSlowOnes(count => count + 1)
      }, SLOW_MS)
      const unsubscribe = engine.subscribe(look)
      // The chat is read on after its screen has gone, and a deletion heard.
      const leave = engine.keep?.(conversationId)
      let result: PhotoOutcome['result'] = 'failed'
      const run = (async () => {
        try {
          const came = await work()
          result = came === 'stopped' ? 'failed' : came
        } catch {
          result = 'failed'
        } finally {
          clearTimeout(timer)
          unsubscribe()
          leave?.()
          for (const one of held) one.release()
          runs.delete(key)
          if (slow && live.current) setSlowOnes(count => count - 1)
        }
        if (copies) {
          if (result !== 'done') throw new Error('The photo was not copied')
          return
        }
        latest.current.onEnd({
          action,
          conversationId,
          photos: photos.length,
          result
        })
      })()
      runs.set(key, run)
      await run
    },
    []
  )
  return { slow: slowOnes > 0, start }
}
