import { readFileSync } from 'node:fs'
import Module from 'node:module'
import { join } from 'node:path'

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { transform } from 'sucrase'

import type {
  ChatHistoryHandle,
  ChatHistoryKeyboard,
  ChatHistoryListProps
} from './chatHistoryListTypes'
import type {
  ComposerLift,
  ComposerLiftOptions,
  LiftMotion
} from './composerLiftModel'

/**
 * A phone's conversation over stand-ins for React Native,
 * keyboard-controller, Reanimated and Legend List, on a clock the test turns:
 * the lift and the history's end are the real modules, and each `frame` is
 * one frame of the UI thread. The scroll view is as late as a phone's: a new
 * inset is there for the next frame's scroll, and an offset is heard a frame
 * after it changed.
 *
 * Derived values, styles and reactions run as Reanimated's mappers do on a
 * phone (`mappers.native.ts`): once a frame, after every ease and frame
 * callback, and once in each native event. Setting a value, or a worklet React
 * schedules, runs none of them, so the first they see of an ease is its first
 * step. Each runs once, after those it reads a derived value of, and else in
 * the order they began: what a reaction sets is news to an earlier one only in
 * the next run.
 *
 * A timing to the value already there ends in the call that sets it, unless it
 * is `paced` (`valueSetter.ts`).
 *
 * Android's stand-in is kinder: there they run after a scheduled worklet too,
 * so an ease's first run is of its start.
 *
 * Styles and the list's inset reach the screen as Reanimated's do. A style of
 * only a transform and an opacity is written when it changes, and no commit
 * follows. Anything else waits for a commit, which waits while React has one in
 * hand (`hold`). React's commit mounts every style as it was when it began, and
 * changes only what differs from the mount before it. A scroll does not wait.
 *
 * On an iPhone keyboard-controller's chat scroll view is modelled too, since it
 * moves the rows with the keyboard: its padding, which it leaves alone while
 * frozen, and its scrolls, which go out with a commit and never twice to the
 * same place. A scroll is heard there as it happens, except by a mapper that
 * made it, which hears of it a frame later.
 *
 * The app's own native module does not wait either, and holds what it was told
 * until its marker shows the last stamp.
 *
 * Legend List sends a phone no `lastPositionUpdate`, only a browser. A list
 * that opens at its end scrolls there once its rows are measured, unless its
 * first guess was right (`silent`), and then says it has loaded. It has one
 * scroll in hand: a newer one settles the older one's promise at once, and an
 * animated one takes a step in each frame, before the frame draws. On an iPhone
 * an offset written without animation, or a finger, stops an animated scroll
 * where it is, and Legend List, still short of its target, does not settle it.
 * There the app's own worklets can start one in its place. Go to latest is such
 * a scroll on either phone, to the end as it is when it starts. Android's goes
 * on through an offset written meanwhile, no further than the room there is.
 */

/** Reanimated's own curve from (0, 0) to (1, 1), solved by halves. */
const bezierFn =
  (x1: number, y1: number, x2: number, y2: number) =>
  (progress: number): number => {
    const at = (a: number, b: number, t: number): number =>
      3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3
    let low = 0
    let high = 1
    for (let turn = 0; turn < 40; turn++) {
      const middle = (low + high) / 2
      if (at(x1, x2, middle) < progress) low = middle
      else high = middle
    }
    return progress >= 1 ? 1 : at(y1, y2, low)
  }

/** The app's own ease, as `presenceMotion` asks for it. */
export const easeOut = bezierFn(0.2, 0.9, 0.3, 1)

const GAP = 16
const HALF = GAP / 2
/** The gap between the composer's row and its drawer. */
const PANEL_GAP = 4
const CONTROLS = 52
const WINDOW = 800
/** The composer's `bottom` at rest, above a tab bar. */
export const REST = 100

interface Timing {
  timing: true
  to: number
  duration: number
  easing: (progress: number) => number
  reduceMotion: unknown
  done?: (finished: boolean) => void
  /** The most of its time it takes in one frame, when `paced`. */
  most?: number
}

interface Shared {
  value: unknown
}

interface Mapper {
  inputs: Set<Shared>
  /** What it is known to set: only a derived value says so. */
  output?: Shared
  dirty: boolean
  run: () => void
}

interface Place {
  y: number
  opacity: number
}

interface Lifted {
  name: string
  style: () => any
  shown: Place
  mounted: Place
  /** What Reanimated last wrote or asked a commit for. */
  asked: Place
}

/** The list's native tag. */
const LIST_TAG = 900
/** How long Android's animated scroll takes. */
const GLIDE_MS = 250

/** The keyboard and drawer as React knows them, and the conversation's frame. */
export interface PhoneState {
  active: boolean
  /** The picker is open. */
  panel: boolean
  returning: boolean
  handoff: boolean
  /** The software keyboard's height, as `keyboardDidShow` gave it. */
  keyboard: number | undefined
  /** The docked keyboard measured in this conversation. */
  dock: number | undefined
  /** An iPad's floating keyboard, once React has heard of it. */
  floating?: number
  canAttach: boolean
  rest: number
  /** How far the conversation's frame ends above the window's foot. */
  under: number
  controls: number
  /** What the composer asks for in the commit that brings it: the keyboard. */
  ask?: () => void
  content: number
  /** The chat is there to read: without it the screen has no list. */
  shown: boolean
}

const CLOSED: PhoneState = {
  active: true,
  panel: false,
  returning: false,
  handoff: false,
  keyboard: undefined,
  dock: undefined,
  canAttach: true,
  rest: REST,
  under: 0,
  controls: CONTROLS,
  content: 2000,
  shown: true
}

function viewportOf(
  state: PhoneState,
  height: number
): ComposerLiftOptions['viewport'] {
  const panel = state.panel || state.returning
  const handoff = panel && state.handoff
  const over = (keyboard: number): number => Math.max(0, keyboard - state.under)
  const overlap = handoff ? 0 : over(state.keyboard ?? 0)
  const composerBottom =
    panel || state.keyboard != null ? overlap + HALF : state.rest
  return {
    composerBottom,
    contentBottom: composerBottom + height + GAP,
    restBottom: state.rest,
    rideOffset: state.rest - HALF + state.under,
    dockedOverlap: state.dock == null ? undefined : over(state.dock),
    attachmentPanelHeight: Math.max(
      0,
      (state.dock == null ? 260 : over(state.dock)) -
        overlap -
        (handoff ? PANEL_GAP : 0)
    ),
    floatingKeyboardHeight: state.floating,
    softwareKeyboardOpen: state.keyboard != null,
    returningToKeyboard: state.returning
  }
}

/** One step of the field and what goes with it. */
export interface Step {
  /** The field's foot above the frame's foot. */
  foot: number
  /** The drawer's top above the frame's foot. */
  panelTop: number
  /** The foot of Go to latest and the notice above the frame's foot. */
  controls: number
  /** The last row's foot above the frame's foot. */
  rows: number
  /** How far below its place the list's own top edge is drawn. */
  listTop: number
  opacity: number
  historyOpacity: number
  leaving: boolean
  drawer: number
}

export interface Phone {
  lift: () => ComposerLift
  /** Commits a change of what React knows. */
  set: (change: Partial<PhoneState>) => Promise<void>
  /** React takes a commit in hand, and mounts it. */
  hold: () => void
  /** The frame it mounts in. */
  release: () => Step
  /** One 10 ms frame, or as many as `ms` holds; every step is returned. */
  run: (ms?: number) => Promise<Step[]>
  /** One frame, this long after the last. */
  frame: (ms: number) => Promise<Step>
  /**
   * Reanimated's own display link runs, as for a layout animation: it then
   * writes what the mappers of a frame changed only in the next one, and what
   * an event changed at once.
   */
  busy: (on: boolean) => void
  keyboard: (
    event: 'onStart' | 'onMove' | 'onInteractive' | 'onEnd',
    height: number,
    progress?: number
  ) => Promise<Step>
  /** Moves the keyboard from one height to another, a frame at a time. */
  slide: (from: number, to: number, end?: boolean) => Promise<Step[]>
  step: () => Step
  /**
   * The field's foot as the last keyboard event left it, before any frame:
   * what UIKit's keyboard animation carries.
   */
  told: () => number
  /** The id of a lifted view, which React's tree has with its place. */
  nativeId: (testID: string) => string | undefined
  list: () => Record<string, any>
  handle: () => ChatHistoryHandle
  history: () => ChatHistoryKeyboard
  /** The finger moves the list. */
  drag: (offset: number) => Promise<void>
  /** The offsets the hook wrote, and Legend's own scrolls. */
  writes: string[]
  /** Every change of the list's inset. */
  insets: number[]
  offset: () => number
  /** Lets Legend's held animated scroll end. */
  landLatest: () => Promise<void>
  /** Legend holds the scrolls it is asked for until the answer is called. */
  holdScrolls: () => () => void
  reduce: (reduced: boolean) => Promise<void>
  timers: () => number
  unmount: () => Promise<void>
  restore: () => void
  enabled: boolean[]
  /** The module as the app sees it. */
  native: {
    /** The names it was looked up by. */
    looked: string[]
    /** Its calls, by method. */
    calls: string[]
    /** It holds a view, and listens to frames. */
    holds: () => boolean
    /** The commits its marker asked Reanimated for. */
    marks: () => number
    /** The room under the last row on the screen itself. */
    room: () => number
  }
  /** How often a reaction, a style or a derived value began. */
  starts: () => number
  modules: { ComposerLift: any; ChatHistoryList: any }
}

/** A native module as Metro builds it: its worklets carry their closures. */
function workletsOf(path: string): string {
  // It has no types.
  const babel = require('@babel/core') as {
    transformSync: (source: string, options: object) => { code: string }
  }
  const { code } = babel.transformSync(readFileSync(path, 'utf8'), {
    filename: path,
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ['typescript', 'jsx'] },
    plugins: ['react-native-worklets/plugin']
  })
  return transform(code, {
    transforms: ['typescript', 'jsx', 'imports'],
    filePath: path
  }).code
}

export async function openPhone(
  options: {
    os?: 'android' | 'ios'
    state?: Partial<PhoneState>
    reduced?: boolean
    /** A binary without the app's native module, or one that places nothing. */
    module?: 'missing' | 'refuses'
    /** The list opens in its place with no scroll event: an iPhone's may. */
    silent?: boolean
    /** The hooks' modules as Metro builds them, each worklet with its closure. */
    compiled?: boolean
  } = {}
): Promise<Phone> {
  const os = options.os ?? 'android'
  let state: PhoneState = { ...CLOSED, ...options.state }
  let now = 1_000_000
  let reduced = options.reduced ?? false
  const saved = new Map<string, NodeJS.Module | undefined>()
  const load = (name: string, exports?: object): void => {
    const path = require.resolve(name)
    if (!saved.has(path)) saved.set(path, require.cache[path])
    if (exports == null) {
      Reflect.deleteProperty(require.cache, path)
      return
    }
    const module = new Module(path)
    module.filename = path
    module.loaded = true
    module.exports = exports
    require.cache[path] = module
  }

  // The clock: frames, eases, reactions and the long timers.
  const running = new Map<
    object,
    {
      animation: Timing
      from: number
      last: number
      spent: number
      set: (v: number) => void
    }
  >()
  let frames: Array<() => void> = []
  let toReact: Array<() => void> = []
  const mappers = new Set<Mapper>()
  const timers = new Map<number, { at: number; run: () => void }>()
  let timerId = 1e9
  const clock = {
    now: Date.now,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    raf: globalThis.requestAnimationFrame
  }
  Date.now = () => now
  globalThis.requestAnimationFrame = callback => {
    frames.push(() => {
      callback(now)
    })
    return 0
  }
  globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: any[]) => {
    if ((ms ?? 0) < 100) return clock.setTimeout(run, ms, ...rest)
    timers.set(++timerId, { at: now + ms!, run })
    return timerId
  }) as typeof globalThis.setTimeout
  globalThis.clearTimeout = id => {
    if (typeof id === 'number' && timers.delete(id)) return
    clock.clearTimeout(id as never)
  }

  /** The mapper whose reads are its inputs, as its closure's are. */
  let reading: Mapper | undefined
  const shared = (initial: unknown): Shared => {
    let current = initial
    const put = (next: unknown): void => {
      if (next === current) return
      current = next
      for (const mapper of mappers)
        if (mapper.inputs.has(self)) mapper.dirty = true
    }
    const self: Shared = {
      get value() {
        reading?.inputs.add(self)
        return current
      },
      set value(next: unknown) {
        const animation = next as Timing | null
        const old = running.get(self)
        running.delete(self)
        old?.animation.done?.(false)
        if (animation?.timing !== true) put(next)
        else if (animation.to === current && animation.most == null)
          animation.done?.(true)
        else
          running.set(self, {
            animation,
            from: current as number,
            last: now,
            spent: 0,
            set: put
          })
      }
    }
    return self
  }
  let mapping = false
  let onUI = false
  const asUI = (run: () => void): void => {
    const before = onUI
    onUI = true
    run()
    onUI = before
  }
  const flush = (): void => {
    if (mapping) return
    mapping = true
    const order = new Set<Mapper>()
    const add = (mapper: Mapper): void => {
      if (order.has(mapper)) return
      for (const other of mappers)
        if (
          other !== mapper &&
          other.output != null &&
          mapper.inputs.has(other.output)
        )
          add(other)
      order.add(mapper)
    }
    for (const mapper of mappers) add(mapper)
    asUI(() => {
      for (const mapper of order) {
        if (!mapper.dirty) continue
        mapper.dirty = false
        mapper.run()
      }
    })
    mapping = false
  }
  /** Reads count as inputs only here, not those of what the result sets off. */
  const readBy = <T>(mapper: Mapper, read: () => T): T => {
    const before = reading
    reading = mapper
    try {
      return read()
    } finally {
      reading = before
    }
  }
  let starts = 0
  /** Begun again when a worklet's closure changes, as Reanimated's hooks do. */
  const useMapper = (mapper: Mapper, ...worklets: object[]): void => {
    const captured = worklets.flatMap(worklet =>
      Object.values((worklet as { __closure?: object }).__closure ?? {})
    )
    const closure = React.useRef(captured)
    if (captured.some((one, at) => !Object.is(one, closure.current[at])))
      closure.current = captured
    const holds = closure.current
    React.useEffect(() => {
      starts += 1
      mappers.add(mapper)
      return () => {
        mappers.delete(mapper)
      }
    }, [mapper, holds])
  }
  const useReaction = (
    prepare: () => unknown,
    react: (value: any, before: any) => void
  ): void => {
    const latest = React.useRef({ prepare, react })
    latest.current = { prepare, react }
    const [mapper] = React.useState((): Mapper => {
      let before: unknown = null
      const self: Mapper = {
        inputs: new Set(),
        dirty: true,
        run: () => {
          const value = readBy(self, latest.current.prepare)
          latest.current.react(value, before)
          before = value
        }
      }
      return self
    })
    useMapper(mapper, prepare, react)
  }
  const useRead = (derive: () => unknown): Shared => {
    const latest = React.useRef(derive)
    latest.current = derive
    const [mapper] = React.useState(() => {
      const self: Mapper & { output: Shared } = {
        inputs: new Set(),
        output: shared(undefined),
        dirty: true,
        run: () => {
          self.output.value = readBy(self, latest.current)
        }
      }
      self.run()
      return self
    })
    useMapper(mapper, derive)
    return mapper.output
  }

  // The native scroll view.
  const native = { offset: 0, inset: 0 }
  const heard: Shared[] = []
  const viewportHeight = (): number => WINDOW - state.under
  const range = (): number =>
    Math.max(0, state.content - viewportHeight() + native.inset)
  const writes: string[] = []
  const insets: number[] = []
  let reported = 0
  /** The scroll view's own event, which it sends only as it moves. */
  const hear = (): void => {
    if (native.offset === reported) return
    reported = native.offset
    for (const offset of heard) offset.value = native.offset
    if (os !== 'ios') return
    flush()
    draw()
  }
  /** The way of an animated scroll. */
  let way: { from: number; to: number; at: number } | undefined
  const place = (y: number): void => {
    if (os === 'ios') way = undefined
    native.offset = y
  }
  const scrollView = {
    tag: LIST_TAG,
    scrollTo: ({ y, animated }: { y: number; animated?: boolean }) => {
      const to = Math.min(Math.max(0, y), range())
      if (os === 'ios' && animated === true) {
        way = { from: native.offset, to, at: now }
        return
      }
      if (to !== native.offset) place(to)
      if (os === 'ios') hear()
    }
  }
  const library = {
    padding: 0,
    height: 0,
    full: 0,
    sent: undefined as number | undefined,
    target: undefined as number | undefined,
    /** Where a change of the room last sent the list, and where it was then. */
    told: undefined as { to: number; from: number } | undefined
  }
  const libraryAtEnd = (): boolean =>
    native.offset + viewportHeight() >= state.content - 20
  const libraryPadding = (height: number): number =>
    library.full === 0
      ? height
      : (height / library.full) * (library.full - (REST - HALF + state.under))
  const libraryScroll = (y: number): void => {
    if (y === library.sent) return
    library.sent = y
    library.target = y
  }
  const libraryLast = (): number =>
    Math.max(0, state.content - viewportHeight() + insetNow())
  const useLibrary = (props: Record<string, any>): void => {
    const room: Shared = props.contentInsetEndAdjustment
    const freeze: Shared = props.freeze
    useReaction(
      () => room.value,
      (next: number, before: number | null) => {
        if (freeze.value === true || before == null || !libraryAtEnd()) return
        // One that has not moved since is still on its way there.
        const from = native.offset
        const at = library.told?.from === from ? library.told.to : from
        const to = Math.max(0, Math.min(at + next - before, libraryLast()))
        library.told = { to, from }
        libraryScroll(to)
      }
    )
    useReaction(
      () => freeze.value,
      (next, before) => {
        if (next === false && before === true)
          library.padding = libraryPadding(library.height)
      }
    )
    React.useLayoutEffect(() => {
      const handler: Record<string, (event: any) => void> = {
        onStart: ({ height }) => {
          if (height > 0) library.full = height
          if (freeze.value === true) return
          const y = native.offset - library.padding
          const atEnd = libraryAtEnd()
          library.padding = libraryPadding(height)
          libraryScroll(
            atEnd
              ? Math.min(Math.max(0, y + library.padding), libraryLast())
              : native.offset
          )
        },
        onMove: ({ height }) => {
          library.height = height
        },
        onInteractive: () => {},
        onEnd: ({ height }) => {
          library.height = height
          if (freeze.value !== true) library.padding = libraryPadding(height)
        }
      }
      handlers.add(handler)
      return () => {
        handlers.delete(handler)
      }
    }, [freeze])
  }
  /** Legend's scroll in hand, and where it is to arrive, if not at the end. */
  let scroll: { over: () => void; to?: number; retried?: boolean } | undefined
  let settling: Promise<void> | undefined
  const endScroll = (): void => {
    const last = scroll
    scroll = undefined
    way = undefined
    last?.over()
  }
  const glide = (): void => {
    if (way == null) return
    const share = Math.min(1, (now - way.at) / GLIDE_MS)
    const y = way.from + (way.to - way.from) * share
    // An iPhone bounds where the scroll goes as it starts, not its way there.
    native.offset = os === 'ios' ? y : Math.min(y, range())
    if (share < 1) return
    way = undefined
    if (os === 'android' || native.offset === (scroll?.to ?? range()))
      endScroll()
  }
  let listProps: Record<string, any> = {}
  const legend = {
    getNativeScrollRef: () => scrollView,
    getScrollableNode: () => scrollView,
    scrollToEnd: async (how?: { animated?: boolean }) => {
      writes.push(`list ${how?.animated === true ? 'animated' : 'at once'}`)
      endScroll()
      if (how?.animated === true)
        await new Promise<void>(resolve => {
          scroll = { over: resolve, retried: true }
          way = { from: native.offset, to: range(), at: now }
        })
      else native.offset = range()
    },
    scrollToOffset: async (how: { offset: number; animated?: boolean }) => {
      // Legend holds a scroll while it settles after its data changed.
      if (settling != null) await settling
      endScroll()
      // Legend goes no further than its content, the end inset included.
      const to = Math.min(Math.max(0, how.offset), range())
      if (how.animated === true)
        await new Promise<void>(resolve => {
          way = { from: native.offset, to, at: now }
          scroll = { over: resolve, to }
        })
      else native.offset = to
    },
    getState: () => ({
      scroll: native.offset,
      listen: () => () => {}
    })
  }

  const handlers = new Set<Record<string, (event: object) => void>>()
  const motion = new Set<(value: boolean) => void>()
  const enabled: boolean[] = []
  const controller = {
    setEnabled: (on: boolean) => {
      enabled.push(on)
    }
  }
  const animatedRef = (): unknown => {
    let node: unknown = null
    return Object.assign(
      (next?: unknown) => {
        if (next !== undefined) node = next
        return node
      },
      { current: null, observe: () => () => {} }
    )
  }
  const plain = (props: any): React.ReactElement =>
    React.createElement('div', null, props.children)

  // The lifted views on the screen, by tag, and what the native module was
  // told: it places that just before each frame draws, over anything else.
  const views = new Map<number, Lifted>()
  const moved = new Map<number, Place>()
  let scrolled: { inset: number; offset?: number } | undefined
  let mountedInset = 0
  let lastStamp = 0
  const looked: string[] = []
  const calls: string[] = []
  const holds = (): boolean => moved.size > 0 || scrolled != null
  const drop = (): void => {
    moved.clear()
    scrolled = undefined
  }
  let held: (() => void) | undefined
  /** React has a commit to make, or Reanimated one it put off for React's. */
  let owed = false
  let marks = 0
  let askedInset = 0
  let tags = 0
  let toldFoot = 0
  let busy = false
  const nativeIds = new Map<string, string | undefined>()
  const placeOf = (style: any): Place => ({
    y: style?.transform?.[0].translateY ?? 0,
    opacity: style?.opacity ?? 1
  })
  const AnimatedView = (props: any): React.ReactElement => {
    const [tag] = React.useState(() => (tags += 2))
    const styles: any[] = [props.style].flat(3)
    const latest = React.useRef(styles)
    latest.current = styles
    nativeIds.set(props.testID, props.nativeID)
    React.useImperativeHandle(props.ref, () => ({ tag }), [tag])
    React.useLayoutEffect(() => {
      const style = (): any =>
        latest.current.find(one => one != null && 'value' in one)?.value
      const name =
        props.testID ?? (props.pointerEvents === 'none' ? 'mark' : 'history')
      const place = placeOf(style())
      views.set(tag, {
        name,
        style,
        shown: place,
        mounted: place,
        asked: place
      })
      return () => {
        views.delete(tag)
        moved.delete(tag)
      }
    }, [tag, props.testID, props.pointerEvents])
    React.useLayoutEffect(() => {
      owed = true
    }, [props.nativeID])
    return plain(props)
  }
  const told = (mark: number, stamp: number, tag: number): boolean => {
    if (options.module === 'refuses') return false
    if (views.get(mark)?.name !== 'mark') return false
    if (tag !== LIST_TAG && !views.has(tag)) return false
    lastStamp = stamp
    return true
  }
  const ride = {
    move: (
      mark: number,
      stamp: number,
      tag: number,
      y: number,
      opacity: number,
      begin: boolean
    ) => {
      calls.push('move')
      if (!told(mark, stamp, tag)) return false
      if (begin || holds()) moved.set(tag, { y, opacity })
      else views.get(tag)!.shown = { y, opacity }
      return true
    },
    scroll: (
      mark: number,
      stamp: number,
      tag: number,
      inset: number,
      offset: number,
      begin: boolean
    ) => {
      calls.push('scroll')
      if (!told(mark, stamp, tag)) return false
      if (offset >= 0) writes.push(`end ${Math.round(offset * 100) / 100}`)
      if (begin || holds())
        scrolled = { inset, offset: offset >= 0 ? offset : scrolled?.offset }
      else {
        native.inset = inset
        if (offset >= 0) scrollView.scrollTo({ y: offset })
      }
      return true
    },
    release: () => {
      calls.push('release')
      drop()
      return true
    }
  }
  /**
   * Reanimated writes a style of these alone straight to its view, even while
   * React holds a commit (`ANDROID_SYNCHRONOUSLY_UPDATE_UI_PROPS`).
   */
  const isDirect = (style: any): boolean =>
    Object.keys(style ?? {}).every(
      key => key === 'transform' || key === 'opacity'
    )
  /** What a commit made now puts on the screen: React's has every view. */
  const commitOf = (some = [...views.values()]): (() => void) => {
    const places = some.map(view => [view, placeOf(view.style())] as const)
    const inset = insetNow()
    const target = library.target
    library.target = undefined
    return () => {
      for (const [view, place] of places) {
        const { y, opacity } = view.mounted
        if (y !== place.y || opacity !== place.opacity) view.shown = place
        view.mounted = place
      }
      if (inset !== mountedInset) native.inset = inset
      mountedInset = inset
      if (target != null) place(target)
    }
  }
  const draw = (): void => {
    const batch: Lifted[] = []
    for (const view of views.values()) {
      const place = placeOf(view.style())
      const { y, opacity } = view.asked
      if (y === place.y && opacity === place.opacity) continue
      view.asked = place
      if (isDirect(view.style())) view.shown = place
      else batch.push(view)
      if (view.name === 'mark') marks += 1
    }
    const asks =
      batch.length > 0 || insetNow() !== askedInset || library.target != null
    askedInset = insetNow()
    if (held != null) owed ||= asks
    else if (owed) {
      owed = false
      commitOf()()
    } else if (asks) commitOf(batch)()
    for (const [tag, place] of moved) {
      const view = views.get(tag)
      if (view != null) view.shown = place
    }
    if (scrolled != null) {
      native.inset = scrolled.inset
      if (scrolled.offset != null) scrollView.scrollTo({ y: scrolled.offset })
      scrolled.offset = undefined
    }
    const mark = [...views.values()].find(view => view.name === 'mark')
    if (mark?.shown.y === lastStamp) drop()
    // Heard in the turn that mounted it, and what follows is drawn with it.
    if (os === 'ios') hear()
  }

  load('react-native', {
    Platform: { OS: os },
    View: plain,
    findNodeHandle: (node: { tag?: number }) => node.tag ?? null,
    TurboModuleRegistry: {
      get: (name: string) => {
        looked.push(name)
        return options.module === 'missing' ? null : ride
      }
    },
    AccessibilityInfo: {
      isReduceMotionEnabled: async () => reduced,
      addEventListener: (_: string, listener: (value: boolean) => void) => {
        motion.add(listener)
        return { remove: () => motion.delete(listener) }
      }
    }
  })
  const builder: Record<string, () => unknown> = {
    duration: () => builder,
    easing: () => builder,
    reduceMotion: () => builder
  }
  load('react-native-reanimated', {
    __esModule: true,
    default: { View: AnimatedView },
    ReduceMotion: { Never: 'never' },
    Easing: { bezierFn, bezier: () => ({}) },
    FadeIn: builder,
    FadeOut: builder,
    FadingTransition: class {
      built = builder
      static duration = (): unknown => builder
    },
    LinearTransition: builder,
    useSharedValue: (initial: unknown) =>
      React.useState(() => shared(initial))[0],
    useDerivedValue: useRead,
    useAnimatedStyle: useRead,
    useAnimatedReaction: useReaction,
    useAnimatedRef: () => React.useState(animatedRef)[0],
    useScrollOffset: (_: unknown, offset?: Shared) => {
      React.useEffect(() => {
        if (offset != null) heard.push(offset)
        return () => {
          heard.length = 0
        }
      }, [offset])
    },
    scrollTo: (
      view: () => typeof scrollView,
      _x: number,
      y: number,
      animated: boolean
    ) => {
      writes.push(`end ${Math.round(y * 100) / 100}`)
      view().scrollTo({ y, animated })
    },
    withTiming: (
      to: number,
      config: Pick<Timing, 'duration' | 'easing' | 'reduceMotion'>,
      done?: Timing['done']
    ): Timing => {
      if (config.reduceMotion !== 'never') throw new Error('asks the system')
      return { timing: true, to, ...config, done }
    }
  })
  load('react-native-worklets', {
    isUIRuntime: () => onUI,
    scheduleOnUI: (run: (...args: any[]) => void, ...args: any[]) => {
      asUI(() => {
        run(...args)
      })
      if (os === 'android') flush()
    },
    scheduleOnRN: (run: (...args: any[]) => void, ...args: any[]) => {
      toReact.push(() => {
        run(...args)
      })
    }
  })
  load('react-native-keyboard-controller', {
    useGenericKeyboardHandler: (handler: any) => {
      React.useLayoutEffect(() => {
        handlers.add(handler)
        return () => {
          handlers.delete(handler)
        }
      }, [handler])
    },
    useReanimatedKeyboardAnimation: () => ({}),
    useKeyboardController: () => controller,
    KeyboardController: { isVisible: () => false },
    KeyboardEvents: { addListener: () => ({ remove: () => {} }) },
    KeyboardProvider: plain
  })
  load('@legendapp/list/keyboard', {
    KeyboardAwareLegendList: React.forwardRef(
      (props: Record<string, unknown>, ref: React.Ref<unknown>) => {
        listProps = props
        React.useImperativeHandle(ref, () => legend)
        // On Android it is always frozen.
        useLibrary(props)
        return null
      }
    ),
    useKeyboardScrollToEnd: ({
      listRef
    }: {
      listRef: { current: ChatHistoryHandle | null }
    }) => {
      const freeze = React.useState(() => shared(false))[0]
      return {
        freeze,
        scrollMessageToEnd: async (how: { animated: boolean }) => {
          writes.push('library')
          freeze.value = true
          // The app's own ends at once: its scroll is still on its way.
          listRef.current?.scrollToEnd({ animated: how.animated })
          await Promise.resolve()
          freeze.value = false
        }
      }
    }
  })
  load('../components/pacedMotion', {
    ONE_FRAME: 17,
    paced: (animation: Timing, most: number): Timing => ({ ...animation, most })
  })
  load('../theme/ThemeContext', {
    useTheme: () => ({ rem: (n: number) => n * 16, spaceXsRem: 0.25 })
  })
  for (const name of [
    '../components/presenceMotion',
    '../components/useMotionPreference',
    '../components/keyboardControllerOwner.native',
    '../screens/SearchDock.native',
    './composerLiftModel',
    './composerRide.native',
    './ComposerLift.native',
    './drawerEnd.native',
    './ChatHistoryList.native'
  ])
    load(name)
  if (options.compiled === true)
    for (const name of [
      './composerRide.native.ts',
      './drawerEnd.native.ts',
      './ComposerLift.native.tsx',
      './ChatHistoryList.native.tsx'
    ]) {
      const path = require.resolve(name)
      const module = new Module(path) as NodeJS.Module & {
        _compile: (code: string, path: string) => void
      }
      module.filename = path
      module.paths = [join(process.cwd(), 'node_modules')]
      require.cache[path] = module
      module._compile(workletsOf(path), path)
      module.loaded = true
    }
  const modules = {
    ComposerLift: await import('./ComposerLift.native'),
    ChatHistoryList: await import('./ChatHistoryList.native')
  }

  // The screen's part: what it hands the lift and the list, and the layout
  // that follows a commit.
  let lift: ComposerLift
  let keyboard: ChatHistoryKeyboard
  let drawer = 0
  let change: (next: PhoneState) => void = () => {}
  const handle = React.createRef<ChatHistoryHandle>()
  function Screen(): React.ReactElement {
    const [shown, setShown] = React.useState(state)
    change = setShown
    const [size, setSize] = React.useState({
      height: CONTROLS,
      drawer: 0
    })
    const viewport = viewportOf(shown, size.height)
    const drawn = shown.canAttach && (shown.panel || shown.returning)
    lift = modules.ComposerLift.useComposerLift({
      viewport,
      size,
      drawn,
      active: shown.active
    })
    drawer = drawn || lift.drawerLeaving ? lift.drawerHeight + PANEL_GAP : 0
    const share = drawer
    const { onBandLayout, bandRef, beforeKeyboard } = lift
    // The composer's own effects come first, and the band's layout event after.
    React.useLayoutEffect(() => {
      if (bandRef == null || shown.ask == null) return
      const height = shown.controls + share
      const band: object = { getBoundingClientRect: () => ({ height }) }
      bandRef.current = band as never
      beforeKeyboard(shown.ask)
    }, [shown.ask])
    React.useLayoutEffect(() => {
      const height = shown.controls + share
      const event = { nativeEvent: { layout: { height } } }
      onBandLayout(event as never, share)
      setSize(before =>
        Math.abs(height - share - (before.height - before.drawer)) < 0.5
          ? before
          : { height, drawer: share }
      )
    }, [shown.controls, share, onBandLayout])
    keyboard = modules.ChatHistoryList.useChatHistoryKeyboard({
      closedClearance: REST + GAP,
      keyboardOffset: REST - HALF,
      attachmentHandoff: shown.handoff && (shown.panel || shown.returning),
      active: shown.active,
      lift: lift.history
    })
    const noop = (): void => {}
    const props: ChatHistoryListProps<string> = {
      listRef: handle,
      testID: 'chat-message-history',
      data: [],
      keyOf: id => id,
      renderItem: id => React.createElement('div', { key: id }),
      extraData: undefined,
      header: null,
      footer: null,
      estimatedItemSize: 64,
      estimatedListSize: { width: 390, height: WINDOW },
      style: undefined,
      contentContainerStyle: undefined,
      keyboardShouldPersistTaps: 'handled',
      onScroll: noop,
      onScrollBeginDrag: noop,
      onScrollEndDrag: noop,
      onMomentumScrollBegin: noop,
      onMomentumScrollEnd: noop,
      onLayout: noop,
      onContentSizeChange: noop,
      keyboard: keyboard.listProps
    }
    const faded = {
      fade: lift.fade,
      children: shown.shown
        ? React.createElement(
            modules.ChatHistoryList.ChatHistoryList<string>,
            props
          )
        : React.createElement('div')
    }
    const lifted = (
      testID: string,
      motion: LiftMotion | undefined
    ): React.ReactElement =>
      React.createElement(modules.ComposerLift.LiftedView, {
        key: testID,
        testID,
        lift: motion
      })
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(modules.ComposerLift.FadedHistory, faded),
      lifted('band', lift.raised),
      lifted('controls', lift.raised),
      lifted('panel', lift.panel)
    )
  }

  const look = (): Step => {
    const shown = (name: string): Place =>
      [...views.values()].find(view => view.name === name)?.shown ??
      placeOf(undefined)
    const band = shown('band')
    const foot = lift.bandBottom + drawer - band.y
    return {
      foot,
      panelTop: foot - shown('panel').y,
      controls: lift.controlsBottom - shown('controls').y,
      rows:
        native.offset + viewportHeight() - state.content - shown('history').y,
      listTop: shown('history').y,
      opacity: band.opacity,
      historyOpacity: shown('history').opacity,
      leaving: lift.drawerLeaving,
      drawer
    }
  }
  const step = (): Step => {
    if (!busy) draw()
    return look()
  }
  const insetNow = (): number =>
    (listProps.contentInsetEndAdjustment as { value: number }).value +
    library.padding
  const takeInset = (): void => {
    const inset = insetNow()
    if (insets.at(-1) !== inset) insets.push(inset)
    // The native view keeps its offset when its inset shrinks.
    if (!busy) draw()
  }
  /** What the UI thread asked of React, and the commits it makes. */
  const settle = async (): Promise<void> => {
    await act(async () => {
      while (toReact.length > 0) {
        const asked = toReact
        toReact = []
        for (const run of asked) run()
        await Promise.resolve()
      }
    })
    if (os === 'android') flush()
    takeInset()
  }
  const frame = async (ms = 10): Promise<Step> => {
    now += ms
    if (busy) draw()
    hear()
    const due = frames
    frames = []
    for (const [target, one] of [...running]) {
      const { animation, from, set } = one
      one.spent += Math.min(now - one.last, animation.most ?? Infinity)
      one.last = now
      const progress = Math.min(1, one.spent / animation.duration)
      set(from + (animation.to - from) * animation.easing(progress))
      if (progress < 1) continue
      if (running.get(target) === one) running.delete(target)
      set(animation.to)
      animation.done?.(true)
    }
    for (const run of due) run()
    glide()
    flush()
    await act(async () => {
      for (const [id, timer] of [...timers])
        if (timer.at <= now) {
          timers.delete(id)
          timer.run()
        }
    })
    await settle()
    return step()
  }

  const host = document.createElement('div')
  document.body.append(host)
  const root: Root = createRoot(host)
  await act(async () => {
    root.render(React.createElement(Screen))
  })
  const layout = async (): Promise<void> => {
    await act(async () => {
      listProps.onLayout({
        nativeEvent: { layout: { height: viewportHeight() } }
      })
      listProps.onContentSizeChange(390, state.content)
    })
  }
  /** A new list opens at its end, and says that it has loaded. */
  const openList = async (): Promise<void> => {
    await layout()
    await settle()
    await frame()
    native.offset = range()
    if (options.silent ?? os === 'ios') reported = native.offset
    await act(async () => {
      listProps.onLoad?.({ elapsedTimeInMs: 0 })
    })
    await frame()
  }
  await openList()

  const phone: Phone = {
    lift: () => lift,
    set: async next => {
      const before = state
      state = { ...state, ...next }
      await act(async () => {
        change(state)
      })
      if (state.shown && !before.shown) {
        endScroll()
        library.padding = 0
        await openList()
      } else if (
        state.shown &&
        (before.content !== state.content || before.under !== state.under)
      )
        await layout()
      await settle()
    },
    hold: () => {
      held = commitOf()
    },
    release: () => {
      // Reanimated's own commits go on with the frame after the mount.
      held?.()
      const mounted = step()
      held = undefined
      return mounted
    },
    run: async (ms = 10) => {
      const steps: Step[] = []
      for (let at = 0; at < ms; at += 10) steps.push(await frame())
      return steps
    },
    keyboard: async (event, height, progress) => {
      for (const handler of [...handlers]) {
        asUI(() => {
          handler[event]({ height, progress: progress ?? (height > 0 ? 1 : 0) })
        })
        flush()
        draw()
      }
      toldFoot = lift.bandBottom + drawer - (lift.raised?.y?.value ?? 0)
      return await frame()
    },
    slide: async (from, to, end = true) => {
      const steps = [await phone.keyboard('onStart', to)]
      const full = Math.max(from, to)
      for (let at = 1; at <= 10; at++) {
        const height = from + ((to - from) * at) / 10
        steps.push(await phone.keyboard('onMove', height, height / full))
      }
      if (end) steps.push(await phone.keyboard('onEnd', to))
      return steps
    },
    frame,
    busy: on => {
      busy = on
    },
    step,
    told: () => toldFoot,
    nativeId: testID => nativeIds.get(testID),
    list: () => listProps,
    handle: () => handle.current!,
    history: () => keyboard,
    drag: async offset => {
      if (os === 'android' && way != null) {
        // Legend tries a scroll to the end again, at once, when a finger cut
        // it short of there.
        if (scroll?.retried === true)
          setTimeout(() => {
            native.offset = range()
          }, 100)
        endScroll()
      }
      // An iPhone's finger can hold the list past an end that has come nearer.
      const last = os === 'ios' ? Math.max(range(), native.offset) : range()
      place(Math.min(Math.max(0, offset), last))
      await frame()
    },
    writes,
    insets,
    offset: () => native.offset,
    holdScrolls: () => {
      let go = (): void => {}
      settling = new Promise(resolve => {
        go = resolve
      })
      return () => {
        settling = undefined
        go()
      }
    },
    landLatest: async () => {
      await act(async () => {
        if (scroll != null) native.offset = range()
        endScroll()
        await Promise.resolve()
      })
      await settle()
    },
    reduce: async next => {
      reduced = next
      await act(async () => {
        for (const tell of motion) tell(next)
      })
    },
    timers: () => timers.size,
    unmount: async () => {
      await act(async () => {
        root.unmount()
      })
    },
    restore: () => {
      host.remove()
      Date.now = clock.now
      globalThis.setTimeout = clock.setTimeout
      globalThis.clearTimeout = clock.clearTimeout
      globalThis.requestAnimationFrame = clock.raf
      for (const [path, module] of saved) {
        if (module != null) require.cache[path] = module
        else Reflect.deleteProperty(require.cache, path)
      }
    },
    enabled,
    native: {
      looked,
      calls,
      holds,
      marks: () => marks,
      room: () => native.inset
    },
    starts: () => starts,
    modules
  }
  return phone
}

/** The largest move between one step and the next. */
export function largestMove(steps: Step[]): number {
  let most = 0
  for (let at = 1; at < steps.length; at++)
    most = Math.max(most, Math.abs(steps[at].foot - steps[at - 1].foot))
  return most
}

/**
 * Opens the keyboard as Android's controller does: React hears of its end at
 * the start. An iPhone sends the same events, and its app the same news.
 */
export async function showKeyboard(
  phone: Phone,
  height = 300
): Promise<Step[]> {
  const steps = [await phone.keyboard('onStart', height)]
  await phone.set({
    keyboard: height,
    dock: height,
    returning: false,
    panel: false
  })
  steps.push(phone.step())
  for (let at = 1; at <= 10; at++)
    steps.push(await phone.keyboard('onMove', (height * at) / 10, at / 10))
  steps.push(await phone.keyboard('onEnd', height))
  return [...steps, ...(await phone.run(30))]
}

/** Closes it the same way. */
export async function hideKeyboard(
  phone: Phone,
  height = 300,
  change: Partial<PhoneState> = {}
): Promise<Step[]> {
  const steps = [await phone.keyboard('onStart', 0)]
  await phone.set({ keyboard: undefined, ...change })
  steps.push(phone.step())
  for (let at = 9; at >= 0; at--)
    steps.push(await phone.keyboard('onMove', (height * at) / 10, at / 10))
  steps.push(await phone.keyboard('onEnd', 0))
  return [...steps, ...(await phone.run(30))]
}
