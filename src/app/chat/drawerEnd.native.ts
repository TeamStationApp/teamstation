import { useState } from 'react'
import {
  type AnimatedRef,
  scrollTo,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedRef,
  useDerivedValue,
  useSharedValue
} from 'react-native-reanimated'

import type { HistoryLift } from './ComposerLift.native'
import { atEndOf, shareOf } from './composerLiftModel'

/** A step the list has not made by now, it will not make. */
const GIVE_UP_MS = 2000
/** Too little to see, yet a scroll target the library has not sent before. */
const NUDGE = 0.01

/** What the list reads of the lift, together in one frame. */
interface DrawerFrame {
  /** The lift the drawer holds the field at, or null without a drawer. */
  floor: number | null
  /** Where a running ease takes it. */
  goal: number | null
  lift: number
  rest: number
  /** How far above the frame's foot the history ends with no lift at all. */
  base: number
  content: number
  viewport: number
}

/** A scroll of the list's own, and the lift its rows stand at after it. */
interface ListStep {
  to: number
  lift: number
  since: number
}

interface DrawerValues {
  view: AnimatedRef<any>
  offset: SharedValue<number>
  /** The offset the list opened at, read until its first scroll event. */
  openedAt: SharedValue<number>
  heard: SharedValue<boolean>
  frame: SharedValue<DrawerFrame | null>
  taken: SharedValue<number>
  share: SharedValue<number>
  /** The lift the list's room is for. */
  stand: SharedValue<number>
  /** The part of it that is the library's own keyboard padding. */
  padding: SharedValue<number>
  /** The room is the drawer's, and not yet the library's again. */
  owned: SharedValue<boolean>
  frozen: SharedValue<boolean>
  nudge: SharedValue<number>
  step: SharedValue<ListStep | null>
  /** Which frame of handing the list back this is, or 0. */
  stage: SharedValue<number>
  tick: SharedValue<number>
}

/** The history over an iPhone's drawer, all of it on the UI thread. */
function drawerWorklets(values: DrawerValues): {
  follow: (now: DrawerFrame) => void
  push: () => void
  scrolled: () => void
  handBack: (stage: number) => void
} {
  const {
    view,
    offset,
    openedAt,
    heard,
    frame,
    taken,
    share,
    stand,
    padding,
    owned,
    frozen,
    nudge,
    step,
    stage,
    tick
  } = values

  const offsetNow = (): number => {
    'worklet'
    return heard.value ? offset.value : openedAt.value
  }

  const begin = (now: DrawerFrame, from: number): void => {
    'worklet'
    // Handed back as far as its padding, or never taken: the library's
    // padding is what the keyboard still has the list at.
    if (!owned.value || stage.value > 1) padding.value = from - now.rest
    stage.value = 0
    step.value = null
    owned.value = true
    frozen.value = true
    stand.value = from
    taken.value = from
  }

  const aim = (lift: number): void => {
    'worklet'
    if (Math.abs(lift - stand.value) < 0.01) return
    stand.value = lift
    const by = share.value * (lift - taken.value)
    if (Math.abs(by) < 0.5) {
      step.value = null
      taken.value = lift
    } else step.value = { to: offsetNow() + by, lift, since: Date.now() }
  }

  const arrived = (): void => {
    'worklet'
    const due = step.value
    if (due == null || Math.abs(offsetNow() - due.to) > 1) return
    step.value = null
    taken.value = due.lift
  }

  const follow = (now: DrawerFrame): void => {
    'worklet'
    const before = frame.value
    frame.value = now
    if (before == null) return
    if (now.floor != null && before.floor == null) begin(now, now.floor)
    if (!owned.value) return
    const next = now.goal ?? now.floor ?? now.lift
    const unmoved = Math.abs(taken.value - before.lift) < 0.5
    if (step.value == null && unmoved && Math.abs(next - taken.value) >= 0.5)
      share.value = shareOf({ ...now, offset: offsetNow() }, taken.value, next)
    // The composer itself grew or shrank: the rows go with it at once.
    const grown = now.base - before.base
    if (Math.abs(grown) > 0.01 && atEndOf({ ...now, offset: offsetNow() }))
      step.value = {
        to: Math.max(0, (step.value?.to ?? offsetNow()) + grown),
        lift: step.value?.lift ?? taken.value,
        since: Date.now()
      }
    // The list has the lower of two places while the field moves between them,
    // so its own top edge never comes into view.
    if (stage.value === 0)
      aim(now.goal == null ? next : Math.min(next, stand.value))
    if (now.floor == null && step.value == null && stage.value === 0)
      stage.value = 1
  }

  /** Once a frame, until the list's new room and its scroll are native. */
  const push = (): void => {
    'worklet'
    const due = step.value
    const now = frame.value
    if (due == null || now == null) return
    const end = now.content - now.viewport + now.base + stand.value
    const to = Math.min(due.to, Math.max(0, end))
    if (to !== due.to) step.value = { ...due, to }
    if ((view as () => unknown)() != null) scrollTo(view, 0, to, false)
    arrived()
    if (step.value != null && Date.now() - due.since > GIVE_UP_MS) {
      step.value = null
      taken.value = due.lift
    }
    if (step.value == null && now.floor == null && owned.value) stage.value = 1
    tick.value += 1
  }

  const scrolled = (): void => {
    'worklet'
    heard.value = true
    arrived()
    const now = frame.value
    if (now == null || !owned.value || step.value != null) return
    if (Math.abs(taken.value - now.lift) < 0.5)
      share.value = atEndOf({ ...now, offset: offset.value }) ? 1 : 0
  }

  /**
   * Gives the list back to the library, whose padding is then the keyboard's
   * again. It takes that up as it thaws, and answers a change of the room by a
   * scroll unless frozen, so the two change hands a frame at a time, and the
   * room is never the smaller one in between.
   */
  const handBack = (at: number): void => {
    'worklet'
    const now = frame.value
    if (stage.value !== at || now == null) return
    const next = stand.value - now.rest
    const grows = next > padding.value + 0.01
    if (at === 1) {
      share.value = 0
      if (grows) frozen.value = false
      else padding.value = next
      stage.value = grows ? 2 : 4
    } else if (at === 2) {
      frozen.value = true
      stage.value = 3
    } else if (at === 3) {
      padding.value = next
      stage.value = 4
    } else if (at === 4) {
      owned.value = false
      frozen.value = false
      stage.value = 5
    } else {
      // The library sends no scroll target twice in a row, and these scrolls
      // were not its own: without a new one the next keyboard could leave the
      // rows where they are.
      nudge.value = NUDGE - nudge.value
      stage.value = 0
    }
  }

  return { follow, push, scrolled, handBack }
}

/** The list's side of an iPhone's drawer. */
export interface DrawerEnd {
  /** The list's end inset, less the library's own keyboard padding. */
  inset: SharedValue<number>
  frozen: SharedValue<boolean>
  view: AnimatedRef<any>
  offset: SharedValue<number>
  content: SharedValue<number>
  viewport: SharedValue<number>
  /** Where the list opened, which it need not report as a scroll. */
  opened: (offset: number) => void
}

/**
 * On iPhone the library moves the history with the keyboard, and the app moves
 * it with the drawer, the library frozen meanwhile. The rows ease by a
 * transform (`DrawerLift.rows`), written straight to the view on the frame
 * that moves the field. The list itself takes one step, last as the drawer
 * opens and first as it closes; its scroll event is heard on the UI thread in
 * the same turn, and takes the transform back by as much.
 */
export function useDrawerEnd(
  lift: HistoryLift | undefined
): DrawerEnd | undefined {
  const drawer = lift?.drawer
  const none = useSharedValue(0)
  const values: DrawerValues = {
    view: useAnimatedRef<any>(),
    offset: useSharedValue(0),
    openedAt: useSharedValue(0),
    heard: useSharedValue(false),
    frame: useSharedValue<DrawerFrame | null>(null),
    taken: drawer?.taken ?? none,
    share: drawer?.share ?? none,
    stand: useSharedValue(0),
    padding: useSharedValue(0),
    owned: useSharedValue(false),
    frozen: useSharedValue(false),
    nudge: useSharedValue(0),
    step: useSharedValue<ListStep | null>(null),
    stage: useSharedValue(0),
    tick: useSharedValue(0)
  }
  const content = useSharedValue(0)
  const viewport = useSharedValue(0)
  const { offset, openedAt, stand, padding, owned, nudge, step, stage, tick } =
    values
  const [{ follow, push, scrolled, handBack }] = useState(() =>
    drawerWorklets(values)
  )
  const floor = drawer?.floor
  const goal = drawer?.goal
  const raised = drawer?.lift
  const rest = drawer?.rest
  const end = lift?.end
  const inset = useDerivedValue(() => {
    if (end == null || raised == null || rest == null) return 0
    const own = owned.value ? stand.value - padding.value : rest.value
    return end.value - raised.value + own + nudge.value
  })
  useAnimatedReaction(
    (): DrawerFrame | null =>
      end == null ||
      floor == null ||
      goal == null ||
      raised == null ||
      rest == null
        ? null
        : {
            floor: floor.value,
            goal: goal.value?.floor ?? null,
            lift: raised.value,
            rest: rest.value,
            base: end.value - raised.value,
            content: content.value,
            viewport: viewport.value
          },
    now => {
      if (now != null) follow(now)
    }
  )
  useAnimatedReaction(
    () => offset.value,
    (now, before) => {
      if (before != null && now !== before) scrolled()
    }
  )
  // From a frame's own callback: a scroll made while mappers run is heard by
  // them only a frame later, and the rows would show both moves until then.
  useAnimatedReaction(
    () => ({ due: step.value != null, tick: tick.value }),
    now => {
      if (now.due) requestAnimationFrame(push)
    }
  )
  useAnimatedReaction(
    () => stage.value,
    now => {
      if (now === 0) return
      requestAnimationFrame(() => {
        'worklet'
        handBack(now)
      })
    }
  )
  const [list] = useState((): DrawerEnd => ({
    inset,
    frozen: values.frozen,
    view: values.view,
    offset,
    content,
    viewport,
    opened: at => {
      openedAt.value = at
    }
  }))
  return drawer == null ? undefined : list
}
