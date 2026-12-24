import type { ChatScreenEngine } from './screenEngine'

/**
 * The number a view must carry for what it holds to be shown: none while the
 * engine reads the conversation again, and `null` for an engine that never
 * holds one back.
 */
export type HoldDoubt = number | null | undefined

/** One conversation's hold, as the engine tells it. */
export interface ChatHold {
  /** What the engine answers now; nothing of it is kept here. */
  current: () => HoldDoubt
  /** Hears when the answer has changed. */
  subscribe: (listener: () => void) => () => void
  /** Whether the person is looking at the conversation. */
  front: () => boolean
  /** Where the focus rests, on the web, when what has it hides. */
  rest?: () => unknown
}

/** Whether what was drawn from the view numbered `from` may be shown. */
export function holdShows(doubt: HoldDoubt, from: number | undefined): boolean {
  return doubt === null || (doubt !== undefined && doubt === from)
}

/** What is never held back. */
export const NO_HOLD: ChatHold = {
  current: () => null,
  subscribe: () => () => {},
  front: () => true
}

/**
 * The hold on a conversation, made once for its screen. However many pieces
 * hear it, the engine has one listener, and they are told only of a change.
 */
export function chatHold(
  engine: Pick<ChatScreenEngine, 'doubtOf' | 'subscribe'>,
  conversationId: string,
  front: () => boolean,
  rest?: () => unknown
): ChatHold {
  const listeners = new Set<() => void>()
  let stop: (() => void) | undefined
  const current = (): HoldDoubt =>
    engine.doubtOf == null ? null : engine.doubtOf(conversationId)
  const listen = (): void => {
    let last = current()
    stop = engine.subscribe(() => {
      const next = current()
      if (next === last) return
      last = next
      for (const listener of [...listeners]) listener()
    })
  }
  return {
    current,
    front,
    rest,
    subscribe: listener => {
      if (engine.doubtOf == null) return () => {}
      listeners.add(listener)
      if (stop == null) listen()
      return () => {
        listeners.delete(listener)
        if (listeners.size > 0) return
        stop?.()
        stop = undefined
      }
    }
  }
}
