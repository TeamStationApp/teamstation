import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef
} from 'react'

import type {
  ScreenScope,
  ScreenScopeEvent,
  ScreenScopeListener
} from '../../common/gameSocket'
import {
  type ScreenScopeClient,
  ScreenScopeGate,
  type ScreenScopeNotice,
  type ScreenScopeSocket,
  type ScreenScopeTimers
} from '../../common/screenScope'
import { useSceneShown } from '../components/sceneShown'

/** One scope as a string, so two of them compare as values. */
export function screenScopeKey(scope: ScreenScope): string {
  if (scope.scope === 'event') return `event:${scope.gameId}`
  if (scope.scope === 'team') return `team:${scope.teamId}`
  if (scope.scope === 'group') return `group:${scope.kind}:${scope.id}`
  return scope.scope
}

function scopeOfKey(key: string): ScreenScope {
  if (key.startsWith('event:'))
    return { scope: 'event', gameId: key.slice('event:'.length) }
  if (key.startsWith('team:'))
    return { scope: 'team', teamId: key.slice('team:'.length) }
  if (key.startsWith('group:')) {
    const [, kind, ...id] = key.split(':')
    return {
      scope: 'group',
      kind: kind as 'division' | 'league' | 'node',
      id: id.join(':')
    }
  }
  return { scope: key as 'home' | 'schedule' }
}

interface Shared {
  key: string
  listeners: Set<ScreenScopeListener>
  release?: () => void
  /** The last answer the scope had: what a load that joins late is told. */
  answer?: ScreenScopeEvent
}

/**
 * The visible screen's one scope, held for each of the loads on it.
 *
 * A socket holds one scope, and a subscribe to another replaces it. Home has
 * three loads (its lists, the recent game, what is live), each read on its
 * own, so each has its own gate; they share the one subscription here.
 * A load that joins a scope already answered hears that answer, after the
 * call that joined it returns, as the gate expects of a socket.
 */
export class SharedScreenScope implements ScreenScopeSocket {
  private readonly socket: ScreenScopeSocket
  private shared: Shared | undefined

  constructor(socket: ScreenScopeSocket) {
    this.socket = socket
  }

  subscribeScope(
    scope: ScreenScope,
    listener: ScreenScopeListener
  ): () => void {
    const key = screenScopeKey(scope)
    let shared = this.shared
    if (shared?.key === key) {
      shared.listeners.add(listener)
      const answer = shared.answer
      const joined = shared
      if (answer != null)
        Promise.resolve()
          .then(() => {
            if (
              this.shared === joined &&
              joined.answer === answer &&
              joined.listeners.has(listener)
            )
              listener(answer)
          })
          .catch(() => undefined)
    } else {
      shared?.release?.()
      const fresh: Shared = { key, listeners: new Set([listener]) }
      shared = fresh
      this.shared = fresh
      try {
        fresh.release = this.socket.subscribeScope(scope, event => {
          this.heard(fresh, event)
        })
      } catch {
        // A platform with no socket: nothing will be acknowledged.
        this.heard(fresh, { type: 'stopped' })
      }
    }
    const held = shared
    return () => {
      if (!held.listeners.delete(listener)) return
      if (held.listeners.size > 0 || this.shared !== held) return
      this.shared = undefined
      held.release?.()
    }
  }

  private heard(shared: Shared, event: ScreenScopeEvent): void {
    if (this.shared !== shared) return
    if (event.type === 'resync') shared.answer = undefined
    else if (event.type !== 'changed') shared.answer = event
    for (const listener of [...shared.listeners]) listener(event)
  }
}

export interface ScreenScopeValue {
  socket?: ScreenScopeSocket
  scope?: ScreenScope
  /** The clock the loads' gates time their reads by: the platform's unless given. */
  timers?: ScreenScopeTimers
}

const ScreenScopeContext = createContext<ScreenScopeValue>({})

/** The scope a screen's loads read through, as the provider above gives it. */
export function useScreenScopeContext(): ScreenScopeValue {
  return useContext(ScreenScopeContext)
}

/**
 * Gives a subtree a scope other than the one above: the stack navigator
 * freezes it for a screen on its way out, and withholds it from a screen
 * drawn beneath a drag, whose subscribe would take the socket from the top.
 */
export function ScreenScopeValueProvider(props: {
  value: ScreenScopeValue
  children?: React.ReactNode
}): React.ReactElement {
  return (
    <ScreenScopeContext.Provider value={props.value}>
      {props.children}
    </ScreenScopeContext.Provider>
  )
}

export interface ScreenScopeProviderProps {
  /** None for a signed-out visitor: nothing is acknowledged. */
  socket?: ScreenScopeSocket
  /** The visible screen's scope; none for a screen that takes none. */
  scope?: ScreenScope
  /** For a test's clock; the platform's timers unless given. */
  timers?: ScreenScopeTimers
  children?: React.ReactNode
}

/**
 * Holds the visible route's scope on the socket, for as long as that route
 * is visible, and lets the screen's loads wait for it (`useScreenScope`).
 * A screen with no load to wait for, such as scoring, still holds its scope.
 */
export function ScreenScopeProvider(
  props: ScreenScopeProviderProps
): React.ReactElement {
  const { socket, timers, children } = props
  const shared = useMemo(
    () => (socket == null ? undefined : new SharedScreenScope(socket)),
    [socket]
  )
  const key = props.scope == null ? undefined : screenScopeKey(props.scope)
  const scope = useMemo(
    () => (key == null ? undefined : scopeOfKey(key)),
    [key]
  )
  useEffect(() => {
    if (shared == null || scope == null) return
    return shared.subscribeScope(scope, () => undefined)
  }, [shared, scope])
  const value = useMemo(
    () => ({ socket: shared, scope, timers }),
    [shared, scope, timers]
  )
  return (
    <ScreenScopeContext.Provider value={value}>
      {children}
    </ScreenScopeContext.Provider>
  )
}

/**
 * Runs one of the visible screen's loads when its scope allows. With
 * `passGameNotices`, a home or schedule notice that names one game alone does
 * not run it: a list of teams and divisions shows no game. Nor does a notice
 * `passes` lets go: a game's screen lets its own game's notice from a post
 * (`byPost`) pass, since that post's play frames already read it.
 *
 * Returns the function the screen calls wherever it called `load` before:
 * from `useNoticedRead`, a timer, or a socket's game frame. While
 * online with a socket, the first call holds the screen's scope and the
 * load waits for the server's `subscribed` (or three seconds); a later
 * `changed` runs it again at once, or, within `COALESCE_MS` of the last
 * read, once that much has passed. With no socket, no scope, or the client
 * offline, a call runs the load at once.
 *
 * `paint`, when given, runs first each time the screen enters its scope,
 * before any wait: it shows what the phone has stored (`client.cached`), so
 * the screen is not blank while the acknowledgement and the read are on
 * their way. On the web nothing is stored, and the screen keeps its loading
 * state until the read returns. The paint uses the same latest-request guard
 * as the load, so a load that started after it wins.
 *
 * A new `load` (its inputs changed) makes a new function, so a hook that
 * depends on it calls again.
 */
export function useScreenScope(
  load: () => Promise<void>,
  client?: ScreenScopeClient,
  paint?: () => Promise<void>,
  options: {
    /** The load shows no games: a notice of one game alone reads nothing. */
    passGameNotices?: boolean
    /** A notice the load has read already by another way: it reads nothing. */
    passes?: (notice: ScreenScopeNotice) => boolean
    /** The first read does not wait for the scope's acknowledgement. */
    readAtOnce?: boolean
  } = {}
): ScreenScopeRead {
  const passGameNotices = options.passGameNotices === true
  const readAtOnce = options.readAtOnce === true
  const latestPasses = useRef(options.passes)
  latestPasses.current = options.passes
  const { socket, scope, timers } = useContext(ScreenScopeContext)
  const latest = useRef(load)
  latest.current = load
  const latestPaint = useRef(paint)
  latestPaint.current = paint
  const shownNow = useRef(true)
  shownNow.current = useSceneShown()
  const gate = useMemo(
    () =>
      new ScreenScopeGate({
        load: async () => {
          await latest.current()
        },
        socket,
        client,
        // Covered, a screen reads nothing a notice names: it reads as it is
        // shown again, and the top may take no scope of its own to supersede
        // this one.
        passes: (notice: ScreenScopeNotice) =>
          !shownNow.current ||
          (passGameNotices && notice.gameId != null) ||
          latestPasses.current?.(notice) === true,
        readAtOnce,
        ...timers
      }),
    [socket, client, passGameNotices, readAtOnce, timers]
  )
  /** The gate and scope this render's function may act on, once mounted. */
  const live = useRef<
    { gate: ScreenScopeGate; scope?: ScreenScope } | undefined
  >(undefined)
  /** Whether that gate has entered that scope yet. */
  const entered = useRef(false)
  useEffect(() => {
    live.current = { gate, scope }
    return () => {
      gate.leave()
      live.current = undefined
      entered.current = false
    }
  }, [gate, scope])
  const read = useCallback(async (): Promise<void> => {
    // Unmounted, or a function an older render handed out.
    if (live.current?.gate !== gate || live.current.scope !== scope) return
    if (entered.current) {
      gate.refresh()
      return
    }
    entered.current = true
    latestPaint.current?.().catch(() => undefined)
    gate.enter(scope)
    // `load` is read through `latest`. It is a dependency so that a new one
    // makes a new function, and the hooks that call it ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gate, scope, load])
  return useMemo(
    () =>
      Object.assign(read, {
        alongside: async (other: () => Promise<void>): Promise<void> => {
          if (live.current?.gate !== gate) {
            await other()
            return
          }
          await gate.alongside(other)
        }
      }),
    [read, gate]
  )
}

/**
 * The function `useScreenScope` hands back: the load, when the scope allows,
 * and `alongside` for a read the screen makes by another way (a game's play
 * frame), which counts as a read for the scope's notices.
 */
export type ScreenScopeRead = (() => Promise<void>) & {
  alongside: (read: () => Promise<void>) => Promise<void>
}
