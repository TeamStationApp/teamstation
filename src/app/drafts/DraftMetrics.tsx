import React, { useState } from 'react'
import { ScrollView, Text, View } from 'react-native'

import type {
  DraftMetricMapping,
  DraftMetricSource
} from '../../common/draftRatings'
import type { DraftBoard } from '../../common/leagueDrafts'
import { Button, ListCard, ListRow } from '../components'
import { ChoiceScene } from '../components/ChoiceScene'
import { Expanding } from '../components/Expanding'
import { DialogStack } from '../components/PickerDialog'
import { useLastDefined } from '../components/stateMotion'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'

const matches = (
  left: DraftMetricSource,
  assessmentId: string,
  ratingId: string
): boolean => left.assessmentId === assessmentId && left.rating.id === ratingId
export function DraftMetrics({
  board,
  onSave,
  onCancel
}: {
  board: DraftBoard
  onSave: (mappings: DraftMetricMapping[], version: number) => Promise<void>
  onCancel: () => void
}): React.ReactElement {
  const s = useUmpireStyles()
  // `DialogStack`'s gap, which each line that comes takes up as it opens.
  const gap = useTheme().rem(1)
  const [reviewed, setReviewed] = useState(board)
  const revisions = (value: DraftBoard): string =>
    JSON.stringify(
      value.metrics.flatMap(metric =>
        metric.sources.map(source => [
          source.assessmentId,
          source.rating.id,
          source.definitionKey
        ])
      )
    )
  const changed =
    board.version !== reviewed.version ||
    revisions(board) !== revisions(reviewed)
  const fields = reviewed.metrics.flatMap(m => m.sources)
  const [mappings, setMappings] = useState(board.mappings)
  const [field, setField] = useState<DraftMetricSource | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const label = (r: DraftMetricSource): string =>
    r.assessmentName + ' · ' + r.rating.name
  // The list goes on showing what it showed while it slides away.
  const shownField = useLastDefined(field)
  const current =
    shownField == null
      ? undefined
      : mappings.find(m => matches(shownField, m.assessmentId, m.ratingId))
  const select = (target: DraftMetricSource | null): void => {
    if (field == null) return
    const remaining = mappings.filter(
      m => !matches(field, m.assessmentId, m.ratingId)
    )
    if (target != null)
      remaining.push({
        assessmentId: field.assessmentId,
        ratingId: field.rating.id,
        targetAssessmentId: target.assessmentId,
        targetRatingId: target.rating.id,
        ...(field.definitionKey != null && {
          sourceDefinition: field.definitionKey
        }),
        ...(target.definitionKey != null && {
          targetDefinition: target.definitionKey
        })
      })
    setMappings(remaining)
  }
  return (
    <ScrollView>
      <DialogStack>
        <UmpireHeading>Map rating columns</UmpireHeading>
        <ListCard>
          {fields.map(r => {
            const mapping = mappings.find(m =>
              matches(r, m.assessmentId, m.ratingId)
            )
            const target = fields.find(
              f =>
                mapping != null &&
                matches(f, mapping.targetAssessmentId, mapping.targetRatingId)
            )
            return (
              <ListRow
                key={JSON.stringify([r.assessmentId, r.rating.id])}
                disabled={busy}
                title={label(r)}
                subtitle={
                  r.rating.type +
                  ' · ' +
                  (r.rating.formula ??
                    r.rating.minimum + '–' + r.rating.maximum)
                }
                detail={
                  target == null
                    ? 'Original column'
                    : (mapping?.sourceDefinition !== r.definitionKey ||
                      mapping?.targetDefinition !== target.definitionKey
                        ? 'Review mapping to '
                        : 'Mapped to ') + label(target)
                }
                onPress={() => {
                  setField(r)
                }}
              />
            )
          })}
        </ListCard>
        <Expanding
          testID="draft-metrics-changed"
          open={changed}
          gentle
          gap={gap}
        >
          <View style={{ gap }}>
            <Text style={s.hint}>
              The draft changed. Reload the latest mappings and review your
              edits before saving.
            </Text>
            <Button
              label="Reload mappings"
              disabled={busy}
              kind="secondary"
              onPress={() => {
                setReviewed(board)
                setMappings(board.mappings)
                setField(null)
                setError('')
              }}
            />
          </View>
        </Expanding>
        <Expanding testID="draft-metrics-error" open={error !== ''} gap={gap}>
          <Text accessibilityRole="alert" style={s.error}>
            {error}
          </Text>
        </Expanding>
        <Button
          label="Save mapping"
          busy={busy}
          disabled={changed}
          onPress={() => {
            setBusy(true)
            setError('')
            const confirmed = mappings.map(mapping => {
              const source = fields.find(f =>
                matches(f, mapping.assessmentId, mapping.ratingId)
              )
              const target = fields.find(f =>
                matches(f, mapping.targetAssessmentId, mapping.targetRatingId)
              )
              return {
                ...mapping,
                ...(source?.definitionKey != null && {
                  sourceDefinition: source.definitionKey
                }),
                ...(target?.definitionKey != null && {
                  targetDefinition: target.definitionKey
                })
              }
            })
            onSave(confirmed, reviewed.version)
              .catch((e: unknown) => {
                setError(
                  e instanceof Error ? e.message : 'Could not save mapping.'
                )
              })
              .finally(() => {
                setBusy(false)
              })
          }}
        />
        <Button label="Cancel" kind="text" disabled={busy} onPress={onCancel} />
      </DialogStack>
      {shownField != null && (
        <ChoiceScene
          visible={field != null}
          title={'Equivalent to ' + label(shownField)}
          onClose={() => {
            setField(null)
          }}
          choices={[
            {
              id: 'original',
              label: 'Keep original column',
              selected: current == null,
              onPress: () => {
                select(null)
              }
            },
            ...fields
              .filter(f => f.assessmentId !== shownField.assessmentId)
              .map(f => ({
                id: JSON.stringify([f.assessmentId, f.rating.id]),
                label: label(f),
                selected:
                  current != null &&
                  matches(
                    f,
                    current.targetAssessmentId,
                    current.targetRatingId
                  ),
                onPress: () => {
                  select(f)
                }
              }))
          ]}
        />
      )}
    </ScrollView>
  )
}
