import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import {
  Keyboard,
  type LayoutChangeEvent,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  type ScrollView,
  type StyleProp,
  StyleSheet,
  TextInput,
  type TextStyle,
  View,
  type ViewStyle
} from 'react-native'

import {
  BUFFER_MINUTES,
  GAME_MINUTES,
  MAX_GAMES
} from '../../common/divisionScheduling'
import { useHoldPressable } from './EasedHolds'
import { InPlaceFade } from './InPlaceFade'
import { KEYBOARD_GAP } from './keyboardGap'
import { ValueText } from './ValueText'
import { useWideTableHold, type WideTableSpan } from './WideTable'

/** A division setting the grid edits in place, as a bare number. */
export type NumberColumn =
  | 'gameMinutes'
  | 'bufferMinutes'
  | 'regularGames'
  | 'maxGamesOnWeekdays'
  | 'maxGamesOnWeekend'

/** The number columns in the grid's order, which Tab follows. */
export const NUMBER_COLUMNS: NumberColumn[] = [
  'gameMinutes',
  'bufferMinutes',
  'regularGames',
  'maxGamesOnWeekdays',
  'maxGamesOnWeekend'
]

/** What each number column accepts. */
export const GRID_NUMBERS: Record<
  NumberColumn,
  { min: number; max: number; step: number }
> = {
  gameMinutes: { ...GAME_MINUTES, step: 5 },
  bufferMinutes: { ...BUFFER_MINUTES, step: 5 },
  regularGames: { min: 0, max: MAX_GAMES, step: 1 },
  maxGamesOnWeekdays: { min: 0, max: MAX_GAMES, step: 1 },
  maxGamesOnWeekend: { min: 0, max: MAX_GAMES, step: 1 }
}

/**
 * What a screen reader says for each number column. The grid's short header
 * titles, such as "Game MINS", are for the eye and the refusal message.
 */
export const NUMBER_LABELS: Record<NumberColumn, string> = {
  gameMinutes: 'Game length in minutes',
  bufferMinutes: 'Time between games in minutes',
  regularGames: 'Games',
  maxGamesOnWeekdays: 'Most games a team plays on weekdays in a week',
  maxGamesOnWeekend: 'Most games a team plays on the weekend in a week'
}

export function isNumberColumn(column: string): column is NumberColumn {
  return (NUMBER_COLUMNS as string[]).includes(column)
}

/** Why a cell's text can't be saved, or undefined when it can. */
export function numberRefusal(
  column: NumberColumn,
  title: string,
  text: string
): string | undefined {
  const rule = GRID_NUMBERS[column]
  const value = Number(text)
  if (
    text === '' ||
    !Number.isInteger(value) ||
    value < rule.min ||
    value > rule.max ||
    value % rule.step !== 0
  )
    return `${title}: choose ${rule.min} to ${rule.max}${rule.step === 1 ? '' : `, in ${rule.step}-minute steps`}.`
  return undefined
}

export interface GridCell {
  divisionId: string
  column: NumberColumn
}

/**
 * The number cell before or after this one, row by row: a division's four
 * numbers, then the next division's. Undefined past either end.
 */
export function nextGridCell(
  cell: GridCell,
  divisionIds: string[],
  columns: NumberColumn[],
  direction: 'next' | 'previous',
  /** Whether a cell can be opened; one that can't is passed over. */
  canOpen: (cell: GridCell) => boolean = () => true
): GridCell | undefined {
  const row = divisionIds.indexOf(cell.divisionId)
  const col = columns.indexOf(cell.column)
  if (row < 0 || col < 0) return undefined
  const step = direction === 'next' ? 1 : -1
  for (
    let index = row * columns.length + col + step;
    index >= 0 && index < divisionIds.length * columns.length;
    index += step
  ) {
    const next = {
      divisionId: divisionIds[Math.floor(index / columns.length)],
      column: columns[index % columns.length]
    }
    if (canOpen(next)) return next
  }
  return undefined
}

type Input = React.ComponentRef<typeof TextInput>

/** Which part of a field is to show, where that is more than the field. */
export interface RevealAim {
  /**
   * How far below the field's top the part that must show ends: the field's
   * height by default.
   */
  foot?: number
  /**
   * How far below the field's top that part begins, and the place in the
   * window (`under`) it may not be above. If it is, the page goes back down
   * to the same aim.
   */
  top?: number
  under?: number
}

/**
 * Asks the screen to scroll an open cell `KEYBOARD_GAP` above the keyboard,
 * when the keyboard covers any of it, or of the part `aim` names. Android
 * draws the app under the keyboard, edge to edge, so nothing else moves a
 * cell low on the screen into view. iOS scrolls the field up to the keyboard's
 * edge itself as the keyboard rises, so there the cell is already clear and
 * this leaves the screen where it is.
 */
export function revealAboveKeyboard(
  input: Input | null,
  scrollToKeyboard: (input: Input, gap: number) => void,
  aim: RevealAim = {}
): void {
  const keyboardTop = Keyboard.metrics()?.screenY
  if (input == null || keyboardTop == null) return
  input.measureInWindow((_x, y, _width, height) => {
    const { foot = height, top, under } = aim
    // A point of rounding is not a cover.
    const covered = y + foot > keyboardTop + 1
    const gone = top != null && under != null && y + top < under - 1
    // The scroll places the field's own foot, so what the aim has below it
    // is added to the space.
    if (covered || gone) scrollToKeyboard(input, KEYBOARD_GAP - (height - foot))
  })
}

/**
 * A screen's `scrollToKeyboard`, built from its `Screen`'s `scrollRef`, as
 * the Auto-Scheduler's grid and every week of hours take it: scrolls the
 * page so `input` sits `gap` above the keyboard. React Native's sum takes the scroll view to start at
 * the window's top; the measured top keeps it right if not.
 */
export function scrollPageToKeyboard(
  page: React.RefObject<React.ComponentRef<typeof ScrollView> | null>
): (input: Input, gap: number) => void {
  return (input, gap) => {
    const view = page.current
    view?.measureInWindow((_x, top) => {
      view.scrollResponderScrollNativeHandleToKeyboard(input, gap + top, true)
    })
  }
}

/** Selects the whole text of a focused input: the DOM's or the native one. */
/**
 * Selects the whole number a tick after focus lands. iOS ignores
 * selectTextOnFocus for a field focused as it mounts and puts the caret
 * after the number, replacing a selection made as focus lands. Only while the
 * input keeps the focus: a browser's select() focuses its input, and keys
 * can move the focus on before the tick, so selecting a field already left
 * would take the focus back to it.
 */
export function selectAllAfterFocus(
  input: Input | null,
  length: () => number | undefined
): void {
  setTimeout(() => {
    if (input?.isFocused() !== true) return
    const chars = length()
    if (chars != null) selectAll(input, chars)
  }, 0)
}

export function selectAll(input: Input | null, length: number): void {
  const node = input as unknown as {
    select?: () => void
    setSelection?: (start: number, end: number) => void
  } | null
  if (node?.select != null) node.select()
  else node?.setSelection?.(0, length)
}

/** The open cell, with its number as it was and as typed. */
interface Edit extends GridCell {
  before: string
  value: string
}

/** Where an open cell's field puts what is typed in it. */
interface NumberDraft {
  /** What is typed so far. */
  read: () => string
  /** Takes a new text; false while what was typed is being saved. */
  write: (text: string) => boolean
}

type EditingProps = React.ComponentProps<typeof TextInput> & {
  ref: React.Ref<Input>
}

/**
 * As tall as the row and no taller: a taller row changes the table's height,
 * which is what sends Android's scroll view sideways.
 */
const OPEN_CELL = { alignSelf: 'stretch', paddingVertical: 4 } as const

/**
 * What a table cell that opens in place needs, so the table stays where it is
 * as it opens: the cell takes `onLayout` open and closed, and `openStyle`
 * while it is open. `column` is the place of the column it is in, for a cell
 * that is only part of one.
 */
export function useHeldOpenCell(
  open: boolean,
  column?: React.RefObject<WideTableSpan | undefined>
): {
  onLayout: (event: LayoutChangeEvent) => void
  openStyle: typeof OPEN_CELL
} {
  const hold = useWideTableHold()
  const span = useRef<WideTableSpan | undefined>(undefined)
  // Before the native focus and layout that follow the opening move the table.
  useLayoutEffect(() => {
    if (open) hold?.keep((column ?? span).current)
  }, [open, hold, column])
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const { x, width } = event.nativeEvent.layout
    span.current = { x, width }
  }, [])
  return { onLayout, openStyle: OPEN_CELL }
}

/**
 * An open cell's field, which holds what it shows itself: a digit typed draws
 * the field, and none of the grid it is in.
 */
function DraftInput({
  draft,
  ...props
}: EditingProps & { draft: NumberDraft }): React.ReactElement {
  const [text, setText] = useState(draft.read)
  return (
    <TextInput
      {...props}
      value={text}
      onChangeText={typed => {
        const digits = typed.replace(/\D/g, '')
        if (draft.write(digits)) setText(digits)
      }}
    />
  )
}

/**
 * One cell of the grid's number columns, like a spreadsheet's: a bare number
 * that turns into a text field with its whole number selected when tapped.
 * A `steady` one crosses to its field in the box it stands in, its number and
 * border in their places, so nothing beside it or under it moves.
 */
export function GridNumberCell({
  label,
  testID,
  value,
  style,
  textStyle,
  editing,
  disabled = false,
  steady = false,
  onOpen
}: {
  /** "<Division> <column's spoken label>", which the number follows. */
  label: string
  testID: string
  value: number
  style: StyleProp<ViewStyle>
  textStyle: StyleProp<TextStyle>
  /**
   * The text field's props while this cell is open. With a `draft`, the field
   * holds its own text, and its host reads it there.
   */
  editing?: EditingProps & { draft?: NumberDraft }
  /** A cell that cannot be opened, as its row is off. */
  disabled?: boolean
  /**
   * Keeps the shut cell's size while it is open, and crosses from one to the
   * other, and to a new number: for a cell in a row of other things, where a
   * grid's column would hold its width.
   */
  steady?: boolean
  onOpen: () => void
}): React.ReactElement {
  const open = editing != null
  const { onLayout, openStyle } = useHeldOpenCell(open)
  const Hold = useHoldPressable()
  const inputID = testID.replace('grid-cell-', 'grid-cell-input-')
  const field = (
    { draft, ...props }: EditingProps & { draft?: NumberDraft },
    fieldStyle: StyleProp<TextStyle>
  ): React.ReactElement => {
    const given = {
      accessibilityLabel: `Edit ${label}`,
      testID: inputID,
      ...props,
      style: fieldStyle
    }
    return draft == null ? (
      <TextInput {...given} />
    ) : (
      <DraftInput {...given} draft={draft} />
    )
  }
  const number = (
    <ValueText editable={!disabled} style={textStyle}>
      {value}
    </ValueText>
  )
  const shut = (Target: typeof Hold): React.ReactElement => (
    <Target
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}`}
      testID={testID}
      disabled={disabled}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [style, pressed && { opacity: 0.6 }]}
      onLayout={onLayout}
      onPress={onOpen}
    >
      {steady ? (
        number
      ) : (
        // A new number, set elsewhere on the page, fades over the old one.
        <InPlaceFade id={String(value)}>{number}</InPlaceFade>
      )}
    </Target>
  )
  if (steady)
    return (
      <InPlaceFade id={open ? 'open' : String(value)}>
        {editing != null ? (
          <View style={[style, styles.open]} onLayout={onLayout}>
            {field(editing, [textStyle, styles.filling])}
          </View>
        ) : (
          shut(Hold)
        )}
      </InPlaceFade>
    )
  if (editing != null)
    return (
      <View style={[style, openStyle]} onLayout={onLayout}>
        {field(editing, [
          textStyle,
          {
            width: '100%',
            flex: 1,
            paddingHorizontal: 4,
            paddingVertical: 0,
            borderWidth: 1,
            borderColor: OPEN_BORDER
          }
        ])}
      </View>
    )
  return shut(Pressable)
}

/** The border of a cell being typed in. */
const OPEN_BORDER = '#1565C0'

const styles = StyleSheet.create({
  open: { borderColor: OPEN_BORDER },
  // Out of the flow: a browser's field has a width of its own.
  filling: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: '100%',
    height: '100%',
    paddingHorizontal: 4,
    paddingVertical: 0
  }
})

/**
 * The grid's number cells, one open at a time. Opening another cell, Tab or
 * leaving the cell saves the open one first; a refused or failed save keeps
 * it open, with its text selected, and names why. `flush` saves the open
 * cell for a screen action, such as a native tap on a button, that leaves
 * the cell focused. What is typed is the open cell's own until then, read
 * through a ref: its host draws as a cell opens or closes, not as one is
 * typed in.
 */
export function useGridNumberEditor({
  divisionIds,
  canOpen = () => true,
  valueOf,
  titleOf,
  onSave,
  scrollToKeyboard
}: {
  divisionIds: string[]
  /** Whether a cell is the division's own to change. */
  canOpen?: (cell: GridCell) => boolean
  valueOf: (divisionId: string, column: NumberColumn) => number | undefined
  titleOf: (column: NumberColumn) => string
  /** Resolves null once saved, or the message saying why it wasn't. */
  onSave: (
    divisionId: string,
    column: NumberColumn,
    value: number
  ) => Promise<string | null>
  /**
   * Scrolls the screen so the open cell's input sits `gap` above the
   * keyboard: the screen scroll view's
   * `scrollResponderScrollNativeHandleToKeyboard`.
   */
  scrollToKeyboard?: (input: Input, gap: number) => void
}): {
  cell: (props: {
    divisionId: string
    divisionName: string
    column: NumberColumn
    style: StyleProp<ViewStyle>
    textStyle: StyleProp<TextStyle>
  }) => React.ReactElement
  error: string
  /** Saves the open cell, if any: true once nothing is left unsaved. */
  flush: () => Promise<boolean>
} {
  const [edit, setEdit] = useState<GridCell>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  // Bumped by each refusal, so the same message twice still reselects.
  const [refusals, setRefusals] = useState(0)
  const active = useRef<Edit | undefined>(undefined)
  const input = useRef<Input>(null)
  const pending = useRef<Promise<boolean> | undefined>(undefined)
  const mounted = useRef(true)
  const refocus = useRef(false)
  // The message as last said: React draws the host once more for a state set to
  // what it already is, and with it every row of the grid.
  const said = useRef('')
  const say = (message: string): void => {
    if (message === said.current) return
    said.current = message
    setError(message)
  }
  const update = (next: Edit | undefined): void => {
    active.current = next
    setEdit(next)
  }
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    // Native refuses focus while editable=false; wait for the enabled render.
    if (!saving && refocus.current && active.current != null) {
      refocus.current = false
      input.current?.focus()
      selectAll(input.current, active.current.value.length)
    }
  }, [saving, error, refusals])
  // A phone's keyboard covers the bottom of the screen; an open cell there
  // scrolls up above it once the keyboard is up, or at once when it already
  // is, as when the next cell opens.
  const openCell =
    edit == null ? undefined : `${edit.divisionId}:${edit.column}`
  const scroller = useRef(scrollToKeyboard)
  scroller.current = scrollToKeyboard
  useEffect(() => {
    if (openCell == null || Platform.OS === 'web') return
    const reveal = (): void => {
      if (scroller.current != null)
        revealAboveKeyboard(input.current, scroller.current)
    }
    const shown = Keyboard.addListener('keyboardDidShow', reveal)
    if (Keyboard.isVisible()) reveal()
    return () => {
      shown.remove()
    }
  }, [openCell])
  const refuse = (message: string): false => {
    say(message)
    setRefusals(n => n + 1)
    refocus.current = true
    return false
  }
  const finish = async (): Promise<boolean> => {
    if (pending.current != null) return await pending.current
    const held = active.current
    if (held == null) return true
    if (held.value !== '' && Number(held.value) === Number(held.before)) {
      update(undefined)
      say('')
      return true
    }
    const refused = numberRefusal(held.column, titleOf(held.column), held.value)
    if (refused != null) return refuse(refused)
    const task = (async (): Promise<boolean> => {
      say('')
      setSaving(true)
      try {
        const failure = await onSave(
          held.divisionId,
          held.column,
          Number(held.value)
        )
        if (!mounted.current) return false
        if (failure != null) return refuse(failure)
        update(undefined)
        return true
      } catch (e) {
        if (!mounted.current) return false
        return refuse(
          e instanceof Error && e.message !== ''
            ? e.message
            : 'That could not be saved. Try again.'
        )
      } finally {
        if (mounted.current) setSaving(false)
      }
    })()
    pending.current = task
    try {
      return await task
    } finally {
      if (pending.current === task) pending.current = undefined
    }
  }
  const discard = (): void => {
    if (pending.current != null) return
    refocus.current = false
    update(undefined)
    say('')
  }
  const activate = (cell: GridCell): void => {
    const value = valueOf(cell.divisionId, cell.column)
    if (!mounted.current || value == null) return
    update({ ...cell, before: String(value), value: String(value) })
  }
  const move = async (cell?: GridCell): Promise<void> => {
    if (await finish()) {
      if (cell != null) activate(cell)
    }
  }
  const navigate = (direction: 'next' | 'previous'): void => {
    const held = active.current
    if (held == null || pending.current != null) return
    move(
      nextGridCell(held, divisionIds, NUMBER_COLUMNS, direction, canOpen)
    ).catch(() => undefined)
  }
  const save = (): void => {
    finish().catch(() => undefined)
  }
  const [draft] = useState<NumberDraft>(() => ({
    read: () => active.current?.value ?? '',
    write: value => {
      if (pending.current != null || active.current == null) return false
      active.current = { ...active.current, value }
      say('')
      return true
    }
  }))
  return {
    error,
    flush: finish,
    cell: ({ divisionId, divisionName, column, style, textStyle }) => {
      const open = edit?.divisionId === divisionId && edit.column === column
      return (
        <GridNumberCell
          key={column}
          label={`${divisionName} ${NUMBER_LABELS[column]}`}
          testID={`grid-cell-${divisionId}-${column}`}
          value={valueOf(divisionId, column) ?? 0}
          disabled={!canOpen({ divisionId, column })}
          style={style}
          textStyle={textStyle}
          onOpen={() => {
            move({ divisionId, column }).catch(() => undefined)
          }}
          editing={
            !open
              ? undefined
              : {
                  ref: input,
                  draft,
                  autoFocus: true,
                  selectTextOnFocus: true,
                  maxLength: 3,
                  editable: !saving,
                  // A return key on every platform, so Return can save:
                  // iOS's number pad has none.
                  keyboardType:
                    Platform.OS === 'ios'
                      ? 'numbers-and-punctuation'
                      : 'number-pad',
                  ...(Platform.OS === 'web'
                    ? { inputMode: 'numeric' as const }
                    : {}),
                  returnKeyType: 'done',
                  submitBehavior: 'blurAndSubmit',
                  // Selected a tick later too, so typing replaces the number
                  // on every platform.
                  onFocus: () => {
                    selectAllAfterFocus(
                      input.current,
                      () => active.current?.value.length
                    )
                  },
                  onBlur: () => {
                    if (error === '') save()
                  },
                  onSubmitEditing: () => {
                    if (Platform.OS !== 'web') save()
                  },
                  ...(Platform.OS === 'web'
                    ? {
                        onKeyPress: (event: NativeSyntheticEvent<unknown>) => {
                          const key = event.nativeEvent as {
                            key: string
                            shiftKey?: boolean
                            isComposing?: boolean
                            keyCode?: number
                          }
                          if (key.isComposing === true || key.keyCode === 229)
                            return
                          if (!['Enter', 'Tab', 'Escape'].includes(key.key))
                            return
                          event.preventDefault()
                          event.stopPropagation()
                          if (pending.current != null) return
                          if (key.key === 'Escape') discard()
                          else if (key.key === 'Enter') save()
                          else
                            navigate(
                              key.shiftKey === true ? 'previous' : 'next'
                            )
                        }
                      }
                    : {})
                }
          }
        />
      )
    }
  }
}
