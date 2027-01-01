import React, { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import {
  type GestureResponderEvent,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type ViewProps
} from 'react-native'
import Animated, {
  interpolateColor,
  useAnimatedStyle
} from 'react-native-reanimated'

import type { LineupPlayer } from '../../../common/api'
import {
  addInning,
  alignPlan,
  clearPlan,
  DEFAULT_PLAN_INNINGS,
  duplicatedCells,
  type GamePlan,
  MAX_PLAN_INNINGS,
  type PlanCell,
  planCellEntry,
  planCellOf,
  planCellsFor,
  planHasPositions,
  planPositionErrors,
  removeInning
} from '../../../common/gamePlan'
import type { GameRules } from '../../../common/gameRules/types'
import {
  planDocumentFileName,
  type PlanDocumentInfo,
  planDocumentTitle,
  planPdf
} from '../../../common/planPdf'
import { type PlanSameDay, planWarnings } from '../../../common/planWarnings'
import type { PlayingTimeRules } from '../../../common/playingTimeRules'
import { ButtonIcon } from '../../components/ButtonIcon'
import { Reveal, useLeaving } from '../../components/Reveal'
import { TickerText } from '../../components/TickerText'
import { useConfirmedAction } from '../../components/useConfirmedAction'
import { useEased } from '../../components/useEased'
import { useMotionPreference } from '../../components/useMotionPreference'
import { lstrings, sprintf } from '../../locales/strings'
import { HelpSheet } from '../HelpSheet'
import { RosterDrag, RosterDragGroup } from '../RosterDrag'
import {
  measureRosterView,
  RosterClipContext,
  useRosterGesture
} from '../RosterDragContext'
import { useScoringSheetTheme } from '../scoringSheetTheme'
import { positionsFor } from '../scoringTypes'
import { HeldSheet } from '../useHeldSheet'
import { SettledListContext } from '../useSettledCards'
import {
  NativePlanCell,
  PLAN_REFUSAL_MS,
  type PlanCellActions,
  WebPlanCell
} from './PlanCell'
import { PlanColumnBox, usePlanColumns } from './PlanColumnBox'
import { printPlanDocument, sharePlanDocument } from './planDocument'
import type { PlanDocumentAnchor } from './planDocumentAnchor'
import {
  type AssignDrag,
  moveAssignDrag,
  type PickerTarget,
  type PlanCellAddress,
  type PlanPoint,
  releaseAssignDrag,
  startAssignDrag
} from './planGesture'
import {
  PLAN_HEADER_HEIGHT,
  PLAN_MAX_WIDTH,
  PLAN_PICKER_HEIGHT,
  PLAN_PICKER_WIDTH,
  PLAN_PILL_BLUE,
  PLAN_PLAYER_WIDTH,
  PLAN_ROW_HEIGHT,
  PLAN_SLOT_WIDTH,
  planColumnWidth,
  planPickerTop
} from './planLayout'
import { PLAN_TAB_GAP } from './PlanMessages'
import { CrossFade, FadeMark, LeavingContext, useIsLeaving } from './planMotion'
import { PlanPickers } from './PlanPickers'
import { PlanPositionErrors } from './PlanPositionErrors'
import {
  PlanInningsRow,
  PlanNameRow,
  type PlanRowMove,
  usePlanRowKeys
} from './planRows'
import { PlanWarnings } from './PlanWarnings'

const AnimatedText = Animated.createAnimatedComponent(Text)

/**
 * What the plan's warnings are judged by: the rules and the day's other
 * games from `GET /games/:gameId/plans`, and from the game the screen
 * holds, whether it is final and the innings it reached.
 */
export interface PlanContext {
  rules: PlayingTimeRules | null
  /** The game's rules: they say which positions the team fields. */
  gameRules: GameRules
  sameDay: PlanSameDay
  status: 'scheduled' | 'inProgress' | 'final'
  playedInnings?: number
  /** The game, which names the plan's PDF. */
  document?: PlanDocumentInfo
}

/** A batter of the plan's side, in batting order. */
export interface PlanBatter {
  /** His id in the game. */
  id: number
  /** Who he is, which his plan row is matched by. */
  player: LineupPlayer
  /** His name as the side shows it, and his jersey number or ''. */
  name: string
  jersey: string
}

/** A plan row's player: "Ruth #7", the name first; "Ruth" with no number. */
export const planBatterLabel = ({ name, jersey }: PlanBatter): string =>
  jersey === '' ? name : `${name} #${jersey}`

const NOWHERE: PlanDocumentAnchor = { x: 0, y: 0, width: 0, height: 0 }
/** The Share and Print pills' height. */
const PLAN_PILL_HEIGHT = 44
/** The longest a Share or Print press holds off the next one. */
const PLAN_HANDOFF_MS = 3000

/** Where a control is in the window: nowhere, when it is not drawn. */
async function anchorOf(
  node: React.ComponentRef<typeof View> | null
): Promise<PlanDocumentAnchor> {
  return await new Promise(resolve => {
    if (node == null) {
      resolve(NOWHERE)
      return
    }
    node.measureInWindow((x, y, width, height) => {
      resolve({ x, y, width, height })
    })
  })
}

/** The vertical scroll the row drag auto-scrolls. */
const SCROLL_NAME = 'Plan sheet'
/**
 * How soon after the press that closed the web's picker its click comes, at
 * most, to be taken as that press's and stopped.
 */
const PLAN_CLOSING_CLICK_MS = 1000

/** The rows and innings each arrow key moves the web's highlight by. */
const ARROWS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1]
}

/**
 * The cell an arrow key highlights: the next one its way, held at the
 * sheet's edges, or the first cell when none is highlighted yet.
 */
function steppedCell(
  at: PlanCellAddress | undefined,
  [rows, innings]: readonly [number, number],
  plan: Pick<GamePlan, 'innings' | 'rows'>
): PlanCellAddress {
  if (at == null) return { row: 0, inning: 0 }
  const held = (value: number, count: number): number =>
    Math.max(0, Math.min(count - 1, value))
  return {
    row: held(at.row + rows, plan.rows.length),
    inning: held(at.inning + innings, plan.innings)
  }
}

/**
 * What the web's sheet reads of the DOM — its keys, clipboard, focus and
 * presses — typed here because the phone's build has no DOM library to type
 * it with.
 */
interface WebEvent {
  target: unknown
  preventDefault: () => void
  stopPropagation: () => void
}
interface WebKeyEvent extends WebEvent {
  key: string
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
}
interface WebClipboardEvent extends WebEvent {
  clipboardData: {
    getData: (format: string) => string
    setData: (format: string, data: string) => void
  } | null
}
interface WebPressEvent extends WebEvent {
  button: number
}
type WebListen<Events> = <Type extends keyof Events & string>(
  type: Type,
  listener: (event: Events[Type]) => void,
  capture?: boolean
) => void
interface WebTarget<Events> {
  addEventListener: WebListen<Events>
  removeEventListener: WebListen<Events>
}
type WebGrid = WebTarget<{
  keydown: WebKeyEvent
  copy: WebClipboardEvent
  paste: WebClipboardEvent
  focusin: WebEvent
}>
interface WebPage {
  document?: WebTarget<{ pointerdown: WebPressEvent; click: WebEvent }> & {
    activeElement: unknown
  }
  window?: {
    getSelection: () => {
      collapse: (node: unknown, offset: number) => void
    } | null
  }
}
const webPage = globalThis as WebPage
/** Whether a ref's node is a DOM element, which takes listeners. */
const listens = (node: unknown): node is WebGrid =>
  typeof (node as Partial<WebGrid> | null)?.addEventListener === 'function'

/** Whether a DOM node holds another (or is it), for the web's focus. */
const holds = (node: unknown, other: unknown): boolean =>
  other != null &&
  (node as { contains?: (other: unknown) => boolean } | null)?.contains?.(
    other
  ) === true

/**
 * The coach's game plan: a row of a blue Help and a red Clear, then a sheet
 * of the lineup in batting order, one column per inning, two characters wide
 * on a phone and wider on a wider window, then each inning's position
 * errors, then the playing-time warnings, then the blue Share and Print
 * pills, which make a PDF of the plan. The player column stays put while
 * the innings scroll sideways. A cell is set by typing (web) or from the field picker;
 * a player is dragged up or down to change the batting order, and his row's
 * innings move with him. A plan is on while any cell holds a position, so
 * every change carries that as `enabled`. The innings added past the first
 * six have red numbers, which delete their inning once confirmed.
 */
export function PlanTab(props: {
  plan: GamePlan
  batters: readonly PlanBatter[]
  context: PlanContext
  onChange: (plan: GamePlan) => void
  /** A player dropped on a row: the Lineup tab's own move. */
  onDrop: (id: number, index: number, edge?: 'before' | 'after') => void
  /** A player moved by the keyboard, a row at a time. */
  onReorder: (id: number, delta: number) => void
  /**
   * After the first pitch, as on the Lineup tab, a drop swaps two batters,
   * so a row shows no insertion edge.
   */
  locked?: boolean
  /** Counts the editor's redraws in place: with a new one the picker closes. */
  redraws?: number
  /**
   * On a phone, the picker's close while it is open, and undefined once it
   * shuts: the screen around the sheet takes a tap outside it to close it,
   * as the sheet's own backdrop does.
   */
  onPicker?: (close: (() => void) | undefined) => void
  /** The platform, which decides the cells: the app's own but for tests. */
  os?: string
}): React.ReactElement {
  return (
    <RosterDragGroup>
      <PlanSheet {...props} os={props.os ?? Platform.OS} />
    </RosterDragGroup>
  )
}

/** A batter's row of the sheet, as it stands or as it last did. */
interface PlanSheetRow {
  key: string
  batter: PlanBatter
  index: number
  cells: GamePlan['rows'][number]['cells']
  fullName: string
}
const rowKeyOf = (row: PlanSheetRow): string => row.key

/** Words whose colour eases as their row or inning is marked, and back. */
function MarkedText({
  marked,
  style,
  children
}: {
  marked: boolean
  style: React.ComponentProps<typeof Text>['style']
  children: React.ReactNode
}): React.ReactElement {
  const {
    scoringSurface: { accent, mutedText }
  } = useScoringSheetTheme()
  const lit = useEased(marked)
  const color = useAnimatedStyle(
    () => ({
      color: interpolateColor(lit.value, [0, 1], [mutedText, accent])
    }),
    [lit, mutedText, accent]
  )
  return (
    <AnimatedText selectable={false} style={[style, color]}>
      {children}
    </AnimatedText>
  )
}

/** A batter's name, which is dragged up and down the order. */
function PlanName({
  batter,
  index,
  fullName,
  lifted,
  locked,
  onDrop,
  onReorder
}: {
  batter: PlanBatter
  index: number
  fullName: string
  lifted: boolean
  locked: boolean
  onDrop: (id: number, index: number, edge?: 'before' | 'after') => void
  onReorder: (id: number, delta: number) => void
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const surface = theme.scoringSurface
  // On his way out he is no row to drop on: another has his place.
  const leaving = useIsLeaving()
  return (
    <RosterDrag
      playerId={batter.id}
      targetId={leaving ? undefined : `plan-${index}`}
      insertion={locked ? undefined : 'row'}
      fixed
      immediate
      immediateMouseDrag
      label={`Reorder ${fullName}`}
      onDropPlayer={(player, edge) => {
        onDrop(player, index, edge)
        // Swapped with himself, a batter goes back.
        return edge != null || player !== batter.id
      }}
      onReorder={delta => {
        onReorder(batter.id, delta)
      }}
    >
      <View
        testID={leaving ? undefined : `Plan player ${index + 1}`}
        style={{
          height: PLAN_ROW_HEIGHT - 1,
          justifyContent: 'center',
          paddingLeft: 6,
          paddingRight: 4,
          borderRadius: 6,
          backgroundColor: lifted ? surface.active : undefined
        }}
      >
        {/* A name wider than the column pans. */}
        <TickerText
          selectable={false}
          style={{
            color: surface.text,
            fontFamily: theme.regularTextFont,
            fontSize: 15
          }}
        >
          {planBatterLabel(batter)}
        </TickerText>
      </View>
    </RosterDrag>
  )
}

const pointOf = (event: GestureResponderEvent): PlanPoint => ({
  x: event.nativeEvent.pageX,
  y: event.nativeEvent.pageY
})

function PlanSheet({
  plan,
  batters,
  context,
  onChange,
  onDrop,
  onReorder,
  locked = false,
  redraws = 0,
  onPicker,
  os
}: {
  plan: GamePlan
  batters: readonly PlanBatter[]
  context: PlanContext
  onChange: (plan: GamePlan) => void
  onDrop: (id: number, index: number, edge?: 'before' | 'after') => void
  onReorder: (id: number, delta: number) => void
  locked?: boolean
  redraws?: number
  onPicker?: (close: (() => void) | undefined) => void
  os: string
}): React.ReactElement {
  const theme = useScoringSheetTheme()
  const surface = theme.scoringSurface
  const web = os === 'web'
  const engine = useRosterGesture()
  // The inning columns grow with the window, up to three times a phone's.
  const column = planColumnWidth(useWindowDimensions().width)
  const players = useMemo(() => batters.map(batter => batter.player), [batters])
  const aligned = useMemo(() => alignPlan(plan, players), [plan, players])
  // The rows as they come, go and move: his name and his innings are two
  // panes, which move as one.
  const ids = useMemo(() => batters.map(({ id }) => id), [batters])
  const rowKeys = usePlanRowKeys(ids)
  const sheetRows = useMemo(
    () =>
      batters.map((batter, index): PlanSheetRow => ({
        key: rowKeys[index],
        batter,
        index,
        cells: aligned.rows[index].cells,
        fullName: aligned.rows[index].player.fullName
      })),
    [batters, rowKeys, aligned]
  )
  const { entries: rows, gone: rowGone } = useLeaving(sheetRows, rowKeyOf)
  const names = useRef<React.ComponentRef<typeof View>>(null)
  const settling = useMemo(() => ({ list: names, atOnce: false }), [])
  const moves = useRef(new Map<string, PlanRowMove>())
  // A row just dropped is drawn in its new place, as the others ease.
  const [dropped, setDropped] = useState<number>()
  useEffect(() => {
    if (dropped != null) setDropped(undefined)
  }, [dropped])
  const reduced = useMotionPreference(true)
  const { columns, removing } = usePlanColumns(
    aligned,
    aligned.innings < MAX_PLAN_INNINGS
  )
  // Live: every cell and every move of a player is judged again at once.
  const warnings = useMemo(
    () =>
      planWarnings({
        plan: aligned,
        rules: context.rules,
        gameRules: context.gameRules,
        playedInnings: context.playedInnings,
        final: context.status === 'final',
        sameDay: context.sameDay
      }),
    [aligned, context]
  )
  // Each inning that is not a complete, unique field, and its doubled cells.
  // A final game that stopped short is judged on the innings it reached.
  const reached =
    context.status === 'final' && context.playedInnings != null
      ? context.playedInnings
      : aligned.innings
  const { gameRules } = context
  const positionErrors = useMemo(
    () => planPositionErrors(aligned, reached, gameRules),
    [aligned, reached, gameRules]
  )
  const doubled = useMemo(
    () => duplicatedCells(aligned, positionErrors),
    [aligned, positionErrors]
  )
  // Every change says whether the plan is now on: whether it holds a
  // position the team fields.
  const emit = (next: GamePlan): void => {
    onChange({ ...next, enabled: planHasPositions(next, gameRules) })
  }
  const current = useRef({ aligned, onChange: emit })
  current.current = { aligned, onChange: emit }
  const setCell = (at: PlanCellAddress, value: PlanCell): void => {
    const { aligned: shown, onChange: change } = current.current
    change({
      ...shown,
      rows: shown.rows.map((row, index) =>
        index !== at.row
          ? row
          : {
              ...row,
              cells: row.cells.map((cell, inning) =>
                inning === at.inning ? value : cell
              )
            }
      )
    })
  }

  /**
   * A position chosen from the picker, by a tap, a hold or a drag alike:
   * the cell's own value again takes it off, to the bench.
   */
  const pick = (at: PlanCellAddress, value: PlanCell): void => {
    const own = current.current.aligned.rows[at.row].cells[at.inning]
    setCell(at, value === own ? '' : value)
  }

  const [picking, setPicking] = useState<PlanCellAddress>()
  const [drag, setDrag] = useState<AssignDrag>()
  const dragging = useRef<AssignDrag | undefined>(undefined)
  const rootOwns = useRef(false)
  const targets = useRef<PickerTarget[]>([])
  const measureTargets = useRef<(() => Promise<PickerTarget[]>) | null>(null)
  /** The targets where they are now, kept for the next move. */
  const remeasure = async (): Promise<PickerTarget[]> => {
    const found = (await measureTargets.current?.()) ?? targets.current
    targets.current = found
    return found
  }
  const [held, setHeld] = useState(false)
  const [touching, setTouching] = useState(false)
  const [lifted, setLifted] = useState<number>()
  const [refusal, setRefusal] = useState<string>()
  useEffect(() => {
    const listen = (): void => {
      setLifted(
        engine.preview?.cardRect != null ? engine.active?.id : undefined
      )
    }
    engine.heldListeners.add(setHeld)
    engine.listeners.add(listen)
    return () => {
      engine.heldListeners.delete(setHeld)
      engine.listeners.delete(listen)
    }
  }, [engine])

  // The sheet's own vertical scroll, which a row drag scrolls at its edges.
  const port = useRef<React.ComponentRef<typeof View>>(null)
  const scroller = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const offset = useRef(0)
  const content = useRef(0)
  // Its size and how far it is scrolled only place the picker: they change by
  // the frame, and the sheet is drawn for them only while a picker is open.
  const area = useRef({ width: 0, height: 0 })
  const [, place] = useReducer((count: number) => count + 1, 0)
  const [sheetTop, setSheetTop] = useState(0)
  const measure = useRef(
    async () => await measureRosterView(port.current)
  ).current
  useEffect(() => {
    engine.scrolls.set(SCROLL_NAME, {
      measure,
      offset: () => offset.current,
      scroll: delta => {
        offset.current = Math.max(
          0,
          Math.min(
            content.current - area.current.height,
            offset.current + delta
          )
        )
        scroller.current?.scrollTo({ y: offset.current, animated: false })
      }
    })
    return () => {
      engine.scrolls.delete(SCROLL_NAME)
    }
  }, [engine, measure])

  // The web's spreadsheet. A click highlights a cell and opens the picker
  // for it, and the grid, which takes the focus, reads the keys, the copy
  // and the paste for that cell: no text field is focused, and no text is
  // selected. A position's first key writes it at once (C waits for an F,
  // which makes CF); Delete benches; the arrows move the highlight.
  const tab = useRef<React.ComponentRef<typeof View>>(null)
  const grid = useRef<React.ComponentRef<typeof View>>(null)
  const pickerNode = useRef<React.ComponentRef<typeof View>>(null)
  const [highlight, setHighlight] = useState<PlanCellAddress>()
  const [editing, setEditing] = useState('')
  const [refused, setRefused] = useState<PlanCellAddress>()
  // Another lineup or plan drawn in the same rows: what was open, lit or
  // being typed was for whoever stood there before.
  const read = useRef(redraws)
  const [drawn, setDrawn] = useState(redraws)
  if (drawn !== redraws) {
    setDrawn(redraws)
    read.current = redraws
    setPicking(undefined)
    setHighlight(undefined)
    setEditing('')
    setRefused(undefined)
    dragging.current = undefined
    setDrag(undefined)
  }
  useEffect(() => {
    if (refused == null) return
    const timer = setTimeout(() => {
      setRefused(undefined)
    }, PLAN_REFUSAL_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [refused])
  // A cell of a lineup or plan that has since shrunk is highlighted no
  // longer.
  const lit =
    highlight != null &&
    highlight.row < aligned.rows.length &&
    highlight.inning < aligned.innings
      ? highlight
      : undefined
  const gridCells = planCellsFor(gameRules)
  const focusGrid = (): void => {
    ;(grid.current as unknown as { focus: () => void } | null)?.focus()
  }
  const refuse = (at: PlanCellAddress, text: string): void => {
    setRefused({ ...at })
    setRefusal(
      sprintf(
        gridCells.includes('SF')
          ? lstrings.plan_refused_ten
          : lstrings.plan_refused,
        text
      )
    )
  }
  /** The letter being typed, written as it stands: C is the catcher. */
  const finishEditing = (): void => {
    const cell = planCellOf(editing, gridCells)
    if (lit != null && editing !== '' && cell != null) setCell(lit, cell)
    setEditing('')
  }
  const highlightCell = (at: PlanCellAddress): void => {
    finishEditing()
    setHighlight(at)
    setPicking(at)
    focusGrid()
  }
  const keyDown = (event: WebKeyEvent): void => {
    if (
      event.target !== grid.current ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return
    const step = ARROWS[event.key]
    if (step != null) {
      event.preventDefault()
      if (aligned.rows.length === 0) return
      finishEditing()
      setPicking(undefined)
      setHighlight(steppedCell(lit, step, aligned))
      return
    }
    if (lit == null) return
    switch (event.key) {
      case 'Escape':
        // A letter being typed is dropped; else the picker closes.
        if (editing !== '') setEditing('')
        else setPicking(undefined)
        return
      case 'Enter':
      case 'Tab':
        if (editing === '') {
          // A Tab with nothing typed leaves the sheet's cells, even for a
          // button inside the grid such as +: nothing stays lit.
          if (event.key === 'Tab') {
            setHighlight(undefined)
            setPicking(undefined)
          }
          return
        }
        // The letter is written and the cell stays highlighted: a Tab that
        // moved the focus on would leave it lit with the keys gone elsewhere.
        event.preventDefault()
        finishEditing()
        return
      case 'Backspace':
      case 'Delete':
        event.preventDefault()
        setEditing('')
        setPicking(undefined)
        setCell(lit, '')
        return
    }
    if (event.key.length !== 1) return
    event.preventDefault()
    const entry = planCellEntry(editing, event.key, gridCells)
    if ('commit' in entry) {
      setEditing('')
      // Typed whole, the picture has done its part, and no longer covers
      // the cells under it.
      setPicking(undefined)
      setCell(lit, entry.commit)
    } else if ('pending' in entry) {
      setEditing(entry.pending)
      setPicking(undefined)
    } else if (editing !== '')
      refuse(lit, `${editing}${event.key.toUpperCase()}`)
  }
  const copy = (event: WebClipboardEvent): void => {
    if (lit == null || event.clipboardData == null) return
    event.clipboardData.setData(
      'text/plain',
      aligned.rows[lit.row].cells[lit.inning]
    )
    event.preventDefault()
  }
  const paste = (event: WebClipboardEvent): void => {
    if (lit == null) return
    event.preventDefault()
    const text = (event.clipboardData?.getData('text') ?? '').trim()
    const cell = planCellOf(text, gridCells)
    setEditing('')
    if (cell == null) refuse(lit, text)
    else {
      setPicking(undefined)
      setCell(lit, cell)
    }
  }
  /** Focus gone from the grid and the picker: nothing is highlighted. */
  const left = (): void => {
    finishEditing()
    setHighlight(undefined)
    setPicking(undefined)
  }
  const keys = useRef({ keyDown, copy, paste, left })
  keys.current = { keyDown, copy, paste, left }
  useEffect(() => {
    const node: unknown = grid.current
    const whole = tab.current as unknown as WebTarget<{
      focusout: WebEvent
    }> | null
    if (!web || !listens(node) || whole == null) return
    const keyDown = (event: WebKeyEvent): void => {
      keys.current.keyDown(event)
    }
    const copy = (event: WebClipboardEvent): void => {
      keys.current.copy(event)
    }
    const paste = (event: WebClipboardEvent): void => {
      keys.current.paste(event)
    }
    // Chromium aims a copy or a paste made with nothing selected at the
    // page's body, not at the focused grid, so the grid holds a collapsed
    // selection of its own, which draws nothing, while it has the focus.
    const focusIn = (event: WebEvent): void => {
      if (event.target === node)
        webPage.window?.getSelection()?.collapse(node, 0)
    }
    const focusOut = (): void => {
      setTimeout(() => {
        const active = webPage.document?.activeElement
        if (holds(node, active) || holds(pickerNode.current, active)) return
        keys.current.left()
      }, 0)
    }
    node.addEventListener('keydown', keyDown)
    node.addEventListener('copy', copy)
    node.addEventListener('paste', paste)
    node.addEventListener('focusin', focusIn)
    // From the grid, or from the picker the grid's cell opened.
    whole.addEventListener('focusout', focusOut)
    return () => {
      node.removeEventListener('keydown', keyDown)
      node.removeEventListener('copy', copy)
      node.removeEventListener('paste', paste)
      node.removeEventListener('focusin', focusIn)
      whole.removeEventListener('focusout', focusOut)
    }
  }, [web])

  // A press on a name may lift it, and every row is then measured where it
  // stands: rows still easing to their places are put there first.
  useEffect(() => {
    const node = names.current as unknown as WebTarget<{
      pointerdown: WebEvent
      touchstart: WebEvent
    }> | null
    if (!web || !listens(node)) return
    const settle = (): void => {
      for (const { end } of moves.current.values()) end()
    }
    const taken = node as unknown as WebTarget<{
      pointerdown: WebEvent
      touchstart: WebEvent
    }>
    taken.addEventListener('pointerdown', settle, true)
    taken.addEventListener('touchstart', settle, true)
    return () => {
      taken.removeEventListener('pointerdown', settle, true)
      taken.removeEventListener('touchstart', settle, true)
    }
  }, [web])

  // A web click anywhere but the picker and the grid closes the picker,
  // changing nothing: the click that follows the press is stopped before
  // what it landed on sees it, as the phone's backdrop takes its tap, so a
  // tab or the Box Score pill under it does not open too.
  const closingClick = useRef<{ target: unknown; at: number }>(undefined)
  useEffect(() => {
    if (!web || picking == null) return
    const press = (event: WebPressEvent): void => {
      if (holds(pickerNode.current, event.target)) return
      if (holds(grid.current, event.target)) return
      // Only a primary press is followed by a click; a right or middle one
      // must not leave a record that stops the next real click.
      if (event.button === 0)
        closingClick.current = { target: event.target, at: Date.now() }
      setPicking(undefined)
    }
    const page = webPage.document
    page?.addEventListener('pointerdown', press, true)
    return () => {
      page?.removeEventListener('pointerdown', press, true)
    }
  }, [web, picking])
  // Kept past the picker's closing, which comes before the click.
  useEffect(() => {
    if (!web) return
    const click = (event: WebEvent): void => {
      const closing = closingClick.current
      closingClick.current = undefined
      if (closing === undefined) return
      if (
        closing.target !== event.target ||
        Date.now() - closing.at > PLAN_CLOSING_CLICK_MS
      )
        return
      event.stopPropagation()
      event.preventDefault()
    }
    const page = webPage.document
    page?.addEventListener('click', click, true)
    return () => {
      page?.removeEventListener('click', click, true)
    }
  }, [web])

  // A phone's hold-and-drag: once the hold has opened the picker, the root
  // takes the finger's moves, wherever it goes, until it lets go.
  const endDrag = (): void => {
    dragging.current = undefined
    rootOwns.current = false
    setDrag(undefined)
  }
  const assignResponder: ViewProps = {
    onMoveShouldSetResponderCapture: () => dragging.current != null,
    onResponderGrant: () => {
      rootOwns.current = true
    },
    onResponderMove: event => {
      if (dragging.current == null) return
      const next = moveAssignDrag(
        dragging.current,
        pointOf(event),
        targets.current
      )
      dragging.current = next
      setDrag(next)
      remeasure().catch(() => undefined)
    },
    onResponderRelease: event => {
      const finished = dragging.current
      const point = pointOf(event)
      endDrag()
      if (finished == null) return
      const under = read.current
      remeasure()
        .then(found => {
          if (under !== read.current) return
          const { write, close } = releaseAssignDrag(finished, point, found)
          if (write != null) pick(finished.cell, write)
          if (close) setPicking(undefined)
        })
        .catch(() => undefined)
    },
    onResponderTerminationRequest: () => false,
    onResponderTerminate: endDrag
  }
  // A hold on one of the picker's targets: a drag from there, over it at
  // once, so its enlarged box shows. Let go where it held, with no move the
  // root took, it is written.
  const holdTarget = (target: PlanCell, point: PlanPoint): void => {
    if (picking == null) return
    const start = startAssignDrag(picking, point, target)
    dragging.current = start
    rootOwns.current = false
    setDrag(start)
  }
  const releaseTarget = (): void => {
    setTimeout(() => {
      const held = dragging.current
      if (rootOwns.current || held == null) return
      endDrag()
      if (held.over == null) return
      pick(held.cell, held.over)
      setPicking(undefined)
      // The web's keys go back to the highlighted cell, as after a tap.
      if (web) focusGrid()
    }, 0)
  }

  const cellDoes: PlanCellActions = {
    press: web ? highlightCell : setPicking,
    hold: (at, event) => {
      setPicking(at)
      const start = startAssignDrag(at, pointOf(event))
      dragging.current = start
      rootOwns.current = false
      setDrag(start)
    },
    release: () => {
      // A hold let go where it was, with no move the root took: the picker
      // stays open for a tap.
      setTimeout(() => {
        if (!rootOwns.current && dragging.current != null) endDrag()
      }, 0)
    }
  }
  const cellDoesNow = useRef(cellDoes)
  cellDoesNow.current = cellDoes
  const actions = useRef<PlanCellActions>({
    press: at => {
      cellDoesNow.current.press(at)
    },
    hold: (at, event) => {
      cellDoesNow.current.hold(at, event)
    },
    release: () => {
      cellDoesNow.current.release()
    }
  }).current

  const header = {
    color: surface.mutedText,
    fontFamily: theme.semiBoldTextFont,
    fontSize: 12,
    letterSpacing: 0.6
  }
  const rule = {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: surface.divider
  }
  const chosen = picking == null ? undefined : aligned.rows[picking.row]
  const open = picking != null && chosen != null
  const told = useRef(onPicker)
  told.current = onPicker
  useEffect(() => {
    if (web) return
    told.current?.(
      open
        ? () => {
            setPicking(undefined)
          }
        : undefined
    )
  }, [web, open])
  // Shut with the sheet: the screen's backdrop goes too.
  useEffect(
    () => () => {
      told.current?.(undefined)
    },
    []
  )
  // The cell the sheet marks: the highlighted one on the web, else the one
  // the picker is open for.
  const marked = web ? lit : picking
  const { width: areaWidth, height: areaHeight } = area.current
  const scrollY = offset.current
  const pickerWidth = Math.min(PLAN_PICKER_WIDTH, areaWidth)
  const rowTop =
    picking == null
      ? 0
      : sheetTop + PLAN_HEADER_HEIGHT + picking.row * PLAN_ROW_HEIGHT - scrollY
  const pickerLeft = Math.max(0, (areaWidth - pickerWidth) / 2)
  /** How far the innings are scrolled sideways. */
  const across = useRef(0)
  const pickerTop = planPickerTop({
    rowTop,
    rowBottom: rowTop + PLAN_ROW_HEIGHT,
    height: PLAN_PICKER_HEIGHT,
    areaTop: Math.max(0, sheetTop + PLAN_HEADER_HEIGHT - scrollY),
    areaBottom: areaHeight
  })
  const confirming = useConfirmedAction('plan', 'confirm', { held: true })
  const [helping, setHelping] = useState(false)
  const deleteInning = (inning: number): void => {
    const title = sprintf(lstrings.plan_delete_inning_title, inning)
    confirming.open({
      title,
      detail: lstrings.plan_delete_inning_detail,
      sheetLabel: title,
      label: lstrings.plan_delete,
      testID: 'Plan delete inning confirm',
      run: () => {
        const { aligned: shown, onChange: change } = current.current
        setPicking(undefined)
        removing(inning - 1)
        change(removeInning(shown, inning))
      }
    })
  }
  const link = {
    minHeight: 44,
    justifyContent: 'center' as const
  }
  // Share and Print make the same PDF of the plan as it is shown.
  const shareNode = useRef<React.ComponentRef<typeof View>>(null)
  const printNode = useRef<React.ComponentRef<typeof View>>(null)
  const [documentFailed, setDocumentFailed] = useState(false)
  // One hand-off at a time: a second press while a sheet is opening is
  // ignored, for at most a few seconds should a sheet never say it opened.
  const handing = useRef(false)
  const handOff = (how: 'share' | 'print'): void => {
    if (handing.current) return
    handing.current = true
    const released = setTimeout(() => {
      handing.current = false
    }, PLAN_HANDOFF_MS)
    setDocumentFailed(false)
    const made = (async () => {
      const bytes = planPdf({
        plan: aligned,
        rows: batters.map(planBatterLabel),
        title: planDocumentTitle(context.document)
      })
      const fileName = planDocumentFileName(context.document)
      const hand = how === 'print' ? printPlanDocument : sharePlanDocument
      // The web hands the file on within the press, which the browser's
      // share sheet requires, and has no popover to point; a phone's or an
      // iPad's sheet opens from the pill, measured first.
      await hand(
        bytes,
        fileName,
        web
          ? NOWHERE
          : await anchorOf((how === 'print' ? printNode : shareNode).current)
      )
    })()
    made
      .catch(() => {
        setDocumentFailed(true)
      })
      .finally(() => {
        clearTimeout(released)
        handing.current = false
      })
  }
  // A pill's label sits on its straight run: half its height at each end.
  const pill = {
    minHeight: PLAN_PILL_HEIGHT,
    paddingHorizontal: PLAN_PILL_HEIGHT / 2,
    borderRadius: 999,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 8,
    backgroundColor: PLAN_PILL_BLUE
  }
  const pillText = {
    color: '#ffffff',
    fontFamily: theme.boldTextFont,
    fontSize: 16
  }
  return (
    <View
      ref={tab}
      testID="Plan tab"
      // Never wider than three phones, centred under the tabs above it.
      style={{
        flex: 1,
        minHeight: 0,
        width: '100%',
        maxWidth: PLAN_MAX_WIDTH,
        alignSelf: 'center'
      }}
      onLayout={event => {
        const { width, height } = event.nativeEvent.layout
        area.current = { width, height }
        if (picking != null) place()
      }}
      {...(web ? {} : assignResponder)}
    >
      <View
        ref={port}
        testID="Plan sheet area"
        collapsable={false}
        style={{ flex: 1, minHeight: 0 }}
      >
        <RosterClipContext.Provider value={measure}>
          <ScrollView
            ref={scroller}
            testID="Plan scroll"
            scrollEnabled={!held && !touching && drag == null}
            nestedScrollEnabled
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            onContentSizeChange={(_, height) => {
              content.current = height
            }}
            onScroll={event => {
              offset.current = event.nativeEvent.contentOffset.y
              if (picking != null) place()
            }}
            scrollEventThrottle={16}
            contentContainerStyle={{ gap: PLAN_TAB_GAP, paddingBottom: 8 }}
          >
            <View
              testID="Plan help row"
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between'
              }}
            >
              <Pressable
                testID="Plan help"
                accessibilityRole="button"
                accessibilityLabel={lstrings.plan_help_label}
                onPress={() => {
                  setHelping(true)
                }}
                style={{ ...link, paddingRight: 16 }}
              >
                <Text
                  selectable={false}
                  style={{
                    color: theme.linkTextColor,
                    fontFamily: theme.boldTextFont,
                    fontSize: 16
                  }}
                >
                  {lstrings.roster_help}
                </Text>
              </Pressable>
              <Pressable
                testID="Plan clear"
                accessibilityRole="button"
                accessibilityLabel={lstrings.plan_clear_label}
                onPress={() => {
                  confirming.open({
                    title: lstrings.plan_clear_title,
                    detail: lstrings.plan_clear_detail,
                    sheetLabel: lstrings.plan_clear_title,
                    label: lstrings.plan_clear,
                    testID: 'Plan clear confirm',
                    run: () => {
                      const { aligned: shown, onChange: change } =
                        current.current
                      change(clearPlan(shown))
                    }
                  })
                }}
                style={{ ...link, paddingLeft: 16 }}
              >
                <Text
                  selectable={false}
                  style={{
                    color: surface.danger,
                    fontFamily: theme.boldTextFont,
                    fontSize: 16
                  }}
                >
                  {lstrings.plan_clear}
                </Text>
              </Pressable>
            </View>
            <View
              testID="Plan sheet"
              onLayout={event => {
                setSheetTop(event.nativeEvent.layout.y)
              }}
              style={{
                flexDirection: 'row',
                borderBottomWidth: StyleSheet.hairlineWidth,
                borderColor: surface.divider
              }}
            >
              <View
                style={{
                  width: PLAN_SLOT_WIDTH + PLAN_PLAYER_WIDTH,
                  borderRightWidth: 1,
                  borderColor: surface.divider
                }}
              >
                <View
                  style={{
                    height: PLAN_HEADER_HEIGHT,
                    flexDirection: 'row',
                    alignItems: 'center'
                  }}
                >
                  <Text
                    style={{
                      ...header,
                      width: PLAN_SLOT_WIDTH,
                      textAlign: 'center'
                    }}
                  >
                    #
                  </Text>
                  <Text style={{ ...header, paddingLeft: 6 }}>
                    {lstrings.plan_player_header.toUpperCase()}
                  </Text>
                </View>
                <SettledListContext.Provider value={settling}>
                  <View ref={names} collapsable={false}>
                    {rows.map(({ key, item, shown, fresh }) => {
                      const { batter, index, fullName } = item
                      const active = shown && marked?.row === index
                      return (
                        <LeavingContext.Provider key={key} value={!shown}>
                          <Reveal
                            shown={shown}
                            appear={fresh}
                            onGone={() => {
                              rowGone(key)
                            }}
                          >
                            <PlanNameRow
                              rowKey={key}
                              moves={moves}
                              still={dropped === batter.id}
                              style={{
                                ...rule,
                                height: PLAN_ROW_HEIGHT,
                                flexDirection: 'row',
                                alignItems: 'center'
                              }}
                            >
                              <FadeMark
                                shown={active}
                                style={{
                                  top: 0,
                                  bottom: 0,
                                  left: 0,
                                  right: 0,
                                  backgroundColor: surface.idle
                                }}
                              />
                              <View style={{ width: PLAN_SLOT_WIDTH }}>
                                <CrossFade swapKey={`${index}`}>
                                  <MarkedText
                                    marked={active}
                                    style={{
                                      textAlign: 'center',
                                      fontFamily: theme.regularTextFont,
                                      fontSize: 14
                                    }}
                                  >
                                    {index + 1}
                                  </MarkedText>
                                </CrossFade>
                              </View>
                              {/* A fixed height, so a lifted card's closing
                                  slot never pulls the rows under it out of
                                  line with their innings. */}
                              <View
                                style={{ flex: 1, height: PLAN_ROW_HEIGHT - 1 }}
                                {...(web
                                  ? {}
                                  : {
                                      // Its touches are the row's: the sheet
                                      // holds still under a finger on a
                                      // player, and rows still easing to
                                      // their places are put there, for the
                                      // drag to measure.
                                      onTouchStart: () => {
                                        for (const move of moves.current.values())
                                          move.end()
                                        setTouching(true)
                                      },
                                      onTouchEnd: () => {
                                        setTouching(false)
                                      },
                                      onTouchCancel: () => {
                                        setTouching(false)
                                      }
                                    })}
                              >
                                <CrossFade swapKey={`${batter.id}`}>
                                  <PlanName
                                    batter={batter}
                                    index={index}
                                    fullName={fullName}
                                    lifted={lifted === batter.id}
                                    locked={locked}
                                    onDrop={(player, at, edge) => {
                                      setDropped(player)
                                      onDrop(player, at, edge)
                                    }}
                                    onReorder={onReorder}
                                  />
                                </CrossFade>
                              </View>
                            </PlanNameRow>
                          </Reveal>
                        </LeavingContext.Provider>
                      )
                    })}
                  </View>
                </SettledListContext.Provider>
              </View>
              <ScrollView
                horizontal
                testID="Plan innings"
                scrollEnabled={drag == null}
                // No scrollbar track under the dark grid on the web: the sheet
                // still scrolls by wheel, trackpad and finger.
                showsHorizontalScrollIndicator={false}
                onScroll={event => {
                  across.current = event.nativeEvent.contentOffset.x
                }}
                scrollEventThrottle={16}
                style={{ flex: 1 }}
                // The rows' rules run to the sheet's edge past the last inning.
                contentContainerStyle={{ flexGrow: 1 }}
              >
                <View
                  ref={grid}
                  testID="Plan grid"
                  accessibilityLabel={
                    web ? lstrings.plan_grid_label : undefined
                  }
                  // The web's grid takes the focus, and the keys, for the
                  // highlighted cell; that cell's outline shows it.
                  tabIndex={web ? 0 : undefined}
                  style={{ flexGrow: 1, outlineWidth: 0 }}
                >
                  <View
                    style={{ height: PLAN_HEADER_HEIGHT, flexDirection: 'row' }}
                  >
                    {columns.map(each => {
                      if (each.inning == null)
                        return (
                          <PlanColumnBox
                            key={each.key}
                            column={each}
                            width={column}
                            reduced={reduced}
                          >
                            <Pressable
                              testID={
                                each.going ? undefined : 'Plan add inning'
                              }
                              accessibilityRole="button"
                              accessibilityLabel={lstrings.plan_add_inning}
                              hitSlop={8}
                              disabled={each.going}
                              onPress={() => {
                                emit(addInning(aligned))
                              }}
                              style={{
                                width: column,
                                height: PLAN_HEADER_HEIGHT,
                                alignItems: 'center',
                                justifyContent: 'center'
                              }}
                            >
                              <ButtonIcon name="add">
                                <Text
                                  selectable={false}
                                  style={{
                                    color: surface.accent,
                                    fontFamily: theme.semiBoldTextFont,
                                    fontSize: 20
                                  }}
                                >
                                  +
                                </Text>
                              </ButtonIcon>
                            </Pressable>
                          </PlanColumnBox>
                        )
                      const inning = each.inning + 1
                      const active =
                        !each.going && marked?.inning === each.inning
                      // An added inning's number is red, and deletes it.
                      const added = inning > DEFAULT_PLAN_INNINGS
                      const numbered = { ...header, fontSize: 13 }
                      const heading = (
                        <>
                          <CrossFade swapKey={`${inning}`}>
                            {added ? (
                              <Text
                                selectable={false}
                                style={{ ...numbered, color: surface.danger }}
                              >
                                {inning}
                              </Text>
                            ) : (
                              <MarkedText marked={active} style={numbered}>
                                {inning}
                              </MarkedText>
                            )}
                          </CrossFade>
                          <FadeMark
                            shown={active}
                            style={{
                              left: 0,
                              right: 0,
                              bottom: 0,
                              height: 2,
                              backgroundColor: surface.accent
                            }}
                          />
                        </>
                      )
                      const style = {
                        width: column,
                        height: PLAN_HEADER_HEIGHT,
                        alignItems: 'center' as const,
                        justifyContent: 'center' as const,
                        // Clear of the rule under a marked inning.
                        paddingBottom: 2
                      }
                      return (
                        <PlanColumnBox
                          key={each.key}
                          column={each}
                          width={column}
                          reduced={reduced}
                        >
                          {added ? (
                            <Pressable
                              testID={
                                each.going ? undefined : `Plan inning ${inning}`
                              }
                              accessibilityRole="button"
                              accessibilityLabel={sprintf(
                                lstrings.plan_delete_inning_label,
                                inning
                              )}
                              disabled={each.going}
                              onPress={() => {
                                deleteInning(inning)
                              }}
                              style={style}
                            >
                              {heading}
                            </Pressable>
                          ) : (
                            <View
                              testID={
                                each.going ? undefined : `Plan inning ${inning}`
                              }
                              style={style}
                            >
                              {heading}
                            </View>
                          )}
                        </PlanColumnBox>
                      )
                    })}
                  </View>
                  {rows.map(({ key, item, shown, fresh }) => (
                    <LeavingContext.Provider key={key} value={!shown}>
                      <Reveal shown={shown} appear={fresh}>
                        <PlanInningsRow
                          rowKey={key}
                          moves={moves}
                          lifted={lifted === item.batter.id}
                          style={{
                            ...rule,
                            height: PLAN_ROW_HEIGHT,
                            flexDirection: 'row',
                            alignItems: 'center'
                          }}
                        >
                          {columns.map(each => {
                            if (each.inning == null) return null
                            const { index } = item
                            const inning = each.inning
                            const cell =
                              (each.kept == null
                                ? item.cells[inning]
                                : each.kept.rows.find(
                                    row => row.player.fullName === item.fullName
                                  )?.cells[inning]) ?? ''
                            const selected =
                              !each.going &&
                              marked?.row === index &&
                              marked.inning === inning
                            const label = sprintf(
                              lstrings.plan_cell_label,
                              item.fullName,
                              inning + 1
                            )
                            // One going has given its name to the one after it.
                            const testID = each.going
                              ? undefined
                              : `Plan cell ${index + 1}-${inning + 1}`
                            const duplicated =
                              !each.going && doubled.has(`${index}-${inning}`)
                            return (
                              <PlanColumnBox
                                key={each.key}
                                column={each}
                                width={column}
                                reduced={reduced}
                              >
                                <View
                                  style={{
                                    width: column,
                                    height: PLAN_ROW_HEIGHT - 1,
                                    borderRightWidth: StyleSheet.hairlineWidth,
                                    borderColor: surface.divider
                                  }}
                                >
                                  {web ? (
                                    <WebPlanCell
                                      row={index}
                                      inning={inning}
                                      testID={testID}
                                      label={label}
                                      value={cell}
                                      duplicated={duplicated}
                                      highlighted={selected}
                                      editing={
                                        selected && editing !== ''
                                          ? editing
                                          : undefined
                                      }
                                      refused={
                                        !each.going &&
                                        refused?.row === index &&
                                        refused.inning === inning
                                      }
                                      actions={each.going ? undefined : actions}
                                    />
                                  ) : (
                                    <NativePlanCell
                                      row={index}
                                      inning={inning}
                                      testID={testID}
                                      label={label}
                                      value={cell}
                                      duplicated={duplicated}
                                      selected={selected}
                                      actions={each.going ? undefined : actions}
                                    />
                                  )}
                                </View>
                              </PlanColumnBox>
                            )
                          })}
                        </PlanInningsRow>
                      </Reveal>
                    </LeavingContext.Provider>
                  ))}
                </View>
              </ScrollView>
            </View>
            <PlanPositionErrors errors={positionErrors} />
            <PlanWarnings warnings={warnings} rules={context.rules != null} />
            <View
              testID="Plan document row"
              style={{
                flexDirection: 'row',
                justifyContent: 'center',
                gap: 12,
                paddingTop: 4
              }}
            >
              <Pressable
                ref={shareNode}
                testID="Plan share"
                accessibilityRole="button"
                accessibilityLabel={lstrings.plan_share_label}
                onPress={() => {
                  handOff('share')
                }}
                style={pill}
              >
                <ButtonIcon name="shareOut" color="#ffffff" />
                <Text selectable={false} style={pillText}>
                  {lstrings.plan_share}
                </Text>
              </Pressable>
              <Pressable
                ref={printNode}
                testID="Plan print"
                accessibilityRole="button"
                accessibilityLabel={lstrings.plan_print_label}
                onPress={() => {
                  handOff('print')
                }}
                style={pill}
              >
                <ButtonIcon name="print" color="#ffffff" />
                <Text selectable={false} style={pillText}>
                  {lstrings.plan_print}
                </Text>
              </Pressable>
            </View>
            <Reveal shown={documentFailed} gapBefore={PLAN_TAB_GAP}>
              <Text
                testID="Plan document failed"
                accessibilityLiveRegion="polite"
                style={{
                  color: surface.danger,
                  fontFamily: theme.regularTextFont,
                  fontSize: 14,
                  textAlign: 'center'
                }}
              >
                {lstrings.plan_document_failed}
              </Text>
            </Reveal>
            {/* Said to a screen reader when a cell refuses what was typed. */}
            <Text
              accessibilityLiveRegion="assertive"
              accessibilityRole="alert"
              testID="Plan refusal"
              style={{
                position: 'absolute',
                width: 1,
                height: 1,
                overflow: 'hidden',
                opacity: 0
              }}
            >
              {refusal}
            </Text>
          </ScrollView>
        </RosterClipContext.Provider>
      </View>
      {/* On a phone, a tap anywhere outside the picker closes it, changing
          nothing; the web closes it on a click outside (above). */}
      {picking != null && chosen != null && !web && (
        <Pressable
          testID="Plan picker backdrop"
          accessibilityLabel={lstrings.plan_close_picker}
          onPress={() => {
            setPicking(undefined)
          }}
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 19
          }}
        />
      )}
      <PlanPickers
        node={pickerNode}
        card={
          picking == null || chosen == null
            ? undefined
            : {
                key: `${picking.row}-${picking.inning}`,
                top: pickerTop,
                left: pickerLeft,
                props: {
                  // The positions the team fields in this game.
                  positions: positionsFor(gameRules),
                  title: sprintf(
                    lstrings.plan_assign_title,
                    planBatterLabel(batters[picking.row]),
                    picking.inning + 1
                  ),
                  value: chosen.cells[picking.inning],
                  over: drag?.over,
                  width: pickerWidth,
                  origin: {
                    x:
                      PLAN_SLOT_WIDTH +
                      PLAN_PLAYER_WIDTH +
                      (picking.inning + 0.5) * column -
                      across.current -
                      pickerLeft,
                    y: rowTop + PLAN_ROW_HEIGHT / 2 - pickerTop
                  },
                  onTargets: found => {
                    targets.current = found
                  },
                  measureRef: measureTargets,
                  onPick: value => {
                    pick(picking, value)
                    setPicking(undefined)
                    // The web's keys go back to the highlighted cell.
                    if (web) focusGrid()
                  },
                  onClose: () => {
                    setPicking(undefined)
                    if (web) focusGrid()
                  },
                  onHold: holdTarget,
                  onHoldEnd: releaseTarget
                }
              }
        }
      />
      <HeldSheet>{confirming.sheet}</HeldSheet>
      <HeldSheet>
        {helping && (
          <HelpSheet
            text={lstrings.plan_help}
            onClose={() => {
              setHelping(false)
            }}
          />
        )}
      </HeldSheet>
    </View>
  )
}
