import React, { useRef, useState } from 'react'
import {
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  Text,
  View
} from 'react-native'

import {
  numericRating,
  type RatingDefinition,
  type RatingType,
  validateRubric
} from '../../common/assessmentRubric'
import type { AssessmentDetail } from '../../common/leagueAssessments'
import { Button } from '../components/Button'
import { ChoiceSheet } from '../components/ChoiceSheet'
import { randomUuid } from '../stream/randomUuid'
import { useTheme } from '../theme/ThemeContext'
import {
  SheetCellInput,
  UmpireCell,
  UmpireHeading,
  useUmpireStyles
} from '../umpires/shared'
import { AssessmentTable } from './AssessmentTable'
import {
  nextRubricCell,
  type RubricCell,
  rubricCells,
  type RubricMove
} from './rubricNavigation'

const types: RatingType[] = ['integer', 'decimal', 'text', 'formula']
const styles = {
  // A cell at rest keeps the box's room, so focusing one moves nothing.
  restingCell: { borderColor: 'transparent' }
}
const letters = Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ')
const typeLabel = (type: RatingType): string =>
  type[0].toUpperCase() + type.slice(1)
type Field = 'name' | 'description' | 'minimum' | 'maximum' | 'formula'
type EditRow = RatingDefinition & { minText: string; maxText: string }
function editable(r: RatingDefinition): EditRow {
  return {
    ...r,
    minText: String(r.minimum ?? ''),
    maxText: String(r.maximum ?? '')
  }
}
function definition(r: EditRow): RatingDefinition {
  const { id, letter, name, description, type } = r
  const bounds = (s: string): number | null =>
    s.trim() === '' ? null : Number(s)
  return {
    id,
    letter,
    name,
    description,
    type,
    ...(numericRating(r)
      ? { minimum: bounds(r.minText), maximum: bounds(r.maxText) }
      : {}),
    ...(type === 'formula' ? { formula: r.formula ?? '=' } : {})
  }
}
export function RubricEditor({
  assessment,
  onSave,
  onBack
}: {
  assessment: AssessmentDetail
  onSave: (ratings: RatingDefinition[]) => Promise<void>
  onBack: () => void
}): React.ReactElement {
  const s = useUmpireStyles()
  const theme = useTheme()
  const [rows, setRows] = useState(() => assessment.rubric.map(editable))
  const [choosing, setChoosing] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [focused, setFocused] = useState('')
  // Every cell the keyboard reaches, the Type cells included.
  const inputs = useRef(new Map<string, { focus: () => void }>())
  const defs = rows.map(definition)
  // The numeric requirement is the server's, at Start.
  const problems = validateRubric(defs, {
    previous: assessment.rubric,
    requireNumeric: false
  })
  const readOnly = assessment.rubricLocked || !assessment.canAdmin
  const cells = rubricCells(rows, readOnly)
  const nextLetter = letters.find(l => !rows.some(r => r.letter === l))
  const proposed = (id: string, patch: Partial<EditRow>): void => {
    setError('')
    setRows(old => old.map(r => (r.id === id ? { ...r, ...patch } : r)))
  }
  const chooseType = (id: string, type: RatingType): void => {
    if (type === 'text') {
      const owner = rows.find(r => r.id !== id && r.type === 'text')
      if (owner != null) {
        setError(
          owner.name +
            ' (' +
            owner.letter +
            ') already uses Text. Edit that row or change its type first.'
        )
        return
      }
      const letter = rows.find(r => r.id === id)!.letter
      const dependent = defs.find(
        r =>
          r.type === 'formula' &&
          r.formula?.toUpperCase().includes(letter) === true
      )
      if (dependent != null) {
        setError(
          'Correct the reference to ' +
            letter +
            ' in ' +
            dependent.name +
            ' first.'
        )
        return
      }
    }
    proposed(id, { type })
  }
  const remove = (r: EditRow): void => {
    const dependent = defs.find(
      d =>
        d.type === 'formula' &&
        d.id !== r.id &&
        d.formula?.toUpperCase().includes(r.letter) === true
    )
    if (dependent != null) {
      setError(
        'Correct the reference to ' +
          r.letter +
          ' in ' +
          dependent.name +
          ' before removing it.'
      )
      return
    }
    setRows(old => old.filter(row => row.id !== r.id))
    setError('')
  }
  const focus = (letter: string, field: string): void => {
    const id = letter + '-' + field
    setFocused(id)
    requestAnimationFrame(() => {
      inputs.current.get(id)?.focus()
    })
  }
  const register =
    (id: string) =>
    (el: { focus: () => void } | null): void => {
      if (el == null) inputs.current.delete(id)
      else inputs.current.set(id, el)
    }
  /** Moves to the answered cell; with none, the key is left to the browser. */
  const move = (
    from: RubricCell,
    to: RubricMove,
    event?: { preventDefault: () => void }
  ): void => {
    const next = nextRubricCell(cells, from, to)
    if (next == null) return
    event?.preventDefault()
    // The cell is already rendered: focus it now, so keys typed straight
    // after the move land in it, not a frame later.
    const id = next.letter + '-' + next.field
    const target = inputs.current.get(id)
    if (target == null) focus(next.letter, next.field)
    else {
      setFocused(id)
      target.focus()
    }
  }
  // Tab and Shift+Tab walk the grid row by row; Enter goes down a column.
  const keys = (
    from: RubricCell,
    enter: 'down' | 'open'
  ): Record<string, unknown> =>
    Platform.OS === 'web'
      ? {
          [enter === 'down' ? 'onKeyPress' : 'onKeyDown']: (
            event: NativeSyntheticEvent<unknown>
          ) => {
            const e = (enter === 'down' ? event.nativeEvent : event) as {
              key: string
              shiftKey?: boolean
              isComposing?: boolean
            }
            const prevent = {
              preventDefault: () => {
                event.preventDefault()
              }
            }
            if (e.isComposing === true) return
            if (e.key === 'Tab')
              move(from, e.shiftKey === true ? 'previous' : 'next', prevent)
            else if (e.key === 'Enter' && enter === 'down')
              move(from, 'down', prevent)
            else if ((e.key === 'Enter' || e.key === ' ') && enter === 'open') {
              event.preventDefault()
              setChoosing(rows.find(r => r.letter === from.letter)?.id ?? null)
            }
          }
        }
      : {}
  const input = (
    r: EditRow,
    field: Field,
    width: number
  ): React.ReactElement => {
    const id = r.letter + '-' + field
    const bound = field === 'minimum' || field === 'maximum'
    const store =
      field === 'minimum' ? 'minText' : field === 'maximum' ? 'maxText' : field
    const invalid = problems.some(
      p => p.letter === r.letter && p.field === field
    )
    const value = r[store] ?? ''
    return (
      <UmpireCell divided compact width={width}>
        <SheetCellInput
          ref={register(id)}
          accessibilityLabel={r.letter + ' ' + field}
          testID={'rubric-' + id}
          value={value}
          keyboardType={bound ? 'numbers-and-punctuation' : 'default'}
          editable={!readOnly}
          invalid={invalid}
          onFocus={() => {
            setFocused(id)
          }}
          onBlur={() => {
            setFocused(old => (old === id ? '' : old))
          }}
          onChangeText={text => {
            proposed(r.id, { [store]: text })
          }}
          onSubmitEditing={() => {
            if (Platform.OS !== 'web') move({ letter: r.letter, field }, 'down')
          }}
          {...keys({ letter: r.letter, field }, 'down')}
          // The box shows on the cell being edited, and on an invalid one.
          style={[
            // The rubric's own text size, not the umpire grid's smaller one.
            s.text,
            !invalid && (readOnly || focused !== id) && styles.restingCell
          ]}
        />
      </UmpireCell>
    )
  }
  const label = (title: string, width: number): React.ReactElement => (
    <UmpireCell divided compact gray width={width}>
      <Text style={[s.tableText, s.tableHeading]}>{title}</Text>
    </UmpireCell>
  )
  const rowHeight = 56
  const headerStyle = [s.tableRow, { height: rowHeight }]
  const save = async (): Promise<void> => {
    if (busy) return
    if (problems.length > 0) {
      focus(problems[0].letter, problems[0].field)
      return
    }
    setBusy(true)
    try {
      await onSave(defs)
      onBack()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save ratings.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <View style={{ flex: 1, gap: theme.rem(0.5) }}>
      <UmpireHeading>Define ratings</UmpireHeading>
      {readOnly && (
        <Text style={s.hint}>
          These rating definitions are locked. Duplicate this assessment to
          revise its setup.
        </Text>
      )}
      {error !== '' && (
        <Text accessibilityRole="alert" style={s.error}>
          {error}
        </Text>
      )}
      <>
        <AssessmentTable
          fixedHeading={
            <View style={headerStyle}>
              {label('', 30)}
              {label('Name', 124)}
            </View>
          }
          fixedRows={rows.map(r => (
            <View key={r.id} style={headerStyle}>
              <UmpireCell compact divided width={30}>
                {r.letter}
              </UmpireCell>
              {input(r, 'name', 124)}
            </View>
          ))}
          headings={
            <View style={headerStyle}>
              {label('Description', 180)}
              {label('Type', 85)}
              {label('Minimum', 82)}
              {label('Maximum', 82)}
              {!readOnly && label('', 85)}
            </View>
          }
          rows={rows.map(r => (
            <View key={r.id} style={headerStyle}>
              {input(r, 'description', 180)}
              {/* The whole cell, padding included, opens the type sheet. */}
              <Pressable
                ref={register(r.letter + '-type')}
                accessibilityRole="button"
                accessibilityLabel={r.letter + ' type ' + typeLabel(r.type)}
                testID={'rubric-' + r.letter + '-type'}
                disabled={readOnly}
                focusable={!readOnly}
                onPress={() => {
                  setChoosing(r.id)
                }}
                {...(readOnly
                  ? {}
                  : keys({ letter: r.letter, field: 'type' }, 'open'))}
                style={({ pressed }) => [
                  s.cell,
                  s.compactCell,
                  s.dividedCell,
                  { width: 85 },
                  pressed && { opacity: 0.6 }
                ]}
              >
                <Text style={[s.text, { color: theme.linkTextColor }]}>
                  {typeLabel(r.type)}
                </Text>
              </Pressable>
              {numericRating(r) ? (
                <>
                  {input(r, 'minimum', 82)}
                  {input(r, 'maximum', 82)}
                </>
              ) : r.type === 'formula' ? (
                input(r, 'formula', 164)
              ) : (
                <UmpireCell width={164} compact divided>
                  —
                </UmpireCell>
              )}
              {!readOnly && (
                <Button
                  kind="text"
                  compact
                  accessibilityLabel={'Remove rating ' + r.letter}
                  label="Remove"
                  textColor={theme.dangerColor}
                  onPress={() => {
                    remove(r)
                  }}
                />
              )}
            </View>
          ))}
        >
          {problems.map((p, i) => (
            <Pressable
              key={i}
              accessibilityRole="button"
              onPress={() => {
                focus(p.letter, p.field)
              }}
            >
              <Text style={s.error}>
                {p.letter} · {p.message}
              </Text>
            </Pressable>
          ))}
        </AssessmentTable>
        {nextLetter == null && (
          <Text style={s.hint}>All 26 rating letters are in use.</Text>
        )}
        <View style={s.row}>
          {!readOnly && (
            <Button
              kind="secondary"
              label="Add rating"
              disabled={nextLetter == null}
              onPress={() => {
                if (nextLetter != null)
                  setRows(old => [
                    ...old,
                    editable({
                      id: randomUuid(),
                      letter: nextLetter,
                      name: '',
                      description: '',
                      type: 'integer',
                      minimum: 1,
                      maximum: 5
                    })
                  ])
              }}
            />
          )}
          {!readOnly && (
            <Button
              label="Save ratings"
              busy={busy}
              onPress={() => {
                save().catch(() => undefined)
              }}
            />
          )}
          <Button kind="text" label="Back" onPress={onBack} />
        </View>
      </>
      {choosing != null && (
        <ChoiceSheet
          title="Rating type"
          choices={types.map(type => ({
            label: typeLabel(type),
            selected: rows.find(r => r.id === choosing)?.type === type,
            onPress: () => {
              chooseType(choosing, type)
            }
          }))}
          onClose={() => {
            setChoosing(null)
          }}
        />
      )}
    </View>
  )
}
