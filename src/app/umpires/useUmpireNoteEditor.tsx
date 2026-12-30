import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import {
  Keyboard,
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  Text,
  type TextInput
} from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { UmpireLevel } from '../../common/umpires'
import type { UmpireGameRow } from '../../common/umpireSchedule'
import { afterDrawn, START_FRAMES } from '../components/drawnStart'
import { InPlaceFade } from '../components/InPlaceFade'
import { Reveal } from '../components/Reveal'
import { revealAboveKeyboard } from '../components/revealAboveKeyboard'
import { focusWhenShown, useOpening } from '../components/SpreadsheetTable'
import { useStableCallback } from '../hooks/useStableCallback'
import { SheetCellInput, useUmpireStyles } from './shared'
import { useUnsavedWarning } from './UmpireSelector'

export interface NoteCell {
  game: string
  type: string
}
export function nextNoteCell(
  cell: NoteCell,
  games: string[],
  types: string[],
  direction: 'down' | 'next' | 'previous'
): NoteCell | undefined {
  const row = games.indexOf(cell.game)
  const col = types.indexOf(cell.type)
  if (row < 0 || col < 0) return undefined
  const index =
    row * types.length +
    col +
    (direction === 'down' ? types.length : direction === 'next' ? 1 : -1)
  if (index < 0 || index >= games.length * types.length) return undefined
  return {
    game: games[Math.floor(index / types.length)],
    type: types[index % types.length]
  }
}
interface Edit extends NoteCell {
  /** Which opening of a note this is, counted from the editor's first. */
  opening: number
  before: string
  value: string
}

type Field = React.ComponentRef<typeof TextInput>

/**
 * What the cells ask of the editor, the same object for as long as it lives.
 * A field that has closed is still drawn while it fades out, when the next
 * note may be open: each names its own opening, and one that is not the open
 * one is answered nothing and changes nothing.
 */
interface NoteEditor {
  /** Opens a note, saving the one that is open. */
  open: (cell: NoteCell) => void
  isOpen: (opening: number) => boolean
  /** What is typed so far. */
  read: (opening: number) => string
  /** Takes a new text; false while the note is being saved. */
  write: (opening: number, text: string) => boolean
  /**
   * Takes the note's field, to focus again after a failed save, until the
   * function returned is called.
   */
  hold: (opening: number, field: Field | null) => () => void
  focused: (opening: number, field: Field) => void
  /**
   * Scrolls an iPhone's page so that neither the keyboard nor the page's
   * heads cover the field, and tells `seen` how far down it was.
   */
  reveal: (
    opening: number,
    field: Field | null,
    seen: (y: number) => void
  ) => void
  blurred: (opening: number) => void
  navigate: (opening: number, direction: 'down' | 'next' | 'previous') => void
  discard: (opening: number) => void
}

/**
 * What the selection reads of a web input and its page, typed here because
 * the phone's build has no DOM library to type it with.
 */
interface WebInput {
  select: () => void
  value: string
  selectionStart: number | null
  selectionEnd: number | null
}
const webInput = (node: unknown): node is WebInput =>
  typeof (node as Partial<WebInput> | null)?.select === 'function'

/**
 * Selects a web input's whole text now, and once more after the focus if
 * nothing has been typed and the selection fell back to a caret, as Safari
 * may leave it.
 */
function selectOnWeb(node: unknown): void {
  if (!webInput(node)) return
  node.select()
  const text = node.value
  setTimeout(() => {
    const page = (globalThis as { document?: { activeElement: unknown } })
      .document
    if (
      page?.activeElement === node &&
      node.value === text &&
      node.selectionStart === node.selectionEnd
    )
      node.select()
  }, 0)
}

/**
 * The open note's field, which holds the text it shows. The list hands a row
 * its new cells a commit late: a field shown the editor's text would be set
 * back to the one before the last letter.
 */
function NoteInput({
  editor,
  opening,
  saving,
  ...props
}: Pick<
  React.ComponentProps<typeof SheetCellInput>,
  'accessibilityLabel' | 'testID' | 'style'
> & {
  editor: NoteEditor
  opening: number
  saving: boolean
}): React.ReactElement {
  const [text, setText] = useState(() => editor.read(opening))
  const field = useRef<Field>(null)
  /** An iPhone's field has the focus. */
  const [focused, setFocused] = useState(false)
  useLayoutEffect(() => editor.hold(opening, field.current), [editor, opening])
  useEffect(() => {
    // `autoFocus` has focused it. A browser may refuse one just drawn; asked
    // again, a phone would only be sent a second request.
    if (Platform.OS !== 'web') return
    return focusWhenShown(field.current, () => editor.isOpen(opening))
  }, [editor, opening])
  useEffect(() => {
    // Only while it has the focus, which it takes again after a save that
    // failed: a drag puts the keyboard away, and the reader has the page then.
    if (!focused) return
    // Once the keyboard is up: asked as the field takes the focus, the page
    // may not know the keyboard's place yet, and scrolls the field to the
    // foot of the screen, which the keyboard then covers.
    let next: ReturnType<typeof setTimeout> | undefined
    let place: number | undefined
    let gone = false
    const look = (): void => {
      clearTimeout(next)
      editor.reveal(opening, field.current, y => {
        // Looks until the field has stood still from one look to the next.
        // The note left for this one may be above it, and its row still
        // easing to what was typed there, which takes this field along.
        if (gone || y === place) return
        place = y
        clearTimeout(next)
        next = setTimeout(look, LOOK_AGAIN_MS)
      })
    }
    const start = (): void => {
      place = undefined
      look()
    }
    const shown = Keyboard.addListener('keyboardDidShow', start)
    if (Keyboard.isVisible()) start()
    // With a hardware keyboard none comes up.
    else next = setTimeout(start, NO_KEYBOARD_MS)
    return () => {
      gone = true
      shown.remove()
      clearTimeout(next)
    }
  }, [editor, focused, opening])
  return (
    <SheetCellInput
      {...props}
      ref={field}
      value={text}
      onChangeText={typed => {
        if (editor.write(opening, typed)) setText(typed)
      }}
      autoFocus
      // On the web the whole note is selected as it takes focus, in
      // `onFocus`: react-native-web's own select runs a timer later, so
      // keys typed before it were selected and typed over.
      selectTextOnFocus={Platform.OS !== 'web'}
      maxLength={2000}
      editable={!saving}
      autoCapitalize="sentences"
      autoCorrect={false}
      submitBehavior="submit"
      returnKeyType="next"
      onFocus={event => {
        // The event's own input: on mount it focuses before its ref is set.
        if (Platform.OS === 'web') selectOnWeb(event.target)
        if (Platform.OS === 'ios') setFocused(true)
        if (field.current != null) editor.focused(opening, field.current)
      }}
      onBlur={() => {
        setFocused(false)
        editor.blurred(opening)
      }}
      onSubmitEditing={() => {
        if (Platform.OS !== 'web') editor.navigate(opening, 'down')
      }}
      {...(Platform.OS === 'web'
        ? {
            onKeyPress: (event: NativeSyntheticEvent<unknown>) => {
              const key = event.nativeEvent as {
                key: string
                shiftKey?: boolean
                isComposing?: boolean
                keyCode?: number
              }
              if (key.isComposing === true || key.keyCode === 229) return
              if (!['Enter', 'Tab', 'Escape'].includes(key.key)) return
              event.preventDefault()
              event.stopPropagation()
              if (key.key === 'Escape') editor.discard(opening)
              else
                editor.navigate(
                  opening,
                  key.key === 'Enter'
                    ? 'down'
                    : key.shiftKey === true
                      ? 'previous'
                      : 'next'
                )
            }
          }
        : {})}
    />
  )
}

/**
 * Between two looks at where an open field is, in ms: longer than a scroll
 * takes, or than a phone busy with a save has been seen to hold a row still.
 */
const LOOK_AGAIN_MS = 400
/** By when an iPhone's keyboard has come up, if one does, in ms. */
const NO_KEYBOARD_MS = 1000

/** The least height a note's button and its field have, in points. */
const CELL_HEIGHT = 48
/**
 * The most its field has, in points. The field shows its one line in its
 * middle, so it must fit whole between the page's heads and the keyboard of
 * the smallest phone.
 */
const FIELD_HEIGHT = 144

/**
 * A note of a schedule that can be edited: its text, a button that opens it,
 * or its field. Each fades into the other, and a new text into the next, and
 * the row eases to a new height. Memoized on its own note, so that a move
 * draws only the cell that closes and the one that opens.
 */
const NoteCellView = React.memo(function NoteCellView({
  editor,
  game,
  type,
  label,
  text,
  opening,
  saving
}: {
  editor: NoteEditor
  game: string
  type: string
  /** Which note it is, for a screen reader. */
  label: string
  /** The saved note. */
  text: string
  /** The opening that has it open; none while it is shut. */
  opening?: number
  saving: boolean
}): React.ReactElement {
  const s = useUmpireStyles()
  const open = opening != null
  const cell = useRef({
    /** The text drawn while it is shut. */
    drawn: text,
    /** Whether it stands at a height in pixels on a phone, to ease from. */
    sized: open,
    /** Whether a new text waits to be drawn. */
    waits: false,
    /** Its height as last laid out shut. */
    height: CELL_HEIGHT
  }).current
  if (open) {
    cell.sized = true
    cell.waits = false
    cell.drawn = text
  } else if (cell.drawn !== text && !cell.waits) {
    // A phone's cell first stands at its height, still with its old text, for
    // the new one to ease from. Every cell standing so from the start would
    // be styled again in each commit of the page.
    if (Platform.OS === 'web' || cell.sized) cell.drawn = text
    else {
      cell.sized = true
      cell.waits = true
    }
  }
  const { drawn, sized, waits } = cell
  const [, redraw] = useState(0)
  useEffect(() => {
    if (!waits) return
    return afterDrawn(START_FRAMES, () => {
      cell.waits = false
      redraw(count => count + 1)
    })
  }, [cell, waits])
  const field = useOpening(open)
  const height = Math.max(cell.height, CELL_HEIGHT)
  return (
    <Reveal swaps resizes={sized} paced={Platform.OS !== 'web'}>
      <InPlaceFade id={open ? field : `value:${drawn}`}>
        {open ? (
          <NoteInput
            editor={editor}
            opening={opening}
            saving={saving}
            accessibilityLabel={label}
            testID={`umpire-note-input-${game}-${type}`}
            // The cell stays as tall as its text, so no row moves.
            style={{
              minHeight: Math.min(height, FIELD_HEIGHT),
              marginBottom: Math.max(0, height - FIELD_HEIGHT)
            }}
          />
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={label}
            testID={`umpire-note-${game}-${type}`}
            style={{
              minHeight: CELL_HEIGHT,
              justifyContent: 'center',
              width: '100%'
            }}
            onLayout={event => {
              cell.height = event.nativeEvent.layout.height
            }}
            onPress={() => {
              editor.open({ game, type })
            }}
          >
            <Text style={s.tableText}>{drawn}</Text>
          </Pressable>
        )}
      </InPlaceFade>
    </Reveal>
  )
})

/** One editor per grid; a blur and the following click share the same save. */
export function useUmpireNoteEditor({
  client,
  scope,
  games,
  types,
  editable,
  onSaved,
  onFocus,
  scrollToKeyboard,
  under,
  floor
}: {
  client: TeamStationClient
  scope: string
  games: UmpireGameRow[]
  types: UmpireLevel[]
  editable: boolean
  onSaved: (cell: NoteCell, value: string) => void
  onFocus?: (input: Field) => void
  /** Scrolls the page to an iPhone's keyboard (`scrollPageToKeyboard`). */
  scrollToKeyboard?: (input: Field, gap: number) => void
  /** How far down the window the heads pinned over the page reach. */
  under?: number
  /** How far down the window a note is in sight while no keyboard is up. */
  floor?: number
}): {
  cell: (game: UmpireGameRow, type: UmpireLevel) => React.ReactElement
  finish: () => Promise<boolean>
  discard: () => boolean
  error: string
  /** The game whose row has the editor open. */
  editing: string | undefined
} {
  const s = useUmpireStyles()
  const [edit, setEdit] = useState<Edit>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const active = useRef<Edit | undefined>(undefined)
  const openings = useRef(0)
  // The open note's field, once it is drawn.
  const input = useRef<Field | null>(null)
  const pending = useRef<Promise<boolean> | undefined>(undefined)
  const current = useRef(scope)
  // A move waits for a save, while the rows may be read again.
  const latest = useRef({ games, types, editable })
  latest.current = { games, types, editable }
  const mounted = useRef(true)
  const refocus = useRef(false)
  useUnsavedWarning(edit != null && edit.value !== edit.before)
  current.current = scope
  const live = (): boolean => mounted.current && current.current === scope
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
    update(undefined)
    setError('')
    setSaving(false)
    pending.current = undefined
    refocus.current = false
  }, [scope])
  useEffect(() => {
    // Native refuses focus while editable=false; wait for the enabled render.
    if (!saving && refocus.current && active.current != null) {
      refocus.current = false
      input.current?.focus()
    }
  }, [saving, error])
  const finish = async (): Promise<boolean> => {
    if (pending.current != null) return await pending.current
    const held = active.current
    if (held == null) return true
    const task = (async (): Promise<boolean> => {
      setError('')
      setSaving(true)
      try {
        const value = held.value.trim() === '' ? '' : held.value
        if (value !== held.before) {
          const saved = await client.saveUmpireNote(
            held.game,
            held.type,
            held.before,
            value
          )
          if (!live()) return false
          onSaved(held, saved.value)
        }
        if (!live()) return false
        update(undefined)
        return true
      } catch (e) {
        if (live()) {
          setError(
            e instanceof Error
              ? e.message
              : 'Could not save this note. Try again.'
          )
          refocus.current = true
        }
        return false
      } finally {
        if (live()) setSaving(false)
      }
    })()
    pending.current = task
    try {
      return await task
    } finally {
      if (pending.current === task) pending.current = undefined
    }
  }
  const discard = (): boolean => {
    if (pending.current != null) return false
    refocus.current = false
    update(undefined)
    setError('')
    return true
  }
  const activate = (cell: NoteCell): void => {
    const { games, types, editable } = latest.current
    const game = games.find(g => g.id === cell.game)
    if (
      !live() ||
      !editable ||
      game == null ||
      !types.some(t => t.id === cell.type)
    )
      return
    const value = game.umpireNotes[cell.type] ?? ''
    input.current = null
    update({ ...cell, opening: ++openings.current, before: value, value })
  }
  const move = async (cell?: NoteCell): Promise<void> => {
    if (await finish()) {
      if (cell != null) activate(cell)
    }
  }
  const navigate = (direction: 'down' | 'next' | 'previous'): void => {
    const held = active.current
    if (held == null || pending.current != null) return
    move(
      nextNoteCell(
        held,
        games.map(g => g.id),
        types.map(t => t.id),
        direction
      )
    ).catch(() => undefined)
  }
  const isOpen = (opening: number): boolean =>
    active.current?.opening === opening
  // A row is drawn again only when what its cells show changes, so a cell
  // reaches the editor's latest workings through these.
  const openNote = useStableCallback((cell: NoteCell): void => {
    const held = active.current
    // A second tap, before the first one's field is drawn.
    if (held?.game === cell.game && held.type === cell.type) return
    move(cell).catch(() => undefined)
  })
  const navigateFrom = useStableCallback(
    (...[opening, direction]: Parameters<NoteEditor['navigate']>): void => {
      if (isOpen(opening)) navigate(direction)
    }
  )
  const discardEdit = useStableCallback((opening: number): void => {
    if (isOpen(opening)) discard()
  })
  const blurred = useStableCallback((opening: number): void => {
    if (isOpen(opening) && error === '') finish().catch(() => undefined)
  })
  const focused = useStableCallback((opening: number, into: Field): void => {
    if (isOpen(opening)) onFocus?.(into)
  })
  const reveal = useStableCallback(
    (opening: number, field: Field | null, seen: (y: number) => void): void => {
      if (Platform.OS !== 'ios' || scrollToKeyboard == null) return
      if (!isOpen(opening)) return
      const aim = { top: 0, under, floor }
      revealAboveKeyboard(field, scrollToKeyboard, aim, seen)
    }
  )
  const [editor] = useState<NoteEditor>(() => ({
    open: openNote,
    isOpen,
    read: opening => (isOpen(opening) ? active.current!.value : ''),
    write: (opening, value) => {
      if (pending.current != null || !isOpen(opening)) return false
      update({ ...active.current!, value })
      setError('')
      return true
    },
    hold: (opening, field) => {
      if (isOpen(opening)) input.current = field
      return () => {
        if (input.current === field) input.current = null
      }
    },
    focused,
    reveal,
    blurred,
    navigate: navigateFrom,
    discard: discardEdit
  }))
  // Which note is open, without its text: typing draws no row again.
  const openGame = edit?.game
  const openType = edit?.type
  const opening = edit?.opening
  const cell = useCallback(
    (game: UmpireGameRow, type: UmpireLevel): React.ReactElement => {
      const text = game.umpireNotes[type.id] ?? ''
      if (!editable) return <Text style={s.tableText}>{text}</Text>
      const open = openGame === game.id && openType === type.id
      return (
        <NoteCellView
          key={`${game.id}:${type.id}`}
          editor={editor}
          game={game.id}
          type={type.id}
          label={`Edit ${type.name}, ${game.home} vs ${game.away}, ${game.date}`}
          text={text}
          opening={open ? opening : undefined}
          saving={open && saving}
        />
      )
    },
    [editable, editor, openGame, opening, openType, s, saving]
  )
  return {
    finish,
    discard,
    error,
    editing: openGame,
    cell
  }
}
