import React, { useState } from 'react'

import type { DraftMetric, DraftPlayerRatings } from '../../common/draftRatings'
import { Button, ListCard, ListRow } from '../components'
import { ChoiceScene } from '../components/ChoiceScene'
import { PickerDialog } from '../components/PickerDialog'
import { UmpireHeading } from '../umpires/shared'

export interface DraftSortField {
  id: string
  descending: boolean
}

export const ageField = 'age'
export function sortField(id: string): DraftSortField {
  return { id, descending: id !== 'name' }
}

export function sortedPlayers(
  players: DraftPlayerRatings[],
  sort: DraftSortField[],
  alphabeticalFallback: boolean
): DraftPlayerRatings[] {
  function value(
    player: DraftPlayerRatings,
    field: string
  ): string | number | null {
    if (field === ageField) return player.leagueAge ?? null
    if (field === 'name') return player.name === '' ? null : player.name
    return player.combined[field]?.value ?? null
  }
  return players.sort((a, b) => {
    for (const { id, descending } of sort) {
      const left = value(a, id)
      const right = value(b, id)
      if (left === right) continue
      if (left == null) return 1
      if (right == null) return -1
      const compared =
        typeof left === 'number'
          ? left - Number(right)
          : left.localeCompare(String(right))
      if (compared !== 0) return descending ? -compared : compared
    }
    if (alphabeticalFallback && sort.length === 1 && sort[0].id === ageField) {
      const byName = a.name.localeCompare(b.name)
      if (byName !== 0) return byName
    }
    return a.userId.localeCompare(b.userId)
  })
}

export function DraftSort({
  metrics,
  sort,
  onSort,
  showAge,
  onToggleAge
}: {
  metrics: DraftMetric[]
  sort: DraftSortField[]
  onSort: (fields: DraftSortField[]) => void
  showAge: boolean
  onToggleAge: () => void
}): React.ReactElement {
  const [open, setOpen] = useState(false)
  const [picking, setPicking] = useState<number | null>(null)
  const fields = [
    { id: ageField, label: 'League age' },
    { id: 'name', label: 'Player' },
    ...metrics.map(m => ({ id: m.id, label: m.name }))
  ]
  const positions = ['Primary', 'Secondary', 'Tertiary']
  return (
    <>
      <Button
        testID="draft-sort-options"
        compact
        kind="secondary"
        label="Sort and columns"
        onPress={() => {
          setOpen(true)
        }}
      />
      {open && picking == null && (
        <PickerDialog
          onClose={() => {
            setOpen(false)
          }}
        >
          <UmpireHeading>Sort and columns</UmpireHeading>
          <ListCard>
            <ListRow
              testID="draft-age-column"
              title="League age column"
              detail={showAge ? 'Shown' : 'Hidden'}
              onPress={onToggleAge}
            />
          </ListCard>
          <ListCard>
            {positions.slice(0, sort.length + 1).map((position, index) => {
              const key = sort[index]
              return (
                <React.Fragment key={position}>
                  <ListRow
                    testID={'draft-sort-field-' + (index + 1)}
                    title={position + ' sort'}
                    detail={fields.find(f => f.id === key?.id)?.label ?? 'None'}
                    onPress={() => {
                      setPicking(index)
                    }}
                  />
                  {key != null && (
                    <ListRow
                      testID={'draft-sort-direction-' + (index + 1)}
                      title={position + ' direction'}
                      detail={key.descending ? 'Descending' : 'Ascending'}
                      onPress={() => {
                        onSort(
                          sort.map((s, i) =>
                            i === index
                              ? { ...s, descending: !s.descending }
                              : s
                          )
                        )
                      }}
                    />
                  )}
                </React.Fragment>
              )
            })}
          </ListCard>
          <Button
            testID="draft-sort-done"
            label="Done"
            onPress={() => {
              setOpen(false)
            }}
          />
        </PickerDialog>
      )}
      {picking != null && (
        <ChoiceScene
          title={positions[picking] + ' sort'}
          onClose={() => {
            setPicking(null)
          }}
          choices={[
            ...(picking === 0
              ? []
              : [
                  {
                    id: 'none',
                    label: 'Choose None',
                    selected: sort[picking] == null,
                    onPress: () => {
                      onSort(sort.filter((_, i) => i !== picking))
                    }
                  }
                ]),
            ...fields
              .filter(f => !sort.some((s, i) => i !== picking && s.id === f.id))
              .map(f => ({
                id: f.id,
                label: 'Choose ' + f.label,
                selected: sort[picking]?.id === f.id,
                onPress: () => {
                  const next = [...sort]
                  next[picking] =
                    sort[picking]?.id === f.id ? sort[picking] : sortField(f.id)
                  onSort(next)
                }
              }))
          ]}
        />
      )}
    </>
  )
}
