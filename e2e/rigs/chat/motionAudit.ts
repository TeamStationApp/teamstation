/**
 * Each state change a scenario makes, watched for a snap: on the web through
 * `checkMotion`, which samples every animation frame, and on a phone through
 * Mason's recording of the screen, one a step. A change names the milestone
 * whose commit eases it. A flagged change fails the run only when that
 * milestone is gated; otherwise it is written down, as the audit of what
 * snaps.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

import {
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
import type { ChatDevice } from './messageLinkUi'

/**
 * The commits that ease the changes, in order: 1 the composer band and what
 * floats over the history, 2 the history and its bubbles, 3 the history held
 * while the engine reads it again.
 */
export type EasedBy = 1 | 2 | 3

/**
 * Changes eased by a commit up to this one must move: a snap fails the run.
 * Those after it, and all of them at 0, are only recorded.
 */
export const GATED_THROUGH: 0 | EasedBy = 2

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
}

export interface ChangeOptions {
  /** How long the page may take to come to rest. */
  maxMs?: number
  /** The change's own elements: a flag that names none of them is beside it. */
  about?: RegExp
  /** It is made from a message's menu, whose own coming and going is not judged. */
  menu?: boolean
  /**
   * On a phone another app's screen comes and goes in the same recording (the
   * photo picker), so there it is recorded and never gated.
   */
  pickerOnPhone?: boolean
  /**
   * Elements two motions of this change carry one way and then the other, such
   * as a centred card that closes up while its overlay slides away: turning
   * back is what they do.
   */
  turns?: RegExp
  /**
   * The history is scrolled in it, by the reader or by a jump: a browser moves
   * a long way in one frame, and takes the rows it leaves off the page.
   */
  scrolls?: boolean
  /**
   * Views that stay as they are in their conversation while it slides or is
   * covered: in every frame each keeps its size and its place in the pane.
   * The page's own slide is the navigation's, and is not judged.
   */
  rides?: string[]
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
    flag.elements.every(name =>
      tracksOf(name, samples).some(id => {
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
            .every(
              (o, i) => i === 0 || o >= fade[i - 1] || fade[i - 1] <= begun
            )
        )
      })
    )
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
    flag.elements.every(name =>
      tracksOf(name, samples).some(id => {
        const own = boxesOf(id, samples)
        const gone = own.findIndex(
          (box, i) => i > 0 && box == null && own[i - 1] != null
        )
        if (gone < 1 || !flag.frames.includes(gone)) return false
        const [x, y, w, h] = own[gone - 1]!
        return Object.keys(samples.tracks).some(other => {
          if (other === id) return false
          const boxes = boxesOf(other, samples)
          const before = boxes[gone - 1]
          const inside =
            before != null &&
            before[4] > 0.9 &&
            before[0] >= x - 1 &&
            before[1] >= y - 1 &&
            before[0] + before[2] <= x + w + 1 &&
            before[1] + before[3] <= y + h + 1
          if (!inside) return false
          const rest = boxes.slice(gone)
          const end = rest.findIndex(box => box == null)
          const fade = rest.slice(0, end < 0 ? undefined : end)
          return end >= 3 && fade.some(box => box![4] > 0.1 && box![4] < 0.9)
        })
      })
    )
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
 * made in the same commit, so that its rows go on with the band's edge. Rows
 * that move further than the band does are drawn off their place.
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
  const [band] = stepsOf(/^chat-composer-band$/, at, samples)
  const rows = stepsOf(/^chat-message-row/, at, samples)
  if (band == null || rows.length === 0) return false
  const by = band[1][1] - band[0][1]
  return rows.every(([from, to]) => Math.abs(to[1] - from[1] - by) <= 2)
}

/**
 * Whether rows only went with the composer band before they turned: a sent
 * draft's own room closes a frame before its message begins to grow, each
 * eased, and the end the rows stand on is the band's edge.
 */
export function wentWithTheBand(
  flag: MotionFlag,
  samples: MotionSamples
): boolean {
  if (flag.kind !== 'backwards') return false
  const turn = flag.frames.at(-1)!
  const moved = (label: RegExp): number[] =>
    Object.keys(samples.tracks)
      .filter(id => label.test(samples.tracks[id].label))
      .flatMap(id => {
        const boxes = boxesOf(id, samples)
        const [before, after] = [boxes[0], boxes[turn]]
        return before == null || after == null ? [] : [after[1] - before[1]]
      })
  const [band] = moved(/^chat-composer-band$/)
  const rows = moved(/^chat-message-row/)
  return (
    band != null &&
    band > 0 &&
    rows.length > 0 &&
    // The message can have begun to grow under them by then.
    rows.every(by => by <= band + 2 && Math.abs(by - rows[0]) <= 1)
  )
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
    flag.elements.every(name => {
      const went = tracksOf(name, samples).flatMap(id => {
        const boxes = boxesOf(id, samples)
        const [before, after] = [boxes[at - 1], boxes[at]]
        return before != null &&
          before[4] > 0 &&
          before[5] > 0 &&
          (after == null || after[5] === 0)
          ? [before]
          : []
      })
      return (
        went.length > 0 &&
        went.every(
          ([, y, , h]) =>
            y >= header[0][1] - 1 && y + h <= header[0][1] + header[0][3] + 1
        )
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
  return flag.elements.every(name =>
    tracksOf(name, samples).some(id => {
      const boxes = boxesOf(id, samples)
      const before = boxes[at - 1]
      if (before == null || before[5] === 0 || boxes[at]?.[5] !== 0)
        return false
      const fade = boxes.slice(at).flatMap(box => (box == null ? [] : [box[4]]))
      return (
        fade.every((o, i) => i === 0 || o <= fade[i - 1]) &&
        new Set(fade.filter(o => o > 0 && o < before[4])).size >= 3
      )
    })
  )
}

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
  if (at < 1 || frames[at].t - frames[at - 1].t < 20) return false
  return flag.elements.every(name =>
    tracksOf(name, samples).some(id => {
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
  )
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
  return flag.elements.every(
    name =>
      !name.startsWith('chat-') &&
      tracksOf(name, samples).some(id => {
        const boxes = boxesOf(id, samples)
        const [before, after] = [boxes[at - 1], boxes[at]]
        return (
          before != null &&
          after != null &&
          Math.abs(after[1] - before[1]) <= 1 &&
          after[3] > before[3] &&
          cards.some(
            ([, card]) =>
              after[0] >= card[0] && after[0] + after[2] <= card[0] + card[2]
          )
        )
      })
  )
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
export function paintsNothing(flag: MotionFlag): boolean {
  if (flag.kind === 'snap')
    return (
      flag.edge === 'right' &&
      // Its words' own boxes are as wide; the words stand where they were.
      flag.elements.some(name => name.startsWith('chat-message-body-')) &&
      flag.elements.every(name => !/^chat-(?!message-body-)/.test(name))
    )
  if (flag.elements.every(name => NAMED_ANEW.test(name))) return true
  return (
    flag.kind === 'swap' &&
    flag.elements.every(name => /^chat-composer(:|$)/.test(name))
  )
}

/**
 * Whether what a flag names was out of sight on one side of its frame: not
 * drawn in the history's own view, or wholly behind the composer band.
 */
export function outOfSight(flag: MotionFlag, samples: MotionSamples): boolean {
  if (!/^(snap|pop-in|pop-out|exit-snap)$/.test(flag.kind)) return false
  const at = flag.frames.at(-1)!
  const [band] = stepsOf(/^chat-composer-band$/, at, samples)
  const hidden = (box: Box | undefined): boolean =>
    box != null &&
    (box[5] === 0 ||
      (band != null &&
        box[1] >= Math.min(band[0][1], band[1][1]) - ABOVE_THE_BAND))
  return flag.elements.every(name =>
    tracksOf(name, samples).some(id => {
      const boxes = boxesOf(id, samples)
      const [before, after] = [boxes[at - 1], boxes[at]]
      if (before == null && after == null) return false
      return hidden(before) || hidden(after)
    })
  )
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
    flag.elements.every(
      name =>
        /\.(jpg|mp4|txt)$/.test(name) &&
        tracksOf(name, samples).some(id => {
          const boxes = boxesOf(id, samples)
          return boxes.some((box, i) => {
            const before = boxes[i - 1]
            return (
              before != null &&
              box != null &&
              before[3] > 0 &&
              (box[3] > before[3] * 2 || box[3] * 2 < before[3])
            )
          })
        })
    )
  )
}

/**
 * Whether the app's offline bar came or went in a flag's frames, and with it
 * the foot of the page: the connection's doing, not the change's.
 */
export function withTheOfflineBar(
  flag: MotionFlag,
  flags: MotionFlag[]
): boolean {
  if (flag.elements.every(name => name.startsWith('offlineBanner'))) return true
  return (
    flag.kind === 'snap' &&
    flag.elements.includes('chat-composer-band') &&
    flags.some(
      other =>
        other.elements.some(name => name.startsWith('offlineBanner')) &&
        Math.abs(other.frames.at(-1)! - flag.frames.at(-1)!) <= 1
    )
  )
}

/** Whether the rows on show all moved by one scroll, or left with it. */
function scrolled(flag: MotionFlag): boolean {
  if (flag.kind === 'snap')
    return (
      flag.elements.length > 5 &&
      flag.elements.some(name => /^chat-(message|arriving)-row/.test(name))
    )
  // Further than a screen is the scroll's own way, never an element's.
  if (flag.kind === 'backwards') return (flag.px ?? 0) > 1000
  // A row far from where the reader goes is taken off the page.
  return (
    /^(pop|exit)/.test(flag.kind) &&
    !flag.elements.some(name => name.startsWith('chat-highlight'))
  )
}

/** Whether an exit is hidden behind the same thing, drawn whole in its place. */
export function coveredByItsLike(
  flag: MotionFlag,
  samples: MotionSamples
): boolean {
  return (
    (flag.kind === 'pop-out' || flag.kind === 'exit-snap') &&
    flag.elements.every(name => {
      const alike = tracksOf(name, samples).map(id => boxesOf(id, samples))
      return alike.some((own, one) => {
        const gone = own.findIndex(
          (box, i) => i > 0 && box == null && own[i - 1] != null
        )
        const last = own[gone - 1]
        return (
          gone > 0 &&
          last != null &&
          flag.frames.includes(gone) &&
          alike.some((other, two) => {
            const over = other[gone]
            return (
              one !== two &&
              over != null &&
              over[4] >= 0.95 &&
              last.slice(0, 4).every((n, i) => Math.abs(n - over[i]) < 1)
            )
          })
        )
      })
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
  // The newest message's words are in the list too, under one name with the
  // message: what did what the flag says is the one it is about.
  const moves = flag.kind === 'snap' || flag.kind === 'reduced-slide'
  const did = flag.elements.flatMap(name =>
    tracksOf(name, samples).flatMap(id => {
      const boxes = boxesOf(id, samples)
      const [was, is] = [boxes[from], boxes[to]]
      if (was == null || is == null)
        return !moves &&
          was !== is &&
          // The message's own copy is still clear as it mounts.
          (is ?? was!)[4] >= 0.95
          ? [is ?? was!]
          : []
      const moved = Math.max(
        Math.abs(is[0] - was[0]),
        Math.abs(is[1] - was[1]),
        Math.abs(is[0] + is[2] - was[0] - was[2]),
        Math.abs(is[1] + is[3] - was[1] - was[3])
      )
      return moves && moved >= Math.max(1, (flag.px ?? 8) - 1) ? [is] : []
    })
  )
  if (did.length > 0 && did.every(box => box[0] + box[2] <= pane[0] + 1))
    return true
  // What jumped together with a row of the list is the list's.
  if (
    flag.elements.some(name =>
      /^(chat-(conversation-cnv|row-separator|conversation-list)|Conversation actions: )/.test(
        name
      )
    ) &&
    !flag.elements.includes('chat-viewport')
  )
    return true
  const changed = flag.elements.flatMap(name =>
    tracksOf(name, samples).flatMap(id => {
      const boxes = boxesOf(id, samples)
      const [was, is] = [boxes[from], boxes[to]]
      const same =
        was === is ||
        (was != null && is?.every((n, i) => n === was[i]) === true)
      const box = is ?? was
      return same || box == null ? [] : [box]
    })
  )
  return (
    changed.length > 0 && changed.every(box => box[0] + box[2] <= pane[0] + 1)
  )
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
      carriesItsRows(flag, samples) ||
      wentBehindTheHeader(flag, samples) ||
      fadesAsItCloses(flag, samples) ||
      wrapsInItsCard(flag, samples) ||
      paintsNothing(flag) ||
      withTheOfflineBar(flag, flags)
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
        wentWithTheBand(flag, samples) ||
        oneNameTwoThings(flag, samples) ||
        (options.scrolls === true && scrolled(flag)) ||
        (reduced &&
          (boxOfWhatFades(flag, samples) ||
            movesByFading(flag, samples) ||
            (flag.kind === 'snap'
              ? PLACED_AT_ONCE.test(elements[0]) ||
                HISTORY_PLACED_AT_ONCE.test(elements[0])
              : elements.every(name => GLASS.test(name)))))
      )
    if (
      reduced &&
      (boxOfWhatFades(flag, samples) || movesByFading(flag, samples))
    )
      return false
    if (reduced && flag.kind === 'snap') {
      if (
        PLACED_AT_ONCE.test(elements[0]) &&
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

/** A pause after a phone's change, so its last frame is at rest. */
const REST_MS = 1000
/** A mean luma change below this is a recording's own noise. */
const NOISE = 0.1
/**
 * A pause between two frames of a recording that is longer than this hides a
 * good part of a motion of 220 ms, which does most of its way early: an
 * Android phone's screen is recorded only as it can be.
 */
const SKIPPED_S = 0.05
/**
 * A change this large of the lines by the foot of the screen is the app's
 * dark offline bar, which comes under everything and lifts it: not the change
 * being made.
 */
const OFFLINE_BAR = 25
/** The app's motions here take 220 ms at most. */
const MOTION_S = 0.25
/** What moves beside the largest change, if it is this much of it, eases it. */
const EASED_SHARE = 0.2

/**
 * How a change looks in a recording, from the mean luma difference of each
 * frame to the one before it. An eased move spreads over the frames of its
 * 220 ms, most of it early, so those around its largest step carry a good part
 * of it; a snap is one large step with next to nothing around it. It is
 * coarse: two parts that change at once are read as one, so a snap beside a
 * scroll or a keyboard is not found here. The recording itself is the evidence
 * there. Where it skipped frames right by a step that looks like a snap, it
 * proves neither.
 */
export function verdictOf(
  steps: number[],
  times: number[]
): {
  verdict: AuditRow['verdict']
  detail: string
} {
  const largest = Math.max(0, ...steps)
  if (largest < NOISE)
    return { verdict: 'unseen', detail: 'nothing on the screen changed' }
  const at = steps.indexOf(largest)
  // A line of small words fades by less than that a frame. Where the rest of
  // the recording stands still, so much less is a change too.
  const still = steps
    .filter((_, i) => Math.abs(times[i] - times[at]) > MOTION_S)
    .sort((a, b) => a - b)
  const quiet = still[Math.floor(still.length / 2)] ?? NOISE
  const floor = Math.min(NOISE, Math.max(NOISE / 5, quiet * 3))
  const around = steps.reduce(
    (sum, step, i) =>
      i !== at && step >= floor && Math.abs(times[i] - times[at]) <= MOTION_S
        ? sum + step
        : sum,
    0
  )
  const skipped = Math.max(
    ...[at - 1, at, at + 1].map(i =>
      i < 1 || i >= times.length ? 0 : times[i] - times[i - 1]
    )
  )
  const eased = around / largest >= EASED_SHARE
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

interface PhoneChange {
  change: string
  easedBy: EasedBy
  gateable: boolean
  from: number
  to: number
}

export class MotionAudit {
  readonly rows: AuditRow[] = []
  readonly failures: string[] = []
  private readonly entered = new Set<string>()
  private readonly pending: PhoneChange[] = []
  private current = ''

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
   * uses, so one page's trouble does not hide the rest of the audit.
   */
  async step(name: string, body: () => Promise<void>): Promise<void> {
    const { ctx, m, web, pass } = this.on
    this.current = name
    const label = `${pass}-${name}`
    try {
      if (web != null) {
        await body()
        return
      }
      const { file, startedAtMs } = await recordScreen(
        m as never,
        ctx.runDir,
        label,
        body
      )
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

  /** Makes one change and says how it looked. */
  async change(
    change: string,
    easedBy: EasedBy,
    act: () => Promise<unknown>,
    options: ChangeOptions = {}
  ): Promise<void> {
    const { ctx, web, reduced, pass } = this.on
    if (web == null) {
      await delay(250)
      const from = Date.now()
      await act()
      await delay(REST_MS)
      this.pending.push({
        change,
        easedBy,
        gateable: options.pickerOnPhone !== true,
        from,
        to: Date.now()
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
        maxMs: options.maxMs ?? 6000
      }
    )
    const { samples } = JSON.parse(readFileSync(report.report, 'utf8')) as {
      samples: MotionSamples
    }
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
    const said = (flag: MotionFlag): string => `${flag.kind}: ${flag.detail}`
    this.add(
      change,
      easedBy,
      !report.changed ? 'unseen' : own.length > 0 ? 'snaps' : 'moves',
      own.map(said),
      report.flags.filter(flag => !own.includes(flag)).map(said)
    )
  }

  /**
   * A line of the audit read some other way: a measurement that must hold,
   * said as a sentence when it does not.
   */
  hold(change: string, easedBy: EasedBy, problems: string[]): void {
    this.add(change, easedBy, problems.length > 0 ? 'snaps' : 'moves', problems)
  }

  /** Throws for what is gated and what could not be carried out. */
  finish(): void {
    this.write()
    const wrong = this.rows
      .filter(
        row =>
          row.gated &&
          (row.verdict === 'snaps' ||
            // Too small a change for a whole recording's mean, such as a
            // digit, is not found on a phone: it is written down as unseen.
            (row.verdict === 'unseen' && this.on.web != null))
      )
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
    gateable = true
  ): void {
    this.rows.push({
      step: this.current,
      change,
      easedBy,
      gated: gateable && easedBy <= GATED_THROUGH,
      verdict,
      detail,
      ...(beside.length === 0 ? {} : { beside })
    })
  }

  /** Every frame against the one before it, below the clock and the battery. */
  private async judgeRecording(
    file: string,
    startedAtMs: number
  ): Promise<void> {
    if (this.pending.length === 0) return
    const size = videoSize(file)
    const top = Math.round(size.height * 0.06) * size.width
    const times = frameTimes(file)
    const [foot, end] = [0.93, 0.95].map(
      at => Math.round(size.height * at) * size.width
    )
    const steps: number[] = []
    let lifted = Number.NEGATIVE_INFINITY
    let before: Uint8Array | undefined
    await eachGrayFrame(file, size, ({ data }) => {
      let sum = 0
      let count = 0
      let below = 0
      if (before != null) {
        // Every seventh pixel: a phone's frame has millions.
        for (let i = top; i < data.length; i += 7) {
          sum += Math.abs(data[i] - before[i])
          count++
        }
        for (let i = foot; i < end; i++) below += Math.abs(data[i] - before[i])
      }
      // What stands on the bar follows it a frame or two later, and a keyboard
      // moves the page a frame before it reaches those lines.
      const now = times[steps.length]
      if (below / (end - foot) > OFFLINE_BAR) {
        lifted = now
        for (let i = steps.length - 1; i >= 0 && now - times[i] <= 0.1; i--)
          steps[i] = 0
      }
      steps.push(count === 0 || now - lifted <= 0.1 ? 0 : sum / count)
      before = data.slice()
    })
    for (const { change, easedBy, gateable, from, to } of this.pending) {
      const [start, end] = [from, to].map(at => (at - startedAtMs) / 1000)
      // From the last frame before it: a pause can lie across its start.
      const first = Math.max(0, times.findIndex(time => time >= start) - 1)
      const within = (_: number, i: number): boolean =>
        i >= first && times[i] <= end
      const { verdict, detail } = verdictOf(
        steps.filter(within),
        times.filter(within)
      )
      this.add(
        change,
        easedBy,
        verdict,
        [
          `${detail}, ${start.toFixed(1)} s to ${end.toFixed(1)} s of ${file.split('/').at(-1)}`
        ],
        [],
        gateable
      )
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
