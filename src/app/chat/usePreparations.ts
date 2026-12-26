import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { MAX_ATTACHMENTS } from '../../common/chatContent'
import { lstrings } from '../locales/strings'
import { attachmentProblem } from './chatComposeModel'
import type { PickedFile, PrepareFiles, StagedFile } from './chatFileTypes'
import { nextPreparation, stageFiles } from './chatWorkspaceModel'

/** Files on their way into a draft: one pick, drop or paste. */
export interface Preparation {
  id: number
  /** The first file's name, where it is known before it is read. */
  name?: string
  /** `failed`: a file could not be read, and may be asked for again. */
  status: 'running' | 'failed'
  retry: () => void
  /** Stops one that runs, and puts away one that failed. */
  cancel: () => void
}

/** What a refusal says of itself, as opposed to a file that could not be read. */
function refusal(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined
  const { message } = error
  return message === lstrings.chat_attachment_limit ||
    message === lstrings.chat_camera_permission ||
    message === lstrings.chat_camera_unavailable ||
    message.includes('too large')
    ? message
    : undefined
}

/** Which pick a staged file came from. */
const pickOf = (file: StagedFile): number => parseInt(file.stagedId, 10)

/** The draft with a pick's files in it, in the order the picks were made. */
export function placeStaged(
  picked: readonly StagedFile[],
  preparation: number,
  files: readonly PickedFile[]
): StagedFile[] {
  const later = picked.findIndex(file => pickOf(file) > preparation)
  const at = later < 0 ? picked.length : later
  return [
    ...picked.slice(0, at),
    ...stageFiles(preparation, files),
    ...picked.slice(at)
  ]
}

export interface PreparationsOptions {
  conversationId: string
  /** What is staged now. */
  staged: () => readonly StagedFile[]
  /** Whether the draft takes a file now. */
  takes: () => boolean
  /** Whether it still does once the files have been read. */
  stillTakes: () => boolean
  onStaged: (staged: StagedFile[]) => void
  /** Says why a file was refused, or nothing as a new pick begins. */
  onProblem: (message: string | undefined) => void
}

export interface Preparations {
  list: readonly Preparation[]
  /** Whether a file is being prepared at this moment. */
  running: () => boolean
  prepare: PrepareFiles
  /** Stops and forgets them all. */
  drop: () => void
  /** The draft was sent: what failed goes with it. */
  sent: () => void
}

/**
 * The files being prepared for a draft, one pick after another. Each can be
 * stopped, which lets the next begin at once, and a failed one asked for again.
 */
export function usePreparations(options: PreparationsOptions): Preparations {
  const { conversationId } = options
  const latest = useRef(options)
  latest.current = options
  const [list, setList] = useState<readonly Preparation[]>([])
  const now = useRef<readonly Preparation[]>(list)
  const stops = useRef(new Map<number, AbortController>())
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const change = useCallback((next: readonly Preparation[]): void => {
    now.current = next
    setList(next)
  }, [])
  const running = useCallback(
    () => now.current.some(one => one.status === 'running'),
    []
  )
  const stop = useCallback((): void => {
    for (const one of stops.current.values()) one.abort()
    stops.current.clear()
    queue.current = Promise.resolve()
  }, [])
  const drop = useCallback((): void => {
    stop()
    if (now.current.length > 0) change([])
  }, [stop, change])
  const sent = useCallback((): void => {
    if (now.current.length > 0) drop()
  }, [drop])
  useEffect(() => {
    drop()
    return stop
  }, [conversationId, drop, stop])

  const start = useCallback(
    (id: number, ...[work, asked = {}]: Parameters<PrepareFiles>): void => {
      if (asked.picker === true && running()) return
      if (!latest.current.takes()) {
        latest.current.onProblem(lstrings.chat_attachment_blocked)
        return
      }
      const controller = new AbortController()
      const { signal } = controller
      stops.current.set(id, controller)
      const forget = (): void => {
        stops.current.delete(id)
        change(now.current.filter(one => one.id !== id))
      }
      const entry: Preparation = {
        id,
        name: asked.name,
        status: 'running',
        retry: () => {
          start(id, work, asked)
        },
        cancel: () => {
          controller.abort()
          forget()
        }
      }
      change(
        now.current.some(one => one.id === id)
          ? now.current.map(one => (one.id === id ? entry : one))
          : [...now.current, entry]
      )
      latest.current.onProblem(undefined)
      const stopped = new Promise<undefined>(resolve => {
        signal.addEventListener('abort', () => {
          resolve(undefined)
        })
      })
      const room = (): number =>
        MAX_ATTACHMENTS - latest.current.staged().length
      const read = async (): Promise<
        { files: PickedFile[] } | { error: unknown }
      > => {
        try {
          return { files: await work(room(), signal) }
        } catch (error) {
          return { error }
        }
      }
      // The system picker must open in its trusted activation turn. Drops
      // still start in queue order with the current remaining capacity.
      const begun = asked.picker === true ? read() : undefined
      queue.current = queue.current.then(async () => {
        if (signal.aborted) return
        const outcome = await Promise.race([begun ?? read(), stopped])
        // Stopped, it may still answer: nobody waits for that any more.
        if (outcome == null || signal.aborted) return
        const { staged, stillTakes, onStaged, onProblem } = latest.current
        if ('error' in outcome) {
          const said = refusal(outcome.error)
          if (said != null) {
            forget()
            onProblem(said)
            return
          }
          stops.current.delete(id)
          change(
            now.current.map(one =>
              one.id === id ? { ...one, status: 'failed' as const } : one
            )
          )
          return
        }
        forget()
        if (!stillTakes()) {
          // A picker left without a choice was refused nothing.
          if (outcome.files.length > 0)
            onProblem(lstrings.chat_attachment_blocked)
          return
        }
        const problem = attachmentProblem(
          outcome.files.map(file => ({
            fileName: file.fileName,
            size: file.bytes.length
          })),
          room()
        )
        if (problem != null) onProblem(problem)
        else if (outcome.files.length > 0)
          onStaged(placeStaged(staged(), id, outcome.files))
      })
    },
    [change, running]
  )
  const prepare = useCallback<PrepareFiles>(
    (work, asked) => {
      start(nextPreparation(), work, asked)
    },
    [start]
  )
  return useMemo(
    () => ({ list, running, prepare, drop, sent }),
    [list, running, prepare, drop, sent]
  )
}
