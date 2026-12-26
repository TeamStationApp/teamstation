import { useRef, useState } from 'react'
import {
  type AnimatedRef,
  ReduceMotion,
  scrollTo,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedRef,
  useDerivedValue,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { isUIRuntime, scheduleOnUI } from 'react-native-worklets'

import {
  atEndOf,
  FOLLOW_THRESHOLD,
  SENT_MS,
  shareOf,
  STILL_MS
} from './composerLiftModel'

/** A step the list has not made by now, it will not make. */
const GIVE_UP_MS = 2000
/** Too little to see, yet a scroll target the library has not sent before. */
const NUDGE = 0.01
/**
 * A jump that has not ended by now was stopped, which the library never says,
 * and a finger that has not moved for as long has left without a word.
 */
const LOST_MS = 1000
/**
 * How the rows give up their part in a drawer's ease: as slowly at first as a
 * jump's scroll and done before it, so that they never go against it.
 */
const APART_MS = 200
const apartEase = (progress: number): number => {
  'worklet'
  return progress * progress * (3 - 2 * progress)
}

type Read<T> = Readonly<Pick<SharedValue<T>, 'value'>>

/** What the list reads of an iPhone's lift. */
export interface DrawerLift {
  /** How far above the frame's foot the history ends with no lift at all. */
  base: Read<number>
  /** The lift the drawer holds the field at, or null without a drawer. */
  floor: Read<number | null>
  /** Where a running ease of it ends. */
  goal: Read<{ floor: number } | null>
  lift: Read<number>
  /** The keyboard is on its way. */
  moving: Read<boolean>
  places: Read<{ rest: number; reduced: boolean }>
}

/** What the list reads of the lift and of itself, together in one frame. */
interface DrawerFrame {
  /** The lift the drawer holds the field at, or null without a drawer. */
  floor: number | null
  /** Where a running ease takes it. */
  goal: number | null
  lift: number
  moving: boolean
  rest: number
  base: number
  offset: number
  content: number
  viewport: number
  reduced: boolean
  /** Counts what else there is to look at again. */
  tick: number
}

/**
 * Who has the list while the drawer does not. Its offset has one owner at a
 * time: the reader's finger, the flick that follows it, a jump to a place, or
 * a scroll to the end. Each takes it from the one before, and none of them is
 * written against.
 */
interface Hold {
  by: 'finger' | 'flick' | 'place' | 'end'
  id: number
  since: number
  /** It is known to be over. */
  over: boolean
  /** How far short of the end a scroll to the end stops. */
  short: number
}

/** A scroll of the list's own, and the lift its rows stand at after it. */
interface ListStep {
  /** The offset it ends at, or the end of the list, wherever that is by then. */
  to: number | 'end'
  lift: number
  since: number
}

interface DrawerValues {
  view: AnimatedRef<any>
  offset: SharedValue<number>
  /** The list has told where it is. */
  heard: SharedValue<boolean>
  content: SharedValue<number>
  viewport: SharedValue<number>
  /** When the screen last sent the reader to the end. */
  sentAt: SharedValue<number>
  frame: SharedValue<DrawerFrame | null>
  /** The lift the list itself has its rows at. */
  taken: SharedValue<number>
  /** How far the rows go for each point of the field, from none to all. */
  share: SharedValue<number>
  /** The lift the list's room is for. */
  stand: SharedValue<number>
  /** The part of it that is the library's own keyboard padding. */
  padding: SharedValue<number>
  /** The room is the drawer's, and not yet the library's again. */
  owned: SharedValue<boolean>
  frozen: SharedValue<boolean>
  step: SharedValue<ListStep | null>
  nudge: SharedValue<number>
  /** It is not the one the library's last scroll was worked out with. */
  spare: SharedValue<boolean>
  /** Which frame of handing the list back this is, or 0. */
  stage: SharedValue<number>
  /** Where the list was as the library had it back. */
  thawedAt: SharedValue<number>
  tick: SharedValue<number>
  /** Null while the list is the drawer's, or the library's. */
  hold: SharedValue<Hold | null>
  /** The drawer has gone on without the list since it was taken. */
  gave: SharedValue<boolean>
  /** The end inset the list had as it was taken. */
  had: SharedValue<number>
  /** When the list last moved. */
  movedAt: SharedValue<number>
  /** Where a scroll to the end was last sent, null for nowhere yet, and when. */
  aimed: SharedValue<number | null>
  aimedAt: SharedValue<number>
  /** What the list's owner left of the rows' transform, on its way to nothing. */
  apart: SharedValue<number>
}

/** The history over an iPhone's drawer, all of it on the UI thread. */
function drawerWorklets(values: DrawerValues): {
  follow: (now: DrawerFrame) => void
  push: () => void
  handBack: (stage: number) => void
  watch: () => void
  sent: (animated: boolean) => void
  placed: () => void
  dragged: () => void
  letGo: (target: number | undefined) => void
  mounted: () => void
  opened: (at: number) => void
  beginJump: (id: number) => void
  endJump: (id: number) => void
} {
  const {
    view,
    offset,
    heard,
    content,
    viewport,
    sentAt,
    frame,
    taken,
    share,
    stand,
    padding,
    owned,
    frozen,
    nudge,
    spare,
    step,
    stage,
    thawedAt,
    tick,
    hold,
    gave,
    had,
    movedAt,
    aimed,
    aimedAt,
    apart
  } = values

  const offsetNow = (): number => {
    'worklet'
    return offset.value
  }

  const sentNow = (): boolean => {
    'worklet'
    return Date.now() - sentAt.value < SENT_MS
  }

  /** The lift the drawer, or what takes over from it, ends at. */
  const nextOf = (now: DrawerFrame): number => {
    'worklet'
    return now.goal ?? now.floor ?? now.lift
  }

  /** The offset of the list's end with this lift. */
  const endWith = (now: DrawerFrame, lift: number): number => {
    'worklet'
    return Math.max(0, now.content - now.viewport + now.base + lift)
  }

  /** Someone else has the list now: an offset written would go against them. */
  const heldNow = (): boolean => {
    'worklet'
    const held = hold.value
    if (held == null || held.over) return false
    const age = Date.now() - held.since
    const still = Math.min(age, Date.now() - movedAt.value)
    if (held.by === 'flick') return still < STILL_MS
    // One at rest as a motion starts lets go of the list, as on Android.
    if (held.by === 'finger') return still < (gave.value ? LOST_MS : STILL_MS)
    if (held.by === 'place') return age < LOST_MS
    const now = frame.value
    if (now == null || age >= GIVE_UP_MS) return false
    const to = endWith(now, nextOf(now)) - held.short
    return Math.abs(offsetNow() - to) > 1
  }

  /** The list is somebody's from here: a step still due is not made. */
  const take = (by: Hold['by'], id = 0, short = 0): void => {
    'worklet'
    const now = frame.value
    hold.value = { by, id, since: Date.now(), over: false, short }
    gave.value = gave.value && owned.value
    had.value =
      now == null ? 0 : now.base + (owned.value ? taken.value : now.lift)
    aimed.value =
      now == null
        ? null
        : endWith(now, owned.value ? stand.value : now.lift) - short
    aimedAt.value = Date.now()
    sentAt.value = 0
    // The list never took it, so it needs the room it had.
    if (step.value != null) stand.value = Math.max(stand.value, taken.value)
    step.value = null
    tick.value += 1
  }

  const free = (): void => {
    'worklet'
    hold.value = null
    gave.value = false
  }

  /** Where the step goes, by the list as it is now. */
  const targetOf = (due: ListStep): number => {
    'worklet'
    const base = frame.value?.base ?? 0
    const end = content.value - viewport.value + base + stand.value
    return Math.max(0, due.to === 'end' ? end : Math.min(due.to, end))
  }

  const begin = (rest: number, from: number): void => {
    'worklet'
    const taking = !owned.value || stage.value > 1
    stage.value = 0
    // Still the drawer's: the list is where it was, or on its last step.
    if (!taking) return
    // The library's padding is what the keyboard still has the list at.
    padding.value = from - rest
    step.value = null
    owned.value = true
    frozen.value = true
    stand.value = from
    taken.value = from
    gave.value = false
    if (hold.value != null && frame.value != null)
      had.value = frame.value.base + from
  }

  const aim = (lift: number): void => {
    'worklet'
    // With no step due the list has its rows there, or one was dropped.
    const there = step.value != null || Math.abs(lift - taken.value) < 0.5
    if (there && Math.abs(lift - stand.value) < 0.01) return
    stand.value = lift
    const by = share.value * (lift - taken.value)
    if (Math.abs(by) < 0.5 && !sentNow()) {
      step.value = null
      taken.value = lift
    } else {
      // A message's own scroll may not have landed yet, or lands after this.
      const to = sentNow() ? 'end' : offsetNow() + by
      step.value = { to, lift, since: Date.now() }
    }
  }

  /**
   * The list is somebody else's, and takes no step. Rows that a step was to put
   * in their place ease back to it instead. The room goes once out of view, and
   * comes as the drawer has landed: the library has heard by then that it is
   * frozen, and answers no change of it with a scroll.
   */
  const giveWay = (
    next: number,
    easing: boolean,
    list: DrawerFrame,
    /** The lift the rows were last drawn for. */
    lift: number
  ): void => {
    'worklet'
    if (
      Math.abs(next - stand.value) >= 0.01 ||
      Math.abs(next - taken.value) >= 0.5
    )
      gave.value = true
    if (share.value !== 0 && Math.abs(next - taken.value) >= 0.5) {
      const off = apart.value + share.value * (taken.value - lift)
      share.value = 0
      apart.value = list.reduced ? 0 : off
      if (apart.value !== 0)
        apart.value = withTiming(0, {
          duration: APART_MS,
          easing: apartEase,
          reduceMotion: ReduceMotion.Never
        })
    }
    const last = endWith(list, next)
    if (next > stand.value ? !easing : list.offset <= last + 1)
      stand.value = next
    taken.value = stand.value
  }

  /**
   * The drawer has the list again. If it went on meanwhile, nobody is left past
   * the end, and a reader at the end the list had goes to the one it has now.
   * They go by the list's own scroll, which has the list for as long.
   */
  const takeBack = (now: DrawerFrame, easing: boolean): void => {
    'worklet'
    const held = hold.value
    if (held == null) return
    // At the end the list still has, they go on with it.
    const at = offsetNow()
    const next = nextOf(now)
    const isAt = (lift: number): boolean => {
      'worklet'
      return (
        held.by === 'end' &&
        !gave.value &&
        Math.abs(at - endWith(now, lift) + held.short) <= 1
      )
    }
    const there = isAt(taken.value)
    if (!there && heldNow()) return
    if (!gave.value) {
      // Or they are at the one the drawer leaves already.
      const early = !there && isAt(next)
      free()
      if (there) sentAt.value = Date.now()
      if (early) {
        stand.value = next
        taken.value = next
      }
      return
    }
    if (easing) return
    const last = endWith(now, next)
    const grown = Math.max(0, now.base + next - had.value)
    const follows = at >= last - grown - FOLLOW_THRESHOLD
    const to = Math.min(last, follows ? at + grown : at)
    if (held.by !== 'end' && Math.abs(to - at) > 1) {
      take('end', held.id, last - to)
      aimed.value = null
      return
    }
    free()
    stand.value = next
    taken.value = next
  }

  const arrived = (): void => {
    'worklet'
    const due = step.value
    if (due == null || Math.abs(offsetNow() - targetOf(due)) > 1) return
    step.value = null
    taken.value = due.lift
  }

  /** The library's padding is what it last had the rows at. */
  const settle = (rest: number): void => {
    'worklet'
    stand.value = taken.value
    padding.value = taken.value - rest
  }

  const follow = (now: DrawerFrame): void => {
    'worklet'
    const before = frame.value
    frame.value = now
    if (before == null) return
    const scrolled = now.offset !== before.offset
    if (scrolled) {
      heard.value = true
      movedAt.value = Date.now()
    }
    // The first frame that shows the floor has it on its way already, by
    // however long that frame took: the rows stand where the last one was.
    if (now.floor != null && before.floor == null) begin(now.rest, before.lift)
    // The library works out a scroll of its own for this keyboard.
    if (now.moving && !before.moving && !frozen.value) spare.value = false
    if (!owned.value) return
    const next = nextOf(now)
    // A keyboard that starts while the library is still frozen is lost on it:
    // the list is the app's again until that keyboard has landed.
    if (
      stage.value > 0 &&
      frozen.value &&
      Math.abs(next - taken.value) >= 0.5
    ) {
      if (stage.value === 3) settle(now.rest)
      stage.value = 0
    }
    if (scrolled) arrived()
    const list = { ...now, offset: offsetNow() }
    const mine = stage.value === 0
    const easing = now.goal != null || now.moving
    // One that is over before the drawer moves leaves nothing to make up.
    if (mine && !gave.value) takeBack(list, easing)
    const away = hold.value != null
    // Sent to the end from further up: the rows go with the field from here.
    if (mine && scrolled && share.value === 0 && sentNow() && atEndOf(list))
      share.value = 1
    if (
      mine &&
      !away &&
      step.value == null &&
      Math.abs(taken.value - before.lift) < 0.5
    ) {
      if (Math.abs(next - taken.value) >= 0.5)
        share.value = shareOf(list, taken.value, next)
      else if (scrolled) share.value = atEndOf(list) ? 1 : 0
    }
    // The composer itself grew or shrank: the rows go with it at once.
    const grown = now.base - before.base
    if (away && Math.abs(grown) > 0.01) gave.value = true
    if (!away && Math.abs(grown) > 0.01 && atEndOf(list)) {
      const to = step.value?.to ?? offsetNow()
      step.value = {
        to: to === 'end' ? to : Math.max(0, to + grown),
        lift: step.value?.lift ?? taken.value,
        since: Date.now()
      }
    }
    // The list has the lower of two places while the field moves between them,
    // so its own top edge never comes into view.
    if (mine && away) {
      giveWay(next, easing, list, before.lift)
      if (gave.value) takeBack(list, easing)
    } else if (mine) aim(easing ? Math.min(next, stand.value) : next)
    if (
      mine &&
      now.floor == null &&
      step.value == null &&
      !now.moving &&
      !gave.value
    )
      stage.value = 1
  }

  /** Once a frame, until the list's new room and its scroll are native. */
  const push = (): void => {
    'worklet'
    const due = step.value
    const now = frame.value
    if (due == null || now == null) return
    const to = targetOf(due)
    if (due.to !== 'end' && to !== due.to) step.value = { ...due, to }
    if ((view as () => unknown)() != null) scrollTo(view, 0, to, false)
    arrived()
    if (step.value != null && Date.now() - due.since > GIVE_UP_MS) {
      step.value = null
      taken.value = due.lift
    }
    if (step.value == null && now.floor == null && !now.moving && owned.value)
      stage.value = 1
    tick.value += 1
  }

  /**
   * Once a frame while somebody has the drawer's list, so that it is heard when
   * they are done. A scroll to the end goes on to where the end is by now, and
   * once more if it stopped on the way.
   */
  const watch = (): void => {
    'worklet'
    const held = hold.value
    const now = frame.value
    if (held == null || now == null) return
    tick.value += 1
    if (held.by !== 'end' || !heldNow()) return
    const to = endWith(now, nextOf(now)) - held.short
    // The room for it comes as the drawer has landed.
    if (to > endWith(now, stand.value) + 1) return
    const quiet =
      Date.now() - Math.max(movedAt.value, aimedAt.value) >= STILL_MS
    if (!quiet && aimed.value != null && Math.abs(to - aimed.value) <= 1) return
    aimed.value = to
    aimedAt.value = Date.now()
    if ((view as () => unknown)() != null) scrollTo(view, 0, to, true)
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
    // Thawed, the library may scroll, and the last stage has it do so. Whoever
    // has the list is done first, and what moved under them needs nothing made
    // up.
    if ((at === 1 || at === 5) && heldNow()) {
      if (at === 5) {
        taken.value = now.lift
        thawedAt.value = offsetNow()
      }
      tick.value += 1
      return
    }
    const next = stand.value - now.rest
    const grows = next > padding.value + 0.01
    if (at === 1) {
      share.value = 0
      if (grows) frozen.value = false
      else padding.value = next
      stage.value = grows ? 2 : 4
    } else if (at === 2) {
      frozen.value = true
      // A keyboard that started while it was thawed was the library's own.
      taken.value = now.lift
      stage.value = 3
    } else if (at === 3) {
      settle(now.rest)
      stage.value = 4
    } else if (at === 4) {
      owned.value = false
      frozen.value = false
      thawedAt.value = offsetNow()
      stage.value = 5
    } else {
      // The library sends no scroll target twice in a row, and these scrolls
      // were not its own: without a new one the next keyboard could leave the
      // rows where they are. One that has started since the thaw may have, so
      // the list is sent where the library would have it.
      const by = now.lift - taken.value
      if (Math.abs(by) < 0.5) {
        // For a reader further up it scrolls nothing now, and one nudge has to
        // last until it does: a second would take the first one back.
        const stays = atEndOf({ ...now, offset: offsetNow() })
        if (stays || !spare.value) nudge.value = NUDGE - nudge.value
        spare.value = !stays
      } else {
        const list = { ...now, offset: thawedAt.value }
        const to = thawedAt.value + by * shareOf(list, taken.value, now.lift)
        if (to !== thawedAt.value) {
          take('end', 0, endWith(now, now.lift) - to)
          scrollTo(view, 0, to, true)
        }
      }
      stage.value = 0
    }
  }

  /** A step still due ends where that scroll does, or it would undo it. */
  const sent = (animated: boolean): void => {
    'worklet'
    if (animated) {
      take('end')
      return
    }
    const by = hold.value?.by
    if ((by === 'finger' || by === 'flick') && heldNow()) return
    if (by != null) {
      free()
      apart.value = 0
    }
    sentAt.value = Date.now()
    if (step.value != null) step.value = { ...step.value, to: 'end' }
  }

  /** The screen put the reader somewhere at once, which ends any scroll. */
  const placed = (): void => {
    'worklet'
    const by = hold.value?.by
    if (by === 'end' || by === 'place')
      hold.value = { ...hold.value!, over: true, by: 'place' }
    sentAt.value = 0
    step.value = null
    const now = frame.value
    if (now != null && !atEndOf({ ...now, offset: offsetNow() }))
      share.value = 0
    tick.value += 1
  }

  const dragged = (): void => {
    'worklet'
    take('finger')
  }

  /** `target` is where the list comes to rest by itself. */
  const letGo = (target: number | undefined): void => {
    'worklet'
    const by = hold.value?.by
    if (by === 'place' || by === 'end') return
    if (by == null) take('finger')
    const now = frame.value
    // One that comes to rest at the end, or bounces there, is the drawer's.
    const flung =
      now == null ||
      target == null ||
      (Math.abs(target - offsetNow()) > 1 &&
        target < endWith(now, now.rest) - 1)
    hold.value = {
      ...hold.value!,
      by: 'flick',
      since: Date.now(),
      over: !flung
    }
    tick.value += 1
  }

  /** What was read of an earlier list says nothing of this one. */
  const mounted = (): void => {
    'worklet'
    heard.value = false
    sentAt.value = 0
    free()
    step.value = null
    apart.value = 0
    taken.value = stand.value
  }

  const opened = (at: number): void => {
    'worklet'
    if (!heard.value) offset.value = at
  }

  const beginJump = (id: number): void => {
    'worklet'
    take('place', id)
  }

  const endJump = (id: number): void => {
    'worklet'
    // The jump's last scroll is heard of a frame after it.
    requestAnimationFrame(() => {
      'worklet'
      const held = hold.value
      if (held?.by !== 'place' || held.id !== id) return
      hold.value = { ...held, over: true }
      tick.value += 1
    })
  }

  return {
    follow,
    push,
    handBack,
    watch,
    sent,
    placed,
    dragged,
    letGo,
    mounted,
    opened,
    beginJump,
    endJump
  }
}

/** The list's side of an iPhone's drawer. */
export interface DrawerEnd {
  /** The rows' transform: how far below their place the list is drawn. */
  rows: SharedValue<number>
  /** The list's end inset, less the library's own keyboard padding. */
  inset: SharedValue<number>
  frozen: SharedValue<boolean>
  view: AnimatedRef<any>
  offset: SharedValue<number>
  content: SharedValue<number>
  viewport: SharedValue<number>
  /** The screen sent the reader to the end, at once or by a scroll. */
  sent: (animated: boolean) => void
  /** The screen put the reader at an offset at once. */
  placed: () => void
  /** A list is there, the first or one that takes an earlier one's place. */
  mounted: () => void
  /** Where the list opened, which it need not report as a scroll. */
  opened: (offset: number) => void
  /** The reader began a drag. */
  dragged: () => void
  /** The finger left the list, which comes to rest at this offset. */
  letGo: (target: number | undefined) => void
  /** As the Android list's own (`HistoryEnd`). */
  jump: () => () => void
}

/**
 * On iPhone the library moves the history with the keyboard, and the app moves
 * it with the drawer, the library frozen meanwhile. The rows ease by a
 * transform, written straight to the view on the frame that moves the field.
 * The list itself takes one step, last as the drawer opens and first as it
 * closes; its scroll event is heard on the UI thread in the same turn, and
 * takes the transform back by as much.
 *
 * All of it is one derived value, and what the screen takes of it is derived
 * from that. Reanimated runs these once a frame or event, each after those it
 * reads, but knows nothing of what a reaction sets: that would reach the rows
 * a frame late.
 */
export function useDrawerEnd(lift: DrawerLift): DrawerEnd {
  const content = useSharedValue(0)
  const viewport = useSharedValue(0)
  const values: DrawerValues = {
    view: useAnimatedRef<any>(),
    offset: useSharedValue(0),
    heard: useSharedValue(false),
    content,
    viewport,
    sentAt: useSharedValue(0),
    frame: useSharedValue<DrawerFrame | null>(null),
    taken: useSharedValue(0),
    share: useSharedValue(0),
    stand: useSharedValue(0),
    padding: useSharedValue(0),
    owned: useSharedValue(false),
    frozen: useSharedValue(false),
    nudge: useSharedValue(0),
    spare: useSharedValue(false),
    step: useSharedValue<ListStep | null>(null),
    stage: useSharedValue(0),
    thawedAt: useSharedValue(0),
    tick: useSharedValue(0),
    hold: useSharedValue<Hold | null>(null),
    gave: useSharedValue(false),
    had: useSharedValue(0),
    movedAt: useSharedValue(0),
    aimed: useSharedValue<number | null>(null),
    aimedAt: useSharedValue(0),
    apart: useSharedValue(0)
  }
  const {
    offset,
    taken,
    share,
    stand,
    padding,
    owned,
    frozen,
    nudge,
    step,
    stage,
    tick,
    hold,
    apart
  } = values
  const [worklets] = useState(() => drawerWorklets(values))
  const { follow, push, handBack, watch } = worklets
  const { base, floor, goal, lift: raised, moving, places } = lift
  // Every value read by name here, `follow`'s own too: a change of one that
  // only the worklets read would run nothing.
  const place = useDerivedValue(() => {
    const now: DrawerFrame = {
      floor: floor.value,
      goal: goal.value?.floor ?? null,
      lift: raised.value,
      moving: moving.value,
      rest: places.value.rest,
      base: base.value,
      offset: offset.value,
      content: content.value,
      viewport: viewport.value,
      reduced: places.value.reduced,
      tick: tick.value
    }
    // React's render works out the first value, before there is a frame.
    if (isUIRuntime()) follow(now)
    // The library compares the inset exactly: a last bit off is a change.
    const room = owned.value ? stand.value - padding.value : now.rest
    const own = Math.abs(room - now.rest) < 0.001 ? now.rest : room
    return {
      rows: apart.value + share.value * (taken.value - now.lift),
      inset: now.base + own + nudge.value,
      frozen: frozen.value
    }
  })
  const rows = useDerivedValue(() => place.value.rows)
  const inset = useDerivedValue(() => place.value.inset)
  const held = useDerivedValue(() => place.value.frozen)
  // From a frame's own callback: a scroll made while mappers run is heard by
  // them only a frame later, and the rows would show both moves until then.
  useAnimatedReaction(
    () => ({ due: step.value != null, tick: tick.value }),
    now => {
      if (now.due) requestAnimationFrame(push)
    }
  )
  useAnimatedReaction(
    () => ({ stage: stage.value, tick: tick.value }),
    now => {
      if (now.stage === 0) return
      requestAnimationFrame(() => {
        'worklet'
        handBack(now.stage)
      })
    }
  )
  useAnimatedReaction(
    () => ({
      watched: hold.value != null && (owned.value || stage.value > 0),
      tick: tick.value
    }),
    now => {
      if (now.watched) requestAnimationFrame(watch)
    }
  )
  const jumps = useRef(0)
  const [list] = useState((): DrawerEnd => ({
    rows,
    inset,
    frozen: held,
    view: values.view,
    offset,
    content,
    viewport,
    sent: animated => {
      scheduleOnUI(worklets.sent, animated)
    },
    placed: () => {
      scheduleOnUI(worklets.placed)
    },
    mounted: () => {
      scheduleOnUI(worklets.mounted)
    },
    opened: at => {
      scheduleOnUI(worklets.opened, at)
    },
    dragged: () => {
      scheduleOnUI(worklets.dragged)
    },
    letGo: target => {
      scheduleOnUI(worklets.letGo, target)
    },
    jump: () => {
      const id = ++jumps.current
      scheduleOnUI(worklets.beginJump, id)
      return () => {
        scheduleOnUI(worklets.endJump, id)
      }
    }
  }))
  return list
}
