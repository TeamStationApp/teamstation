/**
 * Each state change a scenario makes, watched for a snap: on the web through
 * `checkMotion`, which samples every animation frame, and on a phone through
 * Mason's recording of the screen, one a step. A change names the milestone
 * whose commit eases it. A flagged change fails the run only when that
 * milestone is gated; otherwise it is written down, as the audit of what
 * snaps.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import {
  appEase,
  checkMotion,
  type MotionFlag,
  type MotionReport,
  type MotionSamples
} from '../../core/motion'
import { BlockedError } from '../../core/result'
import type { HarnessContext, WebSession } from '../../core/spec'
import {
  eachGrayFrame,
  frameTimes,
  recordScreen,
  videoSize
} from '../../core/video'
import { flattenPublicHierarchy } from '../chat2Maestro'
import type { ChatDevice } from './messageLinkUi'

/**
 * The commits that ease the changes, in order: 1 the composer band and what
 * floats over the history, 2 the history and its bubbles, 3 the history held
 * while the engine reads it again, 4 a photo or video full screen, which its
 * own check judges (`isOneThing`, mediaTilesViewer.ts).
 */
export type EasedBy = 1 | 2 | 3 | 4

/**
 * Changes eased by a commit up to this one must move: a snap fails the run.
 * Those after it, and all of them at 0, are only recorded.
 */
export const GATED_THROUGH: 0 | EasedBy = 3

export interface AuditRow {
  step: string
  change: string
  easedBy: EasedBy
  gated: boolean
  /**
   * `moves` and `snaps` are what was measured; `unseen` is a change nothing
   * sampled, which proves neither.
   */
  verdict: 'moves' | 'snaps' | 'unseen'
  detail: string[]
  /** Flags in the same frames that another change owns (`ownFlags`). */
  beside?: string[]
  /** Flags of the chat list beside the conversation, which nothing here judges. */
  list?: string[]
}

export interface ChangeOptions {
  /** How long the page may take to come to rest. */
  maxMs?: number
  /**
   * The change's own elements: a flag that names none of them is beside it.
   * Only of the composer band's changes (1): what a message says is named by
   * its own words, so of the history's this would hide a word that pops.
   */
  about?: RegExp
  /**
   * It is made from a message's menu, whose own coming and going is not judged
   * with the composer band's changes (1), nor a phone's rows under it. A menu
   * that the history's own change takes away is that change's to ease: its
   * words go at once as its message is withheld, and the panel they stood on
   * must be seen to fade (`emptiesItsMenu`).
   */
  menu?: boolean
  /**
   * On a phone another app's screen comes and goes in the same recording (the
   * photo picker), so there it is judged from when that has gone.
   */
  pickerOnPhone?: boolean
  /**
   * A screen or a panel comes over the rows. Its edge goes over any one place
   * in a frame, so a phone's recording is judged as a whole alone: something
   * small that pops at the same time is not seen there.
   */
  covers?: boolean
  /**
   * It must be made while a request is held, and a phone's tree takes seconds
   * to read before and after: its rows are not judged there.
   */
  quick?: boolean
  /**
   * All it does is take an overlay away, which fades out in 120 ms: on a phone
   * up to five sixths of that in one frame passes for a late start.
   */
  fadesOut?: boolean
  /** Nothing need show of it: that the rows stay where they are is its proof. */
  unseen?: boolean
  /**
   * Elements two motions of this change carry one way and then the other, such
   * as a centred card that closes up while its overlay slides away: turning
   * back is what they do.
   */
  turns?: RegExp
  /**
   * The rows make room for a message at the end: they go one way, and never
   * further than their place and back (`comesBack`), whatever eases them.
   */
  oneWay?: boolean
  /**
   * The history is scrolled in it, which a browser does in one frame, taking
   * the rows it leaves off the page: the rig's own scrolls, as they were made;
   * a `jump`, from the tap that asks for it until its message lights up; or
   * the one step to the `latest` message.
   */
  scrolls?: 'jump' | 'latest' | (() => RigScroll[])
  /**
   * Views that stay as they are in their conversation while it slides or is
   * covered: in every frame each keeps its size and its place in the pane.
   * The page's own slide is the navigation's, and is not judged.
   */
  rides?: string[]
}

/** One scroll the rig made: when, on the page's clock, and by how much. */
export interface RigScroll {
  at: number
  /** How far down the rows went. */
  by: number
}

/** A row's actions follow the pointer that makes the change. */
const HOVER = /^(Reply|↩|mood|more|•••|Send an emoji|More message actions)(:|$)/
/** What a message's menu draws; it is eased with the message menu itself. */
const MENU =
  /^(Message from |Message actions|settings-pill-button|\[(dialog|menu)\]|(Pin|Unpin|Edit|Delete|Delete for everyone|Report|Report and Block|Block|Copy|Copy text|Cancel|add|＋|\p{Extended_Pictographic}️?)(:|$)|React )/u
/** What may move sideways in the composer band. */
const COMPOSER =
  /^(chat-(composer|send|attachment|draft|link-preview|preview|dismiss)|Emoji|mood|send|Attach|Remove |.*\.(jpg|txt|mp4)|https?:)/

type Box = [number, number, number, number, number, number]

/** The app's shortest fade in (`FADE_IN`, src/app/components/presenceMotion.ts). */
const FADE_MS = 160

/** The elements a flag names, as tracks: `shown` in core/motion.ts names them. */
function tracksOf(name: string, samples: MotionSamples): string[] {
  return Object.keys(samples.tracks).filter(id => {
    const { label, content } = samples.tracks[id]
    return name === label || name === `${label}: ${content ?? ''}`
  })
}

/** Whether a box stands wholly in another, to a pixel. */
const isWithin = (box: Box, around: Box): boolean =>
  box[0] >= around[0] - 1 &&
  box[1] >= around[1] - 1 &&
  box[0] + box[2] <= around[0] + around[2] + 1 &&
  box[1] + box[3] <= around[1] + around[3] + 1

/** Whether every element a flag names, each by its own track, passes. */
function eachOf(
  flag: MotionFlag,
  test: (id: string, index: number) => boolean
): boolean {
  return flag.tracks.length > 0 && flag.tracks.every(test)
}

/** Each frame a track is on the page in, with its box, unchanged ones filled in. */
function boxesOf(id: string, samples: MotionSamples): Array<Box | undefined> {
  let last: Box | undefined
  return samples.frames.map(frame => {
    if (frame.gone?.includes(id) === true) last = undefined
    else last = frame.boxes?.[id] ?? last
    return last
  })
}

/**
 * Whether what a `pop-in` names fades in from the frame it is mounted in.
 * Reanimated starts a browser fade in an animation frame callback it asks for
 * as it mounts, and the sampler's own callback, asked for a frame earlier,
 * runs before it: the sampler reads full opacity in a frame that is painted
 * with the fade already begun. The next sample then stands at the start of the
 * fade, and the ones after it climb. Without that climb the flag stands.
 */
export function fadesFromMount(
  flag: MotionFlag,
  samples: MotionSamples
): boolean {
  // The step from that full opacity to the fade's start reads as an exit.
  const into = flag.kind === 'pop-out' || flag.kind === 'exit-snap'
  return (
    (flag.kind === 'pop-in' || into) &&
    eachOf(flag, id => {
      const boxes = boxesOf(id, samples)
      const first = boxes.findIndex(
        (box, i) => box != null && boxes[i - 1] == null && i > 0
      )
      if (first < 1 || !flag.frames.includes(first)) return false
      if (into && !flag.frames.includes(first + 1)) return false
      const after = boxes.slice(first + 1).flatMap(box => box ?? [])
      const fade = after.filter((_, i) => i % 6 === 4)
      // No further on than a fade begun in the mounting frame can be. A
      // fade's clock starts with that frame, and the frame is sampled only
      // once its scripts have run: late in it, on a machine short of time.
      const since = samples.frames[first + 1].t - samples.frames[first - 1].t
      const begun = since / FADE_MS + 0.1
      // One taken back before it was whole was never seen whole.
      if (fade[0] <= begun && Math.max(...fade) < 0.95) return true
      const rises = fade.findIndex(opacity => opacity >= 0.95)
      return (
        fade[0] <= begun &&
        rises >= 3 &&
        // One turned back before it shows, and begun again, still fades in.
        fade
          .slice(0, rises)
          .every((o, i) => i === 0 || o >= fade[i - 1] || fade[i - 1] <= begun)
      )
    })
  )
}

/**
 * Whether what a `pop-out` names only changed its node: Reanimated plays an
 * exit on a copy of the element, which carries its children but not its test
 * id. The children are still there, inside it, and fade away.
 */
export function leavesAsACopy(
  flag: MotionFlag,
  samples: MotionSamples
): boolean {
  return (
    (flag.kind === 'pop-out' || flag.kind === 'exit-snap') &&
    eachOf(flag, id => {
      const own = boxesOf(id, samples)
      const gone = own.findIndex(
        (box, i) => i > 0 && box == null && own[i - 1] != null
      )
      if (gone < 1 || !flag.frames.includes(gone)) return false

      return Object.keys(samples.tracks).some(other => {
        if (other === id) return false
        const boxes = boxesOf(other, samples)
        const before = boxes[gone - 1]
        const inside =
          before != null && before[4] > 0.9 && isWithin(before, own[gone - 1]!)
        if (!inside) return false
        const rest = boxes.slice(gone)
        const end = rest.findIndex(box => box == null)
        const fade = rest.slice(0, end < 0 ? undefined : end)
        return end >= 3 && fade.some(box => box![4] > 0.1 && box![4] < 0.9)
      })
    })
  )
}

/**
 * Whether what a flag names is a box that paints nothing, whose contents fade.
 * With Reduce Motion on, the pinned band's box closes as its words, laid over
 * the glass, begin to fade; and the link card's slot is there at once, for the
 * picture that then fades in. The contents answer for themselves as well.
 */
export function boxOfWhatFades(
  flag: MotionFlag,
  samples: MotionSamples
): boolean {
  const [box] = flag.elements
  if (flag.elements.length === 1 && box === 'chat-history-header') {
    // The line in it fades where it stood, as the rows take its place.
    const at = flag.frames.at(-1)!
    const around = boxesOf(flag.tracks[0], samples)[at - 1]
    const held = Object.keys(samples.tracks)
      .map(id => boxesOf(id, samples))
      .filter(boxes => {
        const own = boxes[at - 1]
        return (
          around != null &&
          own != null &&
          own[4] > 0.9 &&
          // One mounted just now is read whole before its own fade begins.
          boxes[at - 2] != null &&
          own[3] < around[3] &&
          isWithin(own, around)
        )
      })
    return (
      /^(pop-out|exit-snap)$/.test(flag.kind) &&
      held.length > 0 &&
      held.every(
        boxes =>
          boxes
            .slice(at)
            .filter(own => own != null && own[4] > 0.1 && own[4] < 0.9)
            .length >= 3
      )
    )
  }
  const inside =
    flag.elements.length !== 1
      ? undefined
      : flag.kind === 'snap' &&
          flag.edge === 'bottom' &&
          box === 'chat-pinned-band'
        ? 'chat-pinned-content'
        : flag.kind === 'pop-in' && box === 'chat-preview-slot'
          ? 'chat-draft-preview-thumbnail'
          : undefined
  return (
    inside != null &&
    tracksOf(inside, samples).some(id => {
      const after = boxesOf(id, samples).slice(flag.frames.at(-1))
      return (
        after.filter(at => at != null && at[4] > 0.1 && at[4] < 0.9).length >= 3
      )
    })
  )
}

/** Each of these views' boxes just before and at the frame a flag ends in. */
function stepsOf(
  label: RegExp,
  frame: number,
  samples: MotionSamples
): Array<[Box, Box]> {
  return Object.keys(samples.tracks)
    .filter(id => label.test(samples.tracks[id].label))
    .flatMap(id => {
      const boxes = boxesOf(id, samples)
      const [before, after] = [boxes[frame - 1], boxes[frame]]
      return before == null || after == null ? [] : [[before, after]]
    })
}

/**
 * Whether the history's frame, which paints nothing, only takes up a scroll
 * made in the same commit: its rows go on together, and answer for how they do
 * by themselves. Rows that move apart are drawn off their place.
 */
export function carriesItsRows(
  flag: MotionFlag,
  samples: MotionSamples
): boolean {
  if (
    flag.kind !== 'snap' ||
    !flag.elements.every(name =>
      /^chat-(history-frame|message-history)$/.test(name)
    )
  )
    return false
  const at = flag.frames.at(-1)!
  const rows = stepsOf(/^chat-message-row/, at, samples)
  if (rows.length === 0) return false
  const ways = rows.map(([from, to]) => to[1] - from[1])
  return ways.every(one => Math.abs(one - ways[0]) <= 2)
}

/** Less of a thing than this, by its opacity and how much of it shows, is not seen to jump. */
const HARDLY = 0.1

/** What stands in the composer band itself, over the rows beneath it. */
const IN_THE_BAND =
  /^(chat-(composer|send|attachment|draft|dismiss|preview-slot)|Remove )/
/** What floats over the rows, a confirmation's card and its buttons with it. */
const OVER_THE_ROWS =
  /^(chat-(latest-surface|jump-latest|attention|history-notice|pinned|safety)|\[(dialog|progressbar)\]|Report message$|Unblock)/

/** What a row of the history, or something drawn in one, is named by. */
const ROW = /^chat-(message(?!-history)|bubble|avatar|arriving-row|highlight-)/

/**
 * Whether all a flag names is the history's: its rows, and what stands within
 * one. What the message's menu or the pointer brings over a row is not, nor
 * what stands wholly in the composer band, whose rows behind it nobody sees.
 */
export function inTheHistory(
  flag: MotionFlag,
  samples: MotionSamples
): boolean {
  const rows = Object.keys(samples.tracks)
    .filter(id => samples.tracks[id].label.startsWith('chat-message-row'))
    .map(id => boxesOf(id, samples))
  const [from, to] = [flag.frames[0], flag.frames.at(-1)!]
  const bands = tracksOf('chat-composer-band', samples).map(id =>
    boxesOf(id, samples)
  )
  return eachOf(flag, id => {
    if (ROW.test(samples.tracks[id].label)) return true
    const box = boxesOf(id, samples)
    const inBand = bands.some(band =>
      [from, to].every(at => {
        const [is, around] = [box[at], band[at]]
        return is != null && around != null && isWithin(is, around)
      })
    )
    if (inBand) return false
    if (IN_THE_BAND.test(samples.tracks[id].label)) return false
    if (OVER_THE_ROWS.test(samples.tracks[id].label)) return false
    const own = boxesOf(id, samples)
    return [from, to].some(at => {
      const box = own[at]
      if (box == null) return false
      return rows.some(row => {
        const around = row[at] ?? row[to]
        return around != null && isWithin(box, around)
      })
    })
  })
}

/** Whether what a flag says went was wholly behind the app's glass header. */
export function wentBehindTheHeader(
  flag: MotionFlag,
  samples: MotionSamples
): boolean {
  if (flag.kind !== 'exit-snap') return false
  const at = flag.frames.at(-1)!
  const [header] = stepsOf(/^app-header$/, at, samples)
  return (
    header != null &&
    eachOf(flag, id => {
      const boxes = boxesOf(id, samples)
      const [before, after] = [boxes[at - 1], boxes[at]]
      return (
        before != null &&
        (after == null || after[5] === 0) &&
        before[1] >= header[0][1] - 1 &&
        before[1] + before[3] <= header[0][1] + header[0][3] + 1
      )
    })
  )
}

/**
 * Whether what a flag says went in one frame was only cut off by the box that
 * closes over it, and is seen to fade there: its opacity falls step by step
 * from that frame on. What is taken out whole has no such steps.
 */
export function fadesAsItCloses(
  flag: MotionFlag,
  samples: MotionSamples
): boolean {
  if (flag.kind !== 'exit-snap') return false
  const at = flag.frames.at(-1)!
  return eachOf(flag, id => {
    const boxes = boxesOf(id, samples)
    const before = boxes[at - 1]
    if (before == null || before[5] === 0 || boxes[at]?.[5] !== 0) return false
    const fade = boxes.slice(at).flatMap(box => (box == null ? [] : [box[4]]))
    return (
      fade.every((o, i) => i === 0 || o <= fade[i - 1]) &&
      new Set(fade.filter(o => o > 0 && o < before[4])).size >= 3
    )
  })
}

/** A frame this long can have held the whole of an 80 ms fade but its ends. */
const LOST_FADE_MS = 65

/**
 * Whether what a flag says went in one frame fades back in, step by step, at
 * its new place: the 80 ms in which it faded out fell into a frame the page
 * lost.
 */
export function movesByFading(
  flag: MotionFlag,
  samples: MotionSamples
): boolean {
  if (flag.kind !== 'exit-snap') return false
  const at = flag.frames.at(-1)!
  const { frames } = samples
  if (at < 1 || frames[at].t - frames[at - 1].t < LOST_FADE_MS) return false
  return eachOf(flag, id => {
    const boxes = boxesOf(id, samples)
    if (boxes[at]?.[4] !== 0) return false
    const back = boxes.slice(at).flatMap(box => (box == null ? [] : [box[4]]))
    const whole = back.findIndex(o => o >= 0.95)
    return (
      whole > 0 &&
      back.slice(0, whole).every((o, i) => i === 0 || o >= back[i - 1]) &&
      new Set(back.slice(0, whole).filter(o => o > 0)).size >= 3
    )
  })
}

/**
 * Whether a link card's words only took their final wrapping, which they do in
 * one render: each keeps its top and grows a line below.
 */
export function wrapsInItsCard(
  flag: MotionFlag,
  samples: MotionSamples
): boolean {
  if (flag.kind !== 'snap' || flag.edge !== 'bottom') return false
  const at = flag.frames.at(-1)!
  const cards = stepsOf(/^chat-link-preview$/, at, samples)
  return eachOf(flag, id => {
    if (samples.tracks[id].label.startsWith('chat-')) return false
    const boxes = boxesOf(id, samples)
    const [before, after] = [boxes[at - 1], boxes[at]]
    return (
      before != null &&
      after != null &&
      Math.abs(after[1] - before[1]) <= 1 &&
      after[3] > before[3] &&
      cards.some(([, card]) => isWithin(after, card))
    )
  })
}

/** What the page's own elements are named by, not what they show. */
/** The strip between the newest message and the composer band, in pixels. */
const ABOVE_THE_BAND = 12
const NAMED_ANEW =
  /^(\[link\]|chat-open-preview-with-thumbnail|Jump to (the earlier )?message)/

/**
 * Whether a flag names only what nobody sees: the box a bubble lays its words
 * out in, at the bubble's final width from the first frame and cut by the
 * bubble, which answers for itself; a field emptied by its own send; or a
 * label only a screen reader is told.
 */
export function paintsNothing(
  flag: MotionFlag,
  samples: MotionSamples
): boolean {
  if (flag.kind === 'snap') {
    const at = flag.frames.at(-1)!
    return (
      flag.edge === 'right' &&
      // Its words' own boxes are as wide; the words stand where they were.
      flag.elements.some(name => name.startsWith('chat-message-body-')) &&
      flag.elements.every(name => !/^chat-(?!message-body-)/.test(name)) &&
      eachOf(flag, id => {
        const boxes = boxesOf(id, samples)
        const [before, after] = [boxes[at - 1], boxes[at]]
        return (
          before != null && after != null && Math.abs(after[0] - before[0]) <= 1
        )
      })
    )
  }
  // A message menu's panel is named after its message for a screen reader
  // alone: withheld, that says so, and the panel stands as it was.
  if (flag.kind === 'swap' && flag.tracks.length === 2) {
    const at = flag.frames.at(-1)!
    const [was, is] = flag.tracks
    const [before, after] = [
      boxesOf(was, samples)[at - 1],
      boxesOf(is, samples)[at]
    ]
    if (
      samples.tracks[was].label.startsWith('Message from ') &&
      samples.tracks[is].label === 'Loading…' &&
      !samples.tracks[was].text &&
      !samples.tracks[is].text &&
      before != null &&
      after != null &&
      before.every((n, i) => Math.abs(n - after[i]) <= 1)
    )
      return true
  }
  // A new name on the same thing: part way through a fade, it reads as one
  // that came.
  if (flag.kind === 'pop-in')
    return eachOf(flag, id => {
      const { label, swapOf } = samples.tracks[id]
      const at = flag.frames.at(-1)!
      if (swapOf == null || !NAMED_ANEW.test(label)) return false
      const was = boxesOf(swapOf, samples)[at - 1]
      const is = boxesOf(id, samples)[at]
      return was != null && is != null && was[4] > 0.5 && isWithin(is, was)
    })
  return (
    flag.kind === 'swap' &&
    (flag.elements.every(name => NAMED_ANEW.test(name)) ||
      flag.elements.every(name => /^chat-composer(:|$)/.test(name)))
  )
}

/**
 * Whether what a flag names could not be seen in its frame, before it and
 * after it: wholly out of the history's own view or behind the composer band,
 * or showing no more than a strip above the band. What is clipped away, or has
 * no height, where it would be seen is not out of sight: it is about to pop.
 */
export function outOfSight(flag: MotionFlag, samples: MotionSamples): boolean {
  if (!/^(snap|pop-in|pop-out|exit-snap)$/.test(flag.kind)) return false
  const at = flag.frames.at(-1)!
  const views = stepsOf(/^chat-message-history$/, at, samples)
  const [band] = stepsOf(/^chat-composer-band$/, at, samples)
  if (views.length === 0) return false
  const top = Math.min(...views.flat().map(box => box[1]))
  const bottom = Math.min(
    Math.max(...views.flat().map(box => box[1] + box[3])),
    ...(band == null ? [] : [band[0][1], band[1][1]])
  )
  const hidden = ([, y, , h]: Box): boolean =>
    y >= bottom - ABOVE_THE_BAND || y + h <= top
  return eachOf(flag, id => {
    if (IN_THE_BAND.test(samples.tracks[id].label)) return false
    const boxes = boxesOf(id, samples)
    const sides = [boxes[at - 1], boxes[at]].flatMap(box =>
      box == null ? [] : [box]
    )
    return (
      sides.length > 0 &&
      (sides.every(hidden) ||
        // Laid out again in the first of its fade, or of its room.
        (flag.kind === 'snap' &&
          sides.length === 2 &&
          sides.every(box => box[4] * box[5] < HARDLY)))
    )
  })
}

/**
 * Whether a name went from one thing to another: a picture's chip in the
 * composer leaves as the same picture comes in the history, and a track is
 * followed by its name. Its box takes another size altogether in one frame.
 */
export function oneNameTwoThings(
  flag: MotionFlag,
  samples: MotionSamples
): boolean {
  return (
    flag.kind === 'backwards' &&
    eachOf(flag, id => {
      if (!/\.(jpg|mp4|txt)$/.test(samples.tracks[id].label)) return false
      const boxes = boxesOf(id, samples)
      return boxes.some((box, i) => {
        const before = boxes[i - 1]
        const [band] = stepsOf(/^chat-composer-band$/, i, samples)
        if (before == null || box == null || band == null) return false
        // From the band to the history: over the band's top, by its middle.
        const inBand = [before, box].map(
          ([, y, , h], side) => y + h / 2 >= band[side][1]
        )
        return (
          before[3] > 0 &&
          inBand[0] !== inBand[1] &&
          (box[3] > before[3] * 2 || box[3] * 2 < before[3])
        )
      })
    })
  )
}

/**
 * Whether words of a message's menu went at once as its message was withheld,
 * by the hold's rule, off a panel that stands there whole and is then seen to
 * fade; or its backdrop, which paints nothing, went with that panel. By then
 * the panel is named only `Loading…`. Words that go with no such panel under
 * them, or one that goes whole as well, are found.
 */
export function emptiesItsMenu(
  flag: MotionFlag,
  samples: MotionSamples
): boolean {
  if (flag.kind !== 'pop-out' && flag.kind !== 'exit-snap') return false
  const at = flag.frames.at(-1)!
  const panels = Object.keys(samples.tracks)
    .filter(id => {
      const { label, swapOf } = samples.tracks[id]
      return (
        label === 'Loading…' &&
        swapOf != null &&
        samples.tracks[swapOf]?.label.startsWith('Message from ')
      )
    })
    .map(id => boxesOf(id, samples))
    .filter(
      boxes =>
        boxes.filter(box => box != null && box[4] > 0 && box[4] < 0.9).length >=
        3
    )
  return eachOf(flag, id => {
    const { label } = samples.tracks[id]
    const own = boxesOf(id, samples)[at - 1]
    if (own == null || !MENU.test(label)) return false
    return panels.some(boxes => {
      const [before, after] = [boxes[at - 1], boxes[at]]
      if (before == null) return false
      if (label === 'Cancel' && isWithin(before, own)) return before[4] <= 0.1
      return isWithin(own, before) && after != null && after[4] > 0.5
    })
  })
}

/**
 * Whether the app's offline bar came or went in a flag's frames, and with it
 * the foot of the page: the connection's doing, not the change's.
 */
export function withTheOfflineBar(
  flag: MotionFlag,
  flags: MotionFlag[],
  samples: MotionSamples
): boolean {
  if (flag.elements.every(name => name.startsWith('offlineBanner'))) return true
  if (flag.kind !== 'snap' || !flag.elements.includes('chat-composer-band'))
    return false
  const at = flag.frames.at(-1)!
  const by = flag.to! - flag.from!
  const bars = flags
    .filter(other => Math.abs(other.frames.at(-1)! - at) <= 1)
    .flatMap(other => other.tracks)
    .filter(id => samples.tracks[id].label === 'offlineBanner')
    .flatMap(
      id => boxesOf(id, samples).find(box => box != null && box[3] > 0) ?? []
    )
  if (bars.length === 0) return false
  // By the bar's own height; or, over the tab bar, whose room above the page's
  // edge is another, as far as the tab bar itself.
  return (
    Math.abs(Math.abs(by) - bars[3]) <= 2 ||
    stepsOf(/^tab-bar-capsule$/, at, samples).some(
      ([before, after]) => Math.abs(after[1] - before[1] - by) <= 2
    )
  )
}

/**
 * Whether a flag is only one of the rig's own scrolls: what moved went as far
 * as it did, the same way, in the frame it was made in; and what came or went
 * then was out of the history's view but for that scroll.
 */
export function wentWithTheScroll(
  flag: MotionFlag,
  samples: MotionSamples,
  scrolls: RigScroll[]
): boolean {
  const at = flag.frames.at(-1)!
  const [since, until] = [samples.frames[at - 1]?.t, samples.frames[at].t]
  if (since == null) return false
  const own = scrolls.filter(one => one.at >= since - 1 && one.at <= until + 1)
  if (own.length === 0) return false
  // The row a track stands in once scrolled, if that went with the scroll or
  // was drawn for it: a name many rows show ("10:34 PM") passes from one
  // row's to another's.
  const rows = Object.keys(samples.tracks)
    .filter(id => samples.tracks[id].label.startsWith('chat-message-row'))
    .map(id => boxesOf(id, samples))
  const inARowThatDid = (id: string): boolean => {
    const box = boxesOf(id, samples)[at]
    return (
      box != null &&
      rows.some(row => {
        const [before, after] = [row[at - 1], row[at]]
        return (
          after != null &&
          isWithin(box, after) &&
          (before == null ||
            own.some(({ by }) => Math.abs(after[1] - before[1] - by) <= 2))
        )
      })
    )
  }
  if (flag.kind === 'backwards') return eachOf(flag, inARowThatDid)
  if (flag.kind === 'snap')
    return (
      ((flag.edge === 'top' || flag.edge === 'bottom') &&
        own.some(({ by }) => Math.abs(flag.to! - flag.from! - by) <= 2)) ||
      eachOf(flag, inARowThatDid)
    )
  if (!/^(pop|exit)/.test(flag.kind)) return false
  const [view] = stepsOf(/^chat-message-history$/, at, samples)
  if (view == null) return false
  return own.some(({ by }) =>
    eachOf(flag, id => {
      const boxes = boxesOf(id, samples)
      const [before, after] = [boxes[at - 1], boxes[at]]
      // Where it would have stood on the side of the frame it is not on.
      const other =
        before == null || before[2] * before[3] === 0
          ? after?.[1] == null
            ? undefined
            : after[1] - by
          : before[1] + by
      const height = (before ?? after)?.[3]
      return (
        other != null &&
        height != null &&
        (other + height <= view[0][1] + 1 ||
          other >= view[0][1] + view[0][3] - 1)
      )
    })
  )
}

/**
 * Whether a flag is of the one step to the latest message: the first frame in
 * which the rows on show went, all by as much, further than anything eases.
 */
export function steppedToLatest(
  flag: MotionFlag,
  samples: MotionSamples
): boolean {
  const step = samples.frames.findIndex((_, at) => {
    if (at === 0) return false
    const rows = stepsOf(/^chat-message-row/, at, samples).map(
      ([before, after]) => after[1] - before[1]
    )
    return (
      rows.length > 2 &&
      Math.abs(rows[0]) > 100 &&
      rows.every(by => Math.abs(by - rows[0]) <= 1)
    )
  })
  return step > 0 && flag.frames.at(-1) === step
}

/** Whether a jump was still on its way: its message had not lit up yet. */
export function stillJumping(
  flag: MotionFlag,
  samples: MotionSamples
): boolean {
  const lit = Object.keys(samples.tracks)
    .filter(id => samples.tracks[id].label.startsWith('chat-highlight-'))
    // Lit where the reader sees it: its row can be made before they are there.
    .map(id =>
      boxesOf(id, samples).findIndex(
        box => box != null && box[4] > 0 && box[5] > 0
      )
    )
    .filter(first => first >= 0)
  return lit.length > 0 && flag.frames.at(-1)! <= Math.min(...lit)
}

/** Whether an exit is hidden behind the same thing, drawn whole in its place. */
export function coveredByItsLike(
  flag: MotionFlag,
  samples: MotionSamples
): boolean {
  return (
    (flag.kind === 'pop-out' || flag.kind === 'exit-snap') &&
    eachOf(flag, id => {
      const own = boxesOf(id, samples)
      const { label, content } = samples.tracks[id]
      const alike = Object.keys(samples.tracks).filter(
        other =>
          other !== id &&
          samples.tracks[other].label === label &&
          samples.tracks[other].content === content
      )
      const gone = own.findIndex(
        (box, i) => i > 0 && box == null && own[i - 1] != null
      )
      const last = own[gone - 1]
      return (
        gone > 0 &&
        last != null &&
        flag.frames.includes(gone) &&
        alike.some(other => {
          const over = boxesOf(other, samples)[gone]
          return (
            over != null &&
            over[4] >= 0.95 &&
            last.slice(0, 4).every((n, i) => Math.abs(n - over[i]) < 1)
          )
        })
      )
    })
  )
}

/**
 * Whether what appears lies under a tile's grey, whole in that frame and of its
 * very box: a picture is drawn there, and the grey then fades off it. A grey
 * that is not there, or already part way, hides nothing.
 */
export function comesUnderItsCover(
  flag: MotionFlag,
  samples: MotionSamples
): boolean {
  return (
    flag.kind === 'pop-in' &&
    eachOf(flag, id => {
      const own = boxesOf(id, samples)
      const came = own.findIndex(box => box != null)
      const box = own[came]
      return (
        box != null &&
        flag.frames.includes(came) &&
        tracksOf('chat-tile-backdrop', samples).some(cover => {
          const over = boxesOf(cover, samples)[came]
          return (
            over != null &&
            over[4] >= 0.99 &&
            box.slice(0, 4).every((n, i) => Math.abs(n - over[i]) < 1)
          )
        })
      )
    })
  )
}

/**
 * The conversation's pane in each frame. In a wide window the chat list has a
 * viewport of its own, to the left.
 */
function paneOf(samples: MotionSamples): Array<Box | undefined> | undefined {
  const leftOf = (boxes: Array<Box | undefined>): number =>
    Math.max(...boxes.map(box => box?.[0] ?? Number.NEGATIVE_INFINITY))
  return tracksOf('chat-viewport', samples)
    .map(id => boxesOf(id, samples))
    .sort((a, b) => leftOf(b) - leftOf(a))[0]
}

/** Whether all a flag names lies beside the conversation, in the chat list. */
export function besideTheConversation(
  flag: MotionFlag,
  samples: MotionSamples
): boolean {
  const pane = paneOf(samples)?.find(box => box != null && box[4] > 0)
  if (pane == null || pane[0] < 1) return false
  const [from, to] = [flag.frames[0], flag.frames[flag.frames.length - 1]]
  return eachOf(flag, id => {
    const boxes = boxesOf(id, samples)
    // A new node of the same words, not drawn yet, takes the track over.
    const sides = [boxes[from], boxes[to]].flatMap(box =>
      box == null || box[4] === 0 ? [] : [box]
    )
    return (
      sides.length > 0 && sides.every(box => box[0] + box[2] <= pane[0] + 1)
    )
  })
}

/** Where a view was not in its place in the pane, one line for each view. */
export function strays(ids: string[], samples: MotionSamples): string[] {
  const pane = paneOf(samples)
  if (pane == null) return ['the conversation was never on the page']
  return ids.flatMap(name => {
    const own = tracksOf(name, samples).map(id => boxesOf(id, samples))
    const places = pane.flatMap((at, i) => {
      if (at == null || at[4] === 0) return []
      const box = own.map(boxes => boxes[i]).find(one => one != null)
      return box == null || box[4] < 0.95
        ? ['not drawn']
        : [
            [box[0] - at[0], box[1] - at[1], box[2], box[3]]
              .map(n => Math.round(n))
              .join(',')
          ]
    })
    const seen = [...new Set(places)]
    return seen.length > 1 ? [`${name} was at ${seen.join(' then ')}`] : []
  })
}

/**
 * What is put in its new place at once with Reduce Motion on, by design: the
 * history and the band's edges as something in the band comes or goes, the
 * field beside Send, and a centred panel round its rows. The input row's own
 * controls are not here: they fade to a new place.
 */
const PLACED_AT_ONCE =
  /^(chat-(arriving-row|message|bubble|avatar|composer-band$|composer-field$|composer$|pin-msg|pinned-content|history-notice|link-preview)|navigation-|Pinned messages$|Unblock .+\?$|Their messages )/
/**
 * And of the history: with Reduce Motion on a row takes its new size at once,
 * and what stands in it or below it its new place, as its words crossfade.
 */
const HISTORY_PLACED_AT_ONCE = /^(chat-history-header|practice-clip\.mp4$)/

/** What of it takes what stands in it along; a list of rows does not. */
const HOLDS =
  /^chat-(arriving-row|message-(?!history)|bubble|pin-msg|pinned-content|history-notice|link-preview)/

/**
 * Whether all a flag names is placed at once: each by its own name, or as what
 * stands in one that is, and goes with it.
 */
function placedAtOnce(
  flag: MotionFlag,
  names: RegExp[],
  samples: MotionSamples
): boolean {
  const at = flag.frames.at(-1)!
  const named = (id: string): boolean =>
    names.some(name => name.test(samples.tracks[id].label))
  const holders = Object.keys(samples.tracks)
    .filter(id => named(id) && HOLDS.test(samples.tracks[id].label))
    .map(id => boxesOf(id, samples))
  return eachOf(flag, id => {
    if (named(id)) return true
    const own = boxesOf(id, samples)
    // Before or after: what goes from it is no longer within its new size.
    return [at - 1, at].some(i => {
      const box = own[i]
      return (
        box != null &&
        holders.some(holder => {
          const around = holder[i]
          return around != null && isWithin(box, around)
        })
      )
    })
  })
}

/** Glass is never faded in, so with Reduce Motion on it comes and goes whole. */
const GLASS =
  /^chat-(pinned-band|action-overlay|latest-surface|jump-latest|history-notice-glass|attention-controls)$/

/**
 * The flags a change answers for. The composer band and what floats over the
 * history (1) move nothing sideways but the composer's own row: a bubble that
 * changes width in the same frames, as its pinned mark comes, is the
 * history's (2).
 */
export function ownFlags(
  flags: MotionFlag[],
  easedBy: EasedBy,
  options: ChangeOptions,
  samples: MotionSamples,
  reduced = false
): MotionFlag[] {
  return flags.filter(flag => {
    const { elements, edge } = flag
    if (
      fadesFromMount(flag, samples) ||
      leavesAsACopy(flag, samples) ||
      coveredByItsLike(flag, samples) ||
      comesUnderItsCover(flag, samples) ||
      carriesItsRows(flag, samples) ||
      wentBehindTheHeader(flag, samples) ||
      fadesAsItCloses(flag, samples) ||
      wrapsInItsCard(flag, samples) ||
      paintsNothing(flag, samples) ||
      withTheOfflineBar(flag, flags, samples)
    )
      return false
    if (
      flag.kind === 'backwards' &&
      elements.every(name => options.turns?.test(name) === true)
    )
      return false
    if (besideTheConversation(flag, samples)) return false
    if (easedBy !== 1)
      return !(
        outOfSight(flag, samples) ||
        oneNameTwoThings(flag, samples) ||
        (options.menu === true && emptiesItsMenu(flag, samples)) ||
        (options.scrolls === 'jump' && stillJumping(flag, samples)) ||
        (options.scrolls === 'latest' && steppedToLatest(flag, samples)) ||
        (typeof options.scrolls === 'function' &&
          wentWithTheScroll(flag, samples, options.scrolls())) ||
        (reduced &&
          (boxOfWhatFades(flag, samples) ||
            movesByFading(flag, samples) ||
            (flag.kind === 'snap'
              ? placedAtOnce(
                  flag,
                  [PLACED_AT_ONCE, HISTORY_PLACED_AT_ONCE],
                  samples
                )
              : elements.every(name => GLASS.test(name)))))
      )
    if (
      reduced &&
      (boxOfWhatFades(flag, samples) || movesByFading(flag, samples))
    )
      return false
    if (reduced && flag.kind === 'snap') {
      if (
        placedAtOnce(flag, [PLACED_AT_ONCE], samples) &&
        !elements.some(name => /^chat-(attachment|send|jump-latest)/.test(name))
      )
        return false
      // Send comes and goes: the field's own end is at its new place at once.
      if (elements.includes('chat-composer-field') && edge === 'right')
        return false
    }
    if (
      reduced &&
      flag.kind !== 'snap' &&
      elements.every(name => GLASS.test(name))
    )
      return false
    // The cross is the same one: only its accessible name changes.
    if (
      flag.kind === 'swap' &&
      elements.every(name => /^Cancel (reply|edit)$/.test(name))
    )
      return false
    // A confirmation's button turns into its spinner by the shared Button's
    // own look, and React Native Web's Modal slides inside a dialog node.
    if (
      elements.every(name =>
        /^(\[(dialog|progressbar)\]|Unblock|Report message)$/.test(name)
      )
    )
      return flag.kind === 'snap' || flag.kind === 'distort'
    // Attach turns into a close mark, eased before these commits: its square
    // glyph's box widens as it turns.
    if (elements.every(name => name === 'add')) return false
    // The box of what a clipping parent draws: the parent's edge is what shows.
    if (
      edge === 'bottom' &&
      /^chat-(history-notice|link-preview|pin-msg_\w+)$/.test(elements[0])
    )
      return false
    if (elements.every(name => HOVER.test(name))) return false
    if (options.menu === true && elements.every(name => MENU.test(name)))
      return false
    if (elements.every(name => /^Pinned message(:|$)/.test(name))) return false
    // What is typed or sent is the change's cause, or the history's own.
    if (elements.every(name => /^chat-composer(:|$)/.test(name)))
      return flag.kind !== 'swap'
    if (
      flag.kind.startsWith('pop') &&
      elements.every(name => /^chat-(message|bubble|avatar)/.test(name))
    )
      return false
    if (
      (edge === 'left' || edge === 'right') &&
      // A bubble's hover actions hold the composer's own emoji glyph.
      (elements[0].startsWith('chat-bubble-') ||
        !elements.some(name => COMPOSER.test(name)))
    )
      return false
    return (
      options.about == null || elements.some(name => options.about!.test(name))
    )
  })
}

/**
 * What of a composer band's change (1) is the history's (2): a bubble's own
 * changes as its message is pinned or sent, by the history's own rules. The
 * menu a change is made from draws a copy of its message over the rows.
 */
export function historyFlags(
  flags: MotionFlag[],
  options: ChangeOptions,
  samples: MotionSamples,
  reduced = false
): MotionFlag[] {
  return ownFlags(flags, 2, options, samples, reduced).filter(
    flag =>
      inTheHistory(flag, samples) &&
      !flag.elements.every(
        name => HOVER.test(name) || (options.menu === true && MENU.test(name))
      )
  )
}

/** A pause after a phone's change, so its last frame is at rest. */
const REST_MS = 1000
/** A mean luma change below this is a recording's own noise. */
const NOISE = 0.1
/** What changes the whole screen by no more than this is an icon or a word. */
const SMALL = 0.3
/** Or by no more than this many of its tiles would, a hundredth of it. */
const SMALL_TILES = 3
/** And of the one tile of the screen that changed most. */
const TILE_NOISE = 1
/**
 * A pause between two frames of a recording that is longer than this hides a
 * good part of a motion of 220 ms, which does most of its way early: an
 * Android phone's screen is recorded only as it can be.
 */
const SKIPPED_S = 0.05
/** What a move takes, and what fades in and out (`FADE_IN`, `FADE_OUT`). */
const MOVE_MS = 220
const FADE_IN_MS = 160
const FADE_OUT_MS = 120
/** The app's motions here take 220 ms at most. */
const MOTION_S = 0.25
/** More of a change in one frame than the app's curve makes there, by this, is a snap. */
const PHONE_SLACK = 0.1
/** A phone can lose one frame as a motion begins: what begins it is drawn then. */
const LOST_S = 1 / 60

/**
 * The most of its way an eased move makes in the step `at` of a recording,
 * whose steps are the frames that `moved`. A recording repeats a frame while
 * the app draws none, so the time is that since the last one that moved, up to
 * a skipped pause; and for the first, one lost frame: on top of a pause for
 * the rows. So a jump of up to two thirds of the way, the rest eased, passes
 * for a late start, and of up to nine tenths where the recording paused just
 * before it.
 */
function mostIn(
  at: number,
  times: number[],
  moved: (i: number) => boolean,
  takes = MOVE_MS
): number {
  let since = at - 1
  while (since > 0 && times[at] - times[since] < SKIPPED_S && !moved(since))
    since--
  const goesOn = since > 0 && moved(since)
  // Two frames are a refresh apart, however close a recording puts them.
  const seconds = Math.min(
    SKIPPED_S,
    Math.max(LOST_S, times[at] - times[goesOn ? since : at - 1])
  )
  // A fade has done nearly all it does in a pause and a frame: with both, one
  // that popped in would pass.
  const late =
    takes === MOVE_MS ? seconds + LOST_S : Math.max(2 * LOST_S, seconds)
  const ms = (goesOn ? seconds : late) * 1000
  return appEase((ms * MOVE_MS) / takes) + PHONE_SLACK
}

/** The offline bar's own brightness (`OFFLINE_BANNER_BACKGROUND`), and how near counts. */
const OFFLINE_LUMA = 69
const OFFLINE_NEAR = 12

/**
 * Whether lines at the foot of the screen are the app's offline bar: its dark
 * colour from one side to the other, but for the words in its middle. It comes
 * under everything and lifts it, which is not the change being made.
 */
export function isOfflineBar(lines: Uint8Array, width: number): boolean {
  const like = (from: number, to: number): number => {
    let near = 0
    let count = 0
    for (let i = 0; i < lines.length; i++) {
      const x = i % width
      if (x < from * width || x >= to * width) continue
      count++
      if (Math.abs(lines[i] - OFFLINE_LUMA) <= OFFLINE_NEAR) near++
    }
    return near / count
  }
  return like(0, 0.05) > 0.95 && like(0.95, 1) > 0.95 && like(0, 1) > 0.6
}

/**
 * How a change looks in a recording, from how much each frame differs from the
 * one before it. An eased move does no more of its way in a frame than the
 * app's curve does in that time; one that does more has jumped, whatever it
 * eases of what was left. Where the recording skipped frames right by such a
 * step, it proves neither.
 */
export function verdictOf(
  steps: number[],
  times: number[],
  noise = NOISE,
  takes = FADE_IN_MS
): {
  verdict: AuditRow['verdict']
  detail: string
} {
  const largest = Math.max(0, ...steps)
  const at = steps.indexOf(largest)
  // A line of small words fades by less than that a frame. Where the rest of
  // the recording stands still, so much less is a change too.
  const still = steps
    .filter((_, i) => Math.abs(times[i] - times[at]) > MOTION_S)
    .sort((a, b) => a - b)
  const quiet = still[Math.floor(still.length / 2)] ?? noise
  // A digit's crossfade is half the noise at most, over a screen that stands.
  if (largest < Math.min(noise, Math.max(noise / 2, quiet * 5)))
    return { verdict: 'unseen', detail: 'nothing on the screen changed' }
  const floor = Math.min(noise, Math.max(noise / 5, quiet * 3))
  const around = steps.reduce(
    (sum, step, i) =>
      i !== at && step >= floor && Math.abs(times[i] - times[at]) <= MOTION_S
        ? sum + step
        : sum,
    0
  )
  const gap = (i: number): number =>
    i < 1 || i >= times.length ? 0 : times[i] - times[i - 1]
  const skipped = Math.max(...[at - 1, at, at + 1].map(gap))
  const share = largest / (largest + around)
  // What is a tenth of it or less, a caret's blink say, does not begin it.
  const eased =
    share <=
    mostIn(at, times, i => steps[i] >= Math.max(floor, largest / 10), takes)
  if (!eased && skipped > SKIPPED_S)
    return {
      verdict: 'unseen',
      detail: `the recording skipped ${Math.round(skipped * 1000)} ms by the largest step, ${largest.toFixed(1)}`
    }
  return {
    verdict: eased ? 'moves' : 'snaps',
    detail: `the largest step is ${largest.toFixed(1)} and those around it ${around.toFixed(1)}`
  }
}

/** Rows of a strip of the screen, one brightness for each, in a few columns. */
export type Profile = Float32Array

/** How far down the screen the header reaches, under which the rows go. */
const HEADER = 0.2

/** How many columns a strip is read in: a line of words fills only some. */
const COLUMNS = 4

/**
 * How far down a strip of the screen went between two frames, in lines of
 * it: 0 where it stands, and none where no one distance explains the new
 * frame, as where something else is drawn there. The strip is what lies
 * below the first `above` lines, into which its rows are followed and out of
 * which they come.
 */
export function shiftOf(
  before: Profile,
  after: Profile,
  above = 0
): number | undefined {
  const lines = before.length / COLUMNS
  const strip = lines - above
  const reach = Math.floor(strip / 2) + above
  const off = (by: number): number => {
    let sum = 0
    // The rows of the strip that went up are looked for above it, and those
    // in it that came down are looked for there.
    const from = by < 0 ? Math.max(0, above + by) : Math.max(above, by)
    const to = by < 0 ? lines + by : lines
    for (let y = from; y < to; y++)
      for (let c = 0; c < COLUMNS; c++)
        sum += Math.abs(after[y * COLUMNS + c] - before[(y - by) * COLUMNS + c])
    return sum / (to - from) / COLUMNS
  }
  const stands = off(0)
  // Something small lights up there, and no row has moved.
  if (stands < 0.7) return 0
  const offs = Array.from({ length: 2 * reach + 1 }, (_, i) => off(i - reach))
  const least = Math.min(...offs)
  if (least >= stands * 0.2) return undefined
  // Rows alike stand as well one row on: the least way that explains it.
  let best = Number.POSITIVE_INFINITY
  offs.forEach((one, i) => {
    if (one <= least * 1.5 + 0.1 && Math.abs(i - reach) < Math.abs(best))
      best = i - reach
  })
  return best
}

/**
 * The jumps of the rows above the composer, one line for each: a frame in
 * which they went more than 8 points, and more of their whole way than the
 * app's curve does in that time. A way read `further` than the strip, where a
 * picture that fades can look like one, only makes the whole way longer.
 */
export function rowJumps(
  shifts: Array<number | { further: number } | undefined>,
  times: number[],
  point: number
): { jumps: string[]; skipped: boolean } {
  const jumps: string[] = []
  let skipped = false
  shifts.forEach((by, at) => {
    if (typeof by !== 'number' || at === 0 || Math.abs(by) <= 8 * point) return
    let whole = Math.abs(by)
    for (const dir of [-1, 1])
      for (
        let i = at + dir;
        i > 0 &&
        i < shifts.length &&
        Math.abs(times[i] - times[at]) <= MOTION_S;
        i += dir
      ) {
        const read = shifts[i]
        const near = typeof read === 'object' ? read.further : read
        if (near == null || near === 0) continue
        if (Math.sign(near) !== Math.sign(by)) break
        whole += Math.abs(near)
      }
    const gap = (times[at] - times[at - 1]) * 1000
    const beside = Math.max(
      ...[at - 1, at, at + 1].map(i =>
        i < 1 || i >= times.length ? 0 : times[i] - times[i - 1]
      )
    )
    const share = Math.abs(by) / whole
    if (share <= mostIn(at, times, i => (shifts[i] ?? 1) !== 0)) return
    if (beside > SKIPPED_S) skipped = true
    else
      jumps.push(
        `the rows went ${(by / point).toFixed(0)} of ${(whole / point).toFixed(0)} points in one ${Math.round(gap)} ms frame at ${times[at].toFixed(2)} s`
      )
  })
  return { jumps, skipped }
}

/** What rows that go one way may come back by, in points: a frame's rounding. */
const BACK = 2

/**
 * How far rows went one way and then the other, given how far they went in each
 * frame: the lesser of the two, 0 for rows that only ever go one way. A frame
 * in which nobody can say how far they went counts for nothing, so what turned
 * in a pause of the recording, or behind a message as tall as the strip that is
 * read, is not found.
 */
export function comesBack(steps: Array<number | undefined>): number {
  let [at, lowest, highest, up, down] = [0, 0, 0, 0, 0]
  for (const by of steps) {
    at += by ?? 0
    lowest = Math.min(lowest, at)
    highest = Math.max(highest, at)
    down = Math.max(down, at - lowest)
    up = Math.max(up, highest - at)
  }
  return Math.min(up, down)
}

const wentTooFar = (by: number): string =>
  `the rows went ${by.toFixed(0)} points too far and came back`

/** The rows of a page that turned back, one line for the one that did most. */
export function rowsThatTurn(samples: MotionSamples): string[] {
  const { height } = samples.viewport
  const most = Math.max(
    0,
    ...Object.keys(samples.tracks)
      .filter(id => samples.tracks[id].label.startsWith('chat-message-row'))
      .map(id => {
        const boxes = boxesOf(id, samples)
        return comesBack(
          boxes.map((box, i) => {
            const before = boxes[i - 1]
            if (before == null || box == null) return undefined
            const sides = [before, box]
            // Off the page on both, or faded out on one: with Reduce Motion on
            // the rows take their new places so.
            const seen =
              sides.some(one => one[1] < height && one[1] + one[3] > 0) &&
              sides.every(one => one[4] >= HARDLY)
            return seen ? box[1] - before[1] : undefined
          })
        )
      })
  )
  return most > BACK ? [wentTooFar(most)] : []
}

/** A recording read frame by frame, each against the one before it. */
export interface Recording {
  times: number[]
  /** How much the screen changed, in mean brightness, and its most changed tile. */
  means: number[]
  tiles: number[]
  /** The share of the screen's tiles that changed: a whole screen comes or goes. */
  spread: number[]
  /** Frames within 100 ms of the offline bar coming or going. */
  lifted: boolean[]
  profiles: Profile[]
  /** Lines in a profile of the whole screen, of the screen's own. */
  lines: number
  height: number
}

const TILES = { across: 12, down: 24 }
/** Every so many pixels are read: a phone's frame has millions. */
const EVERY = 7
/** Lines of the screen in one of a profile's. */
const PER_LINE = 3

/** Reads a recording, below the clock and the battery. */
export async function readRecording(file: string): Promise<Recording> {
  const { width, height } = videoSize(file)
  const times = frameTimes(file)
  const first = Math.round(height * 0.06) * width
  const [foot, end] = [0.93, 0.95].map(at => Math.round(height * at) * width)
  const lines = Math.floor(height / PER_LINE)
  const recording: Recording = {
    times,
    means: [],
    tiles: [],
    spread: [],
    lifted: [],
    profiles: [],
    lines,
    height
  }
  const bars: number[] = []
  const count = TILES.across * TILES.down
  let before: Uint8Array | undefined
  let barred: boolean | undefined
  await eachGrayFrame(file, { width, height }, ({ data }) => {
    const sums = new Float64Array(count)
    const counts = new Uint32Array(count)
    let sum = 0
    let read = 0
    if (before != null)
      for (let i = first; i < data.length; i += EVERY) {
        const by = Math.abs(data[i] - before[i])
        const x = i % width
        const y = (i - x) / width
        const tile =
          Math.floor((y * TILES.down) / height) * TILES.across +
          Math.floor((x * TILES.across) / width)
        sums[tile] += by
        counts[tile]++
        sum += by
        read++
      }
    const each = Array.from(sums, (by, i) => by / Math.max(1, counts[i]))
    recording.means.push(read === 0 ? 0 : sum / read)
    recording.tiles.push(Math.max(...each))
    recording.spread.push(each.filter(by => by > 2).length / count)
    const bar = isOfflineBar(data.subarray(foot, end), width)
    if (barred != null && bar !== barred)
      bars.push(times[recording.means.length - 1])
    barred = bar
    const profile = new Float32Array(lines * COLUMNS)
    const column = width / COLUMNS
    for (let line = 0; line < lines; line++)
      for (let c = 0; c < COLUMNS; c++) {
        let light = 0
        let n = 0
        const row = line * PER_LINE * width
        for (let x = Math.floor(c * column); x < (c + 1) * column; x += 5) {
          light += data[row + x]
          n++
        }
        profile[line * COLUMNS + c] = light / n
      }
    recording.profiles.push(profile)
    before = data.slice()
  })
  // What stands on the bar follows it a frame or two later, and a keyboard
  // moves the page a frame before it reaches those lines.
  recording.lifted = recording.means.map((_, i) =>
    bars.some(at => Math.abs(times[i] - at) <= 0.1)
  )
  return recording
}

/** One change of a step, as `judgeChange` is told of it, in the recording's seconds. */
interface Strip {
  top: number
  bottom: number
}

export interface RecordedChange {
  start: number
  end: number
  /** Where the strip of rows above the composer is, as shares of the screen's height. */
  strip?: Strip
  /** Another app's screen, the photo picker, comes and goes in it. */
  picker?: boolean
  /** Nothing need show of it (`ChangeOptions.unseen`). */
  unseen?: boolean
  /** All it does is fade something out (`ChangeOptions.fadesOut`). */
  fadesOut?: boolean
  /** Something slides over the rows (`ChangeOptions.covers`). */
  covers?: boolean
  /** The rows go one way (`ChangeOptions.oneWay`). */
  oneWay?: boolean
}

/**
 * A recording's own clock can run this much behind the one a change is timed
 * by, and what a change asks of the server can reach the phone before the
 * request returns. The screen stands still for longer than that before each
 * (`change`); what moves there by itself in that time, a caret, a spinner, an
 * arrival nobody asked for or the last of the change before, is taken for this
 * one's, and can both fail it and, moving, stand for one that never showed.
 */
const EARLY_S = 0.2

/**
 * The strip of rows to judge, given where the composer's band stood before a
 * change and after it: above the higher of the two, for what the band grows by,
 * a row of chips say, comes there and is no row that moved.
 */
export function clearOfTheBand(before: Strip, after: Strip | undefined): Strip {
  return after != null && after.bottom < before.bottom ? after : before
}

/** How much of the strip of rows a message that comes leaves to them. */
const UPPER_PART = 0.6

/** How much of the screen another app's comes or goes over at once. */
const WHOLE_SCREEN = 0.5

/**
 * How one change looks in a recording: its brightness as a whole and at the
 * place that changed most, which finds a digit as well, must each spread as
 * the app's curve does, and the rows above the composer must not jump.
 */
export function judgeChange(
  recording: Recording,
  change: RecordedChange
): { verdict: AuditRow['verdict']; detail: string[] } {
  const { times } = recording
  // From the last frame before it: a pause can lie across its start.
  const next = times.findIndex(time => time >= change.start - EARLY_S)
  let first = Math.max(0, (next < 0 ? times.length : next) - 1)
  const last = times.findLastIndex(time => time <= change.end)
  // The picker is over the chat until the last frame its screen moved in.
  if (change.picker === true)
    for (let i = first; i <= last; i++)
      if (recording.spread[i] >= WHOLE_SCREEN) first = i + 1
  const within = <T>(values: T[]): T[] => values.slice(first, last + 1)
  // The first is against a frame from before it.
  const calm = (values: number[]): number[] =>
    within(values).map((by, i) =>
      i === 0 || recording.lifted[first + i] ? 0 : by
    )
  const at = within(times)

  // How bright it is changes as something fades, which takes less time than a
  // move; the rows' own way is judged by a move's (`rowJumps`).
  // Something small, an icon or a word, only ever fades, in 120 ms: up to five
  // sixths of that in one frame passes for a late start.
  const means = calm(recording.means)
  const most = means.indexOf(Math.max(...means))
  // So does a button, however dark: its change is all in a few tiles.
  const small =
    means[most] < SMALL ||
    means[most] * TILES.across * TILES.down <=
      SMALL_TILES * within(recording.tiles)[most]
  const takes = small || change.fadesOut === true ? FADE_OUT_MS : FADE_IN_MS
  const whole = verdictOf(calm(recording.means), at, NOISE, takes)
  const place =
    change.covers === true
      ? whole
      : verdictOf(calm(recording.tiles), at, TILE_NOISE, takes)
  const { strip } = change
  // A phone is about 850 points tall.
  const point = recording.height / 850
  const shifts =
    strip == null
      ? []
      : within(recording.profiles).map((profile, i, all) => {
          if (i === 0 || recording.lifted[first + i]) return undefined
          const top = Math.round(strip.top * recording.lines)
          const over = Math.min(top, Math.round(HEADER * recording.lines))
          const foot = Math.round(strip.bottom * recording.lines)
          const shift = (above: number, bottom = foot): number | undefined => {
            const cut = (from: Profile): Profile =>
              from.subarray((top - above) * COLUMNS, bottom * COLUMNS)
            return shiftOf(cut(all[i - 1]), cut(profile), above)
          }
          // Or the rows in the upper part of it alone, as something else, a
          // message that comes, is drawn below them.
          const by =
            shift(0) ?? shift(0, Math.round(top + (foot - top) * UPPER_PART))
          if (by != null) return by * PER_LINE
          // Further than the strip tells: as a part of a longer move alone.
          const further = shift(top - over)
          return further == null ? undefined : { further: further * PER_LINE }
        })
  const rows = rowJumps(shifts, at, point)
  const back =
    change.oneWay === true
      ? comesBack(
          shifts.map(by => (typeof by === 'number' ? by / point : undefined))
        )
      : 0
  // A message that fades in over the strip leaves some frames of its coming
  // unread. What one read frame of them went is then no share of the whole: a
  // jump there is not found, only rows that turn back.
  if (
    change.oneWay === true &&
    rows.jumps.length > 0 &&
    shifts.slice(1).some(by => typeof by !== 'number')
  )
    rows.jumps.length = 0
  if (back > BACK) rows.jumps.push(wentTooFar(back))
  // Something small is hardly there in the whole: its own place tells.
  const judged =
    means[most] < SMALL && place.verdict !== 'unseen' ? [place] : [whole, place]
  const seen = judged.filter(one => one.verdict !== 'unseen')
  const snaps =
    rows.jumps.length > 0 || seen.some(one => one.verdict === 'snaps')
  const skipped =
    rows.skipped || judged.some(one => one.detail.includes('skipped'))
  return {
    verdict: snaps
      ? 'snaps'
      : skipped || (seen.length === 0 && change.unseen !== true)
        ? 'unseen'
        : 'moves',
    detail: [
      `as a whole, ${whole.detail}`,
      `at one place, ${place.detail}`,
      ...rows.jumps
    ]
  }
}

interface PhoneChange extends Omit<RecordedChange, 'start' | 'end'> {
  change: string
  easedBy: EasedBy
  from: number
  to: number
}

/** What a device of Mason's client answers its screen with, as fragmented MP4. */
interface StreamedDevice {
  stream: (options: {
    fps: number
    signal: AbortSignal
  }) => Promise<{ fps: number | 'device'; body: AsyncIterable<Uint8Array> }>
}

export class MotionAudit {
  readonly rows: AuditRow[] = []
  readonly failures: string[] = []
  private readonly entered = new Set<string>()
  private readonly pending: PhoneChange[] = []
  private readonly steps: Array<{
    name: string
    body: () => Promise<void>
    after?: string
  }> = []

  private current = ''
  /** How many times the steps now run have been run before. */
  private again = 0

  constructor(
    private readonly on: {
      ctx: HarnessContext
      m: ChatDevice
      web: WebSession | undefined
      reduced: boolean
      /** Names this pass's files, as `390` or `ios`. */
      pass: string
    }
  ) {}

  /**
   * One numbered step. A step that could not be carried out is kept as a
   * failure and the next one still runs: each opens the conversation it
   * uses, so one page's trouble does not hide the rest of the audit. One that
   * goes on from another (`after`) is only ever run again with it.
   */
  async step(
    name: string,
    body: () => Promise<void>,
    after?: string
  ): Promise<void> {
    const { ctx, m, web, pass } = this.on
    this.current = name
    if (this.again === 0) this.steps.push({ name, body, after })
    const label = `${pass}-${name}${this.again === 0 ? '' : `-again-${this.again}`}`
    try {
      if (web != null) {
        await body()
        return
      }
      const { file, startedAtMs } = await this.record(label, body)
      await this.judgeRecording(file, startedAtMs)
    } catch (error) {
      // What the target cannot do blocks the scenario, never one step of it.
      if (error instanceof BlockedError) throw error
      this.failures.push(`${label}: ${String(error).slice(0, 600)}`)
      console.error(
        `${label} could not be carried out: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`
      )
      writeFileSync(
        ctx.artifact(`${label}-failed.png`),
        await m.screenshot().catch(() => Buffer.alloc(0))
      )
      writeFileSync(
        ctx.artifact(`${label}-failed.json`),
        JSON.stringify(await m.hierarchy().catch(String), null, 1)
      )
    } finally {
      this.pending.length = 0
      this.write()
    }
  }

  /**
   * Keeps a step's screen as a file. Mason's recording of an Android phone
   * takes 15 frames a second, too few to tell an eased move from a jump, so
   * its stream is asked for 60.
   */
  private async record(
    label: string,
    body: () => Promise<void>
  ): Promise<{ file: string; startedAtMs: number }> {
    const { ctx, m, pass } = this.on
    if (!pass.startsWith('android'))
      return await recordScreen(m as never, ctx.runDir, label, body)
    const file = join(ctx.runDir, `${label}.mp4`)
    const leave = new AbortController()
    const { body: video, fps } = await (m as unknown as StreamedDevice).stream({
      fps: 60,
      signal: leave.signal
    })
    const kept: Uint8Array[] = []
    let began: (() => void) | undefined
    const beginning = new Promise<void>(resolve => {
      began = resolve
    })
    const reading = (async () => {
      for await (const chunk of video) {
        kept.push(chunk)
        began?.()
      }
    })().catch((error: unknown) => {
      // It ends so once it is left; before that the step has no picture.
      if (!leave.signal.aborted) throw error
    })
    await Promise.race([beginning, reading])
    const startedAtMs = Date.now()
    if (fps !== 60) ctx.degrade(`the screen is streamed at ${String(fps)} fps`)
    try {
      await body()
    } finally {
      leave.abort()
      await reading
      writeFileSync(file, Buffer.concat(kept))
    }
    return { file, startedAtMs }
  }

  /** Makes one change and says how it looked. */
  async change(
    change: string,
    easedBy: EasedBy,
    act: () => Promise<unknown>,
    asked: ChangeOptions = {}
  ): Promise<void> {
    const { ctx, web, reduced, pass } = this.on
    const made = asked.scrolls
    const earlier = typeof made === 'function' ? made().length : 0
    if (web == null) {
      // A page that scrolls takes its rows further than any motion does, and a
      // menu's closing sheet and its copy of the message move over them.
      const strip =
        made == null &&
        asked.menu !== true &&
        asked.covers !== true &&
        asked.quick !== true
          ? await this.aboveTheComposer()
          : undefined
      await delay(250)
      const from = Date.now()
      await act()
      await delay(REST_MS)
      const to = Date.now()
      this.pending.push({
        change,
        easedBy,
        picker: asked.pickerOnPhone,
        fadesOut: asked.fadesOut,
        covers: asked.covers,
        unseen: asked.unseen,
        oneWay: asked.oneWay,
        strip:
          strip == null
            ? undefined
            : clearOfTheBand(strip, await this.aboveTheComposer()),
        from,
        to
      })
      return
    }
    const report: MotionReport = await checkMotion(
      web.page,
      `${pass}-${this.current}-${change}`,
      act,
      {
        dir: ctx.runDir,
        reducedMotion: reduced,
        entered: this.entered,
        easing: appEase,
        maxMs: asked.maxMs ?? 6000
      }
    )
    const { samples } = JSON.parse(readFileSync(report.report, 'utf8')) as {
      samples: MotionSamples
    }
    // Its own scrolls alone, timed as the frames are.
    const options: ChangeOptions =
      typeof made === 'function'
        ? {
            ...asked,
            scrolls: () =>
              made()
                .slice(earlier)
                .map(({ at, by }) => ({ at: at - report.startedAt, by }))
          }
        : asked
    if (options.rides != null) {
      const wrong = strays(options.rides, samples)
      this.add(
        change,
        easedBy,
        !report.changed ? 'unseen' : wrong.length > 0 ? 'snaps' : 'moves',
        wrong
      )
      return
    }
    const own = ownFlags(report.flags, easedBy, options, samples, reduced)
    const rows =
      easedBy === 1
        ? historyFlags(report.flags, options, samples, reduced).filter(
            flag => !own.includes(flag)
          )
        : []
    const said = (flag: MotionFlag): string => `${flag.kind}: ${flag.detail}`
    const turned = asked.oneWay === true ? rowsThatTurn(samples) : []
    const others = report.flags.filter(
      flag => !own.includes(flag) && !rows.includes(flag)
    )
    const list = others.filter(flag => besideTheConversation(flag, samples))
    // Still moving when the check gave up, how it ends was not seen.
    const seen = report.changed && report.settled.after
    this.add(
      change,
      easedBy,
      own.length + turned.length > 0 ? 'snaps' : seen ? 'moves' : 'unseen',
      [
        ...own.map(said),
        ...turned,
        ...(report.settled.after ? [] : ['it had not come to rest'])
      ],
      others.filter(flag => !list.includes(flag)).map(said),
      list.map(said)
    )
    if (rows.length > 0)
      this.add(`${change}, its rows`, 2, 'snaps', rows.map(said))
  }

  /**
   * A line of the audit read some other way: a measurement that must hold,
   * said as a sentence when it does not.
   */
  hold(change: string, easedBy: EasedBy, problems: string[]): void {
    this.add(change, easedBy, problems.length > 0 ? 'snaps' : 'moves', problems)
  }

  /** A quarter of the screen, right above the composer, where the rows are. */
  private async aboveTheComposer(): Promise<RecordedChange['strip']> {
    const nodes = flattenPublicHierarchy(await this.on.m.hierarchy())
    const band = nodes.find(
      node => node.id === 'chat-composer-band' && node.bounds != null
    )?.bounds
    const height = Math.max(
      ...nodes.flatMap(({ bounds }) =>
        bounds == null ? [] : [bounds.y + bounds.height]
      )
    )
    if (band == null || band.y / height < 0.35) return undefined
    const bottom = band.y / height
    return { top: bottom - 0.25, bottom }
  }

  /** The steps of which a gated change was not seen in its recording. */
  private unseen(): Set<string> {
    return new Set(
      this.rows
        .filter(row => row.gated && row.verdict === 'unseen')
        .map(row => row.step)
    )
  }

  /**
   * On a phone, runs the steps again, twice at most, of which the recording
   * skipped a change's frames. One that cannot be made a second time (its
   * messages were read the first time) leaves its change unseen.
   */
  async lookAgain(): Promise<void> {
    if (this.on.web != null) return
    for (this.again = 1; this.again <= 2; this.again++) {
      const names = this.unseen()
      for (const { name, after } of this.steps)
        if (names.has(name) && after != null) names.add(after)
      for (const { name, after } of this.steps)
        if (after != null && names.has(after)) names.add(name)
      if (names.size === 0) break
      for (const { name, body, after } of this.steps.filter(one =>
        names.has(one.name)
      )) {
        const [rows, failures] = [[...this.rows], this.failures.length]
        this.rows.splice(
          0,
          this.rows.length,
          ...rows.filter(row => row.step !== name)
        )
        await this.step(name, body, after)
        const now = this.rows.filter(row => row.step === name)
        // A snap seen in either look is one.
        const worst = rows
          .filter(row => row.step === name)
          .map(row => {
            const one = now.find(other => other.change === row.change)
            return one == null || row.verdict === 'snaps' ? row : one
          })
        this.rows.splice(
          0,
          this.rows.length,
          ...rows.filter(row => row.step !== name),
          ...worst,
          ...now.filter(one => !worst.some(row => row.change === one.change))
        )
        this.failures.length = failures
      }
    }
    this.again = 0
  }

  /** Throws for what is gated and what could not be carried out. */
  finish(): void {
    this.write()
    const wrong = this.rows
      .filter(row => row.gated && row.verdict !== 'moves')
      .map(
        row =>
          `${row.step} ${row.change} ${row.verdict}: ${row.detail.join('; ')}`
      )
    if (wrong.length + this.failures.length === 0) return
    throw new Error(
      [
        ...(wrong.length === 0
          ? []
          : [`${wrong.length} change(s) that must move:`, ...wrong]),
        ...(this.failures.length === 0
          ? []
          : [
              `${this.failures.length} step(s) not carried out:`,
              ...this.failures
            ])
      ].join('\n')
    )
  }

  private add(
    change: string,
    easedBy: EasedBy,
    verdict: AuditRow['verdict'],
    detail: string[],
    beside: string[] = [],
    list: string[] = []
  ): void {
    this.rows.push({
      step: this.current,
      change,
      easedBy,
      gated: easedBy <= GATED_THROUGH,
      verdict,
      detail,
      ...(beside.length === 0 ? {} : { beside }),
      ...(list.length === 0 ? {} : { list })
    })
  }

  private async judgeRecording(
    file: string,
    startedAtMs: number
  ): Promise<void> {
    if (this.pending.length === 0) return
    const recording = await readRecording(file)
    for (const { change, easedBy, from, to, ...rest } of this.pending) {
      const [start, end] = [from, to].map(at => (at - startedAtMs) / 1000)
      const { verdict, detail } = judgeChange(recording, {
        start,
        end,
        ...rest
      })
      this.add(change, easedBy, verdict, [
        ...detail,
        `${start.toFixed(1)} s to ${end.toFixed(1)} s of ${file.split('/').at(-1)}`
      ])
    }
  }

  private write(): void {
    writeFileSync(
      this.on.ctx.artifact(`${this.on.pass}-motion-audit.json`),
      JSON.stringify(
        {
          pass: this.on.pass,
          reducedMotion: this.on.reduced,
          gatedThrough: GATED_THROUGH,
          notJudged:
            'The chat list beside a wide conversation is no part of these changes: what jumps there is written down in `list` alone.',
          rows: this.rows,
          failures: this.failures
        },
        null,
        2
      )
    )
  }
}

/**
 * Watches a link card's title and description, on every animation frame, for
 * the one drawn over the other. A title's own box is at its new height in the
 * frame it wraps in; what counts is how much of it shows (`clip-path`).
 */
export async function watchForOverlap(
  page: WebSession['page'],
  title: string,
  description: string
): Promise<() => Promise<string[]>> {
  await page.evaluate(
    ([first, second]) => {
      const over: string[] = []
      const watching = { on: true, frames: 0, over }
      Object.assign(window, { overlapWatch: watching })
      // No `?.` in here: its transpiled helper is not in the page.
      const wordsIn = (card: Element, words: string): Element | undefined =>
        Array.from(card.querySelectorAll('*')).find(
          node =>
            node.childElementCount === 0 &&
            String(node.textContent).includes(words)
        )
      const foot = (node: Element, card: Element): number => {
        let shows = node.getBoundingClientRect().bottom
        for (let at = node; at !== card; at = at.parentElement!) {
          const cut = /^inset\(0px 0px ([\d.]+)px/.exec(
            getComputedStyle(at).clipPath
          )
          if (cut !== null)
            shows = Math.min(
              shows,
              at.getBoundingClientRect().bottom - Number(cut[1])
            )
        }
        return shows
      }
      const look = (): void => {
        if (!watching.on) return
        for (const card of document.querySelectorAll(
          '[data-testid="chat-link-preview"]'
        )) {
          const above = wordsIn(card, first)
          const below = wordsIn(card, second)
          if (above === undefined || below === undefined) continue
          watching.frames += 1
          const by = foot(above, card) - below.getBoundingClientRect().top
          if (by > 1)
            over.push(
              `the title is ${by.toFixed(1)} px over the description in frame ${watching.frames}`
            )
        }
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    },
    [title, description]
  )
  return async () =>
    await page.evaluate(() => {
      const watching = (
        window as unknown as {
          overlapWatch: { on: boolean; frames: number; over: string[] }
        }
      ).overlapWatch
      watching.on = false
      return watching.frames === 0
        ? ['no link card was on the page']
        : watching.over
    })
}

/** Watches a page for words nobody may see, on every animation frame. */
export async function watchForWords(
  page: WebSession['page'],
  words: string[]
): Promise<() => Promise<Array<{ at: number; words: string; how: string }>>> {
  await page.evaluate(hidden => {
    const seen: Array<{ at: number; words: string; how: string }> = []
    const started = performance.now()
    const shown = (node: Element): boolean => {
      for (let at: Element | null = node; at !== null; at = at.parentElement) {
        const style = getComputedStyle(at)
        if (Number(style.opacity) === 0 || style.visibility === 'hidden')
          return false
      }
      const box = node.getBoundingClientRect()
      return box.width > 0 && box.height > 0
    }
    const state = { on: true, seen }
    Object.assign(window, { hiddenWordsWatch: state })
    const look = (): void => {
      if (!state.on) return
      const at = Math.round(performance.now() - started)
      const walk = document.createTreeWalker(document.body, 4)
      while (walk.nextNode() !== null) {
        const text = walk.currentNode.textContent
        const parent = walk.currentNode.parentElement
        if (text === null || parent === null) continue
        for (const word of hidden)
          if (text.includes(word) && shown(parent))
            seen.push({ at, words: word, how: 'drawn' })
      }
      for (const node of Array.from(document.querySelectorAll('[aria-label]')))
        for (const word of hidden)
          if (
            node.getAttribute('aria-label')!.includes(word) &&
            node.closest('[aria-hidden="true"]') === null
          )
            seen.push({ at, words: word, how: 'label' })
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  }, words)
  return async () =>
    await page.evaluate(() => {
      const state = (
        window as unknown as {
          hiddenWordsWatch: {
            on: boolean
            seen: Array<{ at: number; words: string; how: string }>
          }
        }
      ).hiddenWordsWatch
      state.on = false
      return state.seen
    })
}
