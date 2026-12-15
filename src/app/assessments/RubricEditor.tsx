import React, { useRef, useState } from 'react'
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native'

import {
  numericRating,
  ratePlayer,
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
  const [review, setReview] = useState(false)
  const [choosing, setChoosing] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sample, setSample] = useState<Record<string, number | null>>({})
  const [focused, setFocused] = useState('')
  const inputs = useRef(new Map<string, React.ComponentRef<typeof TextInput>>())
  const defs = rows.map(definition)
  const problems = validateRubric(defs, {
    previous: assessment.rubric,
    requireNumeric: review || assessment.state !== 'setup'
  })
  const readOnly = assessment.rubricLocked || !assessment.canAdmin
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
    setReview(false)
    const id = letter + '-' + field
    setFocused(id)
    requestAnimationFrame(() => {
      inputs.current.get(id)?.focus()
    })
  }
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
          ref={el => {
            if (el == null) inputs.current.delete(id)
            else inputs.current.set(id, el)
          }}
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
    if (problems.length > 0 || busy) return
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
  const checked = ratePlayer(defs, sample)
  return (
    <View style={{ flex: 1, gap: theme.rem(0.5) }}>
      <UmpireHeading>
        {review ? 'Validate ratings' : 'Define ratings'}
      </UmpireHeading>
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
      {review ? (
        <ScrollView keyboardShouldPersistTaps="handled">
          {problems.length === 0 ? (
            <Text style={s.text}>Ratings are valid.</Text>
          ) : (
            problems.map((p, i) => (
              <Button
                key={i}
                kind="text"
                label={p.letter + ' · ' + p.message}
                onPress={() => {
                  focus(p.letter, p.field)
                }}
              />
            ))
          )}
          <UmpireHeading>Sample player</UmpireHeading>
          {defs.map(r => (
            <View key={r.id} style={s.tableRow}>
              <UmpireCell width={150}>{r.name}</UmpireCell>
              {numericRating(r) ? (
                <TextInput
                  accessibilityLabel={'Sample ' + r.name}
                  placeholder="N/A"
                  keyboardType="numbers-and-punctuation"
                  style={s.text}
                  onChangeText={t => {
                    setSample(v => ({
                      ...v,
                      [r.id]: t.trim() === '' ? null : Number(t)
                    }))
                  }}
                />
              ) : (
                <Text style={s.text}>
                  {r.type === 'text'
                    ? '—'
                    : String(
                        checked[r.id]?.value ??
                          (checked[r.id]?.reason === 'zero'
                            ? 'N/A · divisor is zero'
                            : 'N/A')
                      )}
                </Text>
              )}
            </View>
          ))}
          <Button
            kind="secondary"
            label="Back to definitions"
            onPress={() => {
              setReview(false)
            }}
          />
          {!readOnly && (
            <Button
              label="Save ratings"
              disabled={problems.length > 0}
              busy={busy}
              onPress={() => {
                save().catch(() => undefined)
              }}
            />
          )}
        </ScrollView>
      ) : (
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
                <UmpireCell compact divided width={85}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={r.letter + ' type ' + typeLabel(r.type)}
                    disabled={readOnly}
                    onPress={() => {
                      setChoosing(r.id)
                    }}
                  >
                    <Text style={s.text}>{typeLabel(r.type)}</Text>
                  </Pressable>
                </UmpireCell>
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
            <Button
              label="Review ratings"
              onPress={() => {
                setError('')
                setReview(true)
              }}
            />
            <Button kind="text" label="Back" onPress={onBack} />
          </View>
        </>
      )}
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
