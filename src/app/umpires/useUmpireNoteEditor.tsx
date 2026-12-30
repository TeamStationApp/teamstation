import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  Text,
  type TextInput
} from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { UmpireLevel } from '../../common/umpires'
import type { UmpireGameRow } from '../../common/umpireSchedule'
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
  before: string
  value: string
}

/** Where the open note's field puts what is typed in it. */
interface NoteDraft {
  /** What is typed so far. */
  read: () => string
  /** Takes a new text; false while the note is being saved. */
  write: (text: string) => boolean
}

/**
 * The open note's field, which holds the text it shows. The list hands a row
 * its new cells a commit late: a field shown the editor's text would be set
 * back to the one before the last letter.
 */
function NoteInput({
  draft,
  ...props
}: Omit<
  React.ComponentProps<typeof SheetCellInput>,
  'value' | 'onChangeText'
> & { draft: NoteDraft }): React.ReactElement {
  const [text, setText] = useState(draft.read)
  return (
    <SheetCellInput
      {...props}
      value={text}
      onChangeText={typed => {
        if (draft.write(typed)) setText(typed)
      }}
    />
  )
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

/** One editor per grid; a blur and the following click share the same save. */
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

export function useUmpireNoteEditor({
  client,
  scope,
  games,
  types,
  editable,
  onSaved,
  onFocus
}: {
  client: TeamStationClient
  scope: string
  games: UmpireGameRow[]
  types: UmpireLevel[]
  editable: boolean
  onSaved: (cell: NoteCell, value: string) => void
  onFocus?: (input: React.ComponentRef<typeof TextInput>) => void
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
  const input = useRef<React.ComponentRef<typeof TextInput>>(null)
  const pending = useRef<Promise<boolean> | undefined>(undefined)
  const current = useRef(scope)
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
    const game = games.find(g => g.id === cell.game)
    if (
      !live() ||
      !editable ||
      game == null ||
      !types.some(t => t.id === cell.type)
    )
      return
    const value = game.umpireNotes[cell.type] ?? ''
    update({ ...cell, before: value, value })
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
  // A row is drawn again only when what its cells show changes, so a cell
  // reaches the editor's latest workings through these.
  const moveTo = useStableCallback(move)
  const navigateTo = useStableCallback(navigate)
  const discardEdit = useStableCallback(discard)
  const blurred = useStableCallback((): void => {
    if (error === '') finish().catch(() => undefined)
  })
  const focused = useStableCallback(
    (into: React.ComponentRef<typeof TextInput>): void => {
      onFocus?.(into)
    }
  )
  const [draft] = useState<NoteDraft>(() => ({
    read: () => active.current?.value ?? '',
    write: value => {
      if (pending.current != null || active.current == null) return false
      update({ ...active.current, value })
      setError('')
      return true
    }
  }))
  // Which note is open, without its text: typing draws no row again.
  const openGame = edit?.game
  const openType = edit?.type
  const cell = useCallback(
    (game: UmpireGameRow, type: UmpireLevel): React.ReactElement => {
      const label = `${type.name}, ${game.home} vs ${game.away}, ${game.date}`
      if (openGame === game.id && openType === type.id && editable)
        return (
          <NoteInput
            key={`${game.id}:${type.id}`}
            ref={input}
            accessibilityLabel={`Edit ${label}`}
            testID={`umpire-note-input-${game.id}-${type.id}`}
            draft={draft}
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
              // The event's own input: on mount it focuses before its ref
              // is set.
              if (Platform.OS === 'web') selectOnWeb(event.target)
              if (input.current != null) focused(input.current)
            }}
            onBlur={blurred}
            onSubmitEditing={() => {
              if (Platform.OS !== 'web') navigateTo('down')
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
                    if (pending.current != null) return
                    if (key.key === 'Escape') {
                      discardEdit()
                    } else
                      navigateTo(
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
      if (!editable)
        return (
          <Text style={s.tableText}>{game.umpireNotes[type.id] ?? ''}</Text>
        )
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Edit ${label}`}
          testID={`umpire-note-${game.id}-${type.id}`}
          style={{ minHeight: 48, justifyContent: 'center', width: '100%' }}
          onPress={() => {
            moveTo({ game: game.id, type: type.id }).catch(() => undefined)
          }}
        >
          <Text style={s.tableText}>{game.umpireNotes[type.id] ?? ''}</Text>
        </Pressable>
      )
    },
    [
      blurred,
      discardEdit,
      draft,
      editable,
      focused,
      moveTo,
      navigateTo,
      openGame,
      openType,
      s,
      saving
    ]
  )
  return {
    finish,
    discard,
    error,
    editing: openGame,
    cell
  }
}
