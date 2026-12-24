import React, { useRef, useState } from 'react'
import {
  type NativeSyntheticEvent,
  Platform,
  ScrollView,
  Switch,
  Text,
  useWindowDimensions,
  View
} from 'react-native'

import { HttpError } from '../../common/errors'
import type {
  AssessmentDetail,
  AssessmentResult,
  AssessorObservation
} from '../../common/leagueAssessments'
import {
  assessmentReadingText,
  combinedReadingText
} from '../../common/leagueAssessments'
import { Button } from '../components/Button'
import { ChangingText } from '../components/ChangingText'
import { Expanding } from '../components/Expanding'
import { Sheet } from '../components/Sheet'
import { useTheme } from '../theme/ThemeContext'
import { UmpireCell, useUmpireStyles } from '../umpires/shared'

export interface AssessorSheetProps {
  assessment: AssessmentDetail
  player: AssessmentResult
  onClose: () => void
  /** Resolves after the refreshed results replace the previous sheet data. */
  onInclude: (
    playerId: string,
    assessorId: string,
    included: boolean,
    version: number
  ) => Promise<void>
}

export function AssessorSheet({
  assessment,
  player,
  onClose,
  onInclude
}: AssessorSheetProps): React.ReactElement {
  const theme = useTheme()
  const s = useUmpireStyles()
  const { width, height } = useWindowDimensions()
  const web = Platform.OS === 'web'
  const editable = assessment.canAdmin && assessment.state === 'open'
  const [pending, setPending] = useState<{
    id: string
    included: boolean
  } | null>(null)
  const [failed, setFailed] = useState<{
    id: string
    included: boolean
    conflict: boolean
    message: string
  } | null>(null)
  const horizontal = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const vertical = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const offset = useRef({ x: 0, y: 0 })
  const handleY = useRef(0)
  const names = new Map(assessment.assessors.map(a => [a.userId, a.name]))
  const columns = assessment.rubric.map(r => ({
    rating: r,
    width: theme.rem(r.type === 'text' ? 15 : 6.5)
  }))
  const nameWidth = theme.rem(8.5)
  const switchWidth = theme.rem(7)
  const tableWidth = Math.max(
    width,
    nameWidth + switchWidth + columns.reduce((sum, c) => sum + c.width, 0)
  )
  const save = async (
    obs: AssessorObservation,
    included: boolean
  ): Promise<void> => {
    setFailed(null)
    setPending({ id: obs.assessorId, included })
    try {
      await onInclude(
        player.userId,
        obs.assessorId,
        included,
        obs.inclusionVersion
      )
    } catch (error) {
      setFailed({
        id: obs.assessorId,
        included,
        conflict: error instanceof HttpError && error.code === 'conflict',
        message:
          error instanceof Error ? error.message : 'Could not save inclusion.'
      })
    } finally {
      setPending(null)
    }
  }
  const keyDown = (event: NativeSyntheticEvent<unknown>): void => {
    const { key } = event as unknown as { key: string }
    if (key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    const dy: Record<string, number> = {
      ArrowUp: -46,
      ArrowDown: 46,
      PageUp: -height * 0.55,
      PageDown: height * 0.55
    }
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      event.preventDefault()
      horizontal.current?.scrollTo({
        x: Math.max(0, offset.current.x + (key === 'ArrowLeft' ? -90 : 90)),
        animated: false
      })
    } else if (dy[key] != null || key === 'Home' || key === 'End') {
      event.preventDefault()
      if (key === 'End') vertical.current?.scrollToEnd({ animated: false })
      else
        vertical.current?.scrollTo({
          y: key === 'Home' ? 0 : Math.max(0, offset.current.y + dy[key]),
          animated: false
        })
    }
  }
  const retry =
    failed == null
      ? null
      : player.observations.find(obs => obs.assessorId === failed.id)
  const heading = (label: string, w: number): React.ReactElement => (
    <UmpireCell key={label} divided compact width={w}>
      <Text style={[s.tableText, s.tableHeading]}>{label}</Text>
    </UmpireCell>
  )
  return (
    <Sheet
      onClose={onClose}
      closeLabel="Dismiss assessor ratings"
      testID="assessment-assessor-sheet"
      style={{
        height: '80%',
        maxWidth: theme.rem(75),
        backgroundColor: theme.backgroundColor
      }}
    >
      <View
        style={{ flex: 1 }}
        {...(Platform.OS === 'web' ? { onKeyDown: keyDown } : {})}
      >
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{ height: 22, alignItems: 'center', justifyContent: 'center' }}
          onStartShouldSetResponder={() => true}
          onResponderGrant={event => {
            handleY.current = event.nativeEvent.pageY
          }}
          onResponderRelease={event => {
            if (event.nativeEvent.pageY - handleY.current > 45) onClose()
          }}
        >
          <View
            style={{
              width: 38,
              height: 4,
              borderRadius: 2,
              backgroundColor: theme.defaultBorderColor
            }}
          />
        </View>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            paddingHorizontal: theme.rem(1),
            gap: theme.rem(0.5)
          }}
        >
          <View style={{ flex: 1 }}>
            <Text accessibilityRole="header" style={s.title}>
              Assessor ratings for player {player.name}
            </Text>
            <Text style={s.tableText}>
              {player.number == null ? 'Unnumbered' : '#' + player.number} ·{' '}
              {assessment.name}
            </Text>
          </View>
          {web && <Button compact label="Done" onPress={onClose} />}
        </View>
        <Expanding testID="assessor-sheet-error" open={failed != null}>
          {failed != null && (
            <View style={s.row}>
              <Text accessibilityRole="alert" style={s.error}>
                {editable && failed.conflict && retry != null
                  ? `Currently ${retry.included ? 'included' : 'excluded'}. You chose to ${failed.included ? 'include' : 'exclude'} this rating.`
                  : failed.message}
              </Text>
              {editable &&
                retry != null &&
                (!failed.conflict || retry.included !== failed.included) && (
                  <Button
                    compact
                    kind="text"
                    label={failed.conflict ? 'Apply my change' : 'Retry'}
                    onPress={() => {
                      save(retry, failed.included).catch(() => undefined)
                    }}
                  />
                )}
              {failed.conflict && (
                <Button
                  compact
                  kind="text"
                  label="Keep saved setting"
                  onPress={() => {
                    setFailed(null)
                  }}
                />
              )}
            </View>
          )}
        </Expanding>
        <ScrollView
          ref={horizontal}
          horizontal
          nestedScrollEnabled
          directionalLockEnabled
          style={{ flex: 1 }}
          contentContainerStyle={{ alignItems: 'stretch' }}
          scrollEventThrottle={16}
          onScroll={event => {
            offset.current.x = event.nativeEvent.contentOffset.x
          }}
        >
          <View style={{ width: tableWidth, flex: 1 }}>
            <View style={s.tableRow}>
              {heading('Assessor', nameWidth)}
              {columns.map(c => (
                <UmpireCell divided compact key={c.rating.id} width={c.width}>
                  <Text style={[s.tableText, s.tableHeading]}>
                    {c.rating.name}
                  </Text>
                </UmpireCell>
              ))}
              {heading('Included rating', switchWidth)}
            </View>
            <ScrollView
              ref={vertical}
              nestedScrollEnabled
              directionalLockEnabled
              focusable
              style={{ flex: 1 }}
              keyboardShouldPersistTaps="handled"
              testID="assessment-assessor-rows"
              {...(Platform.OS === 'web' ? { tabIndex: 0 as const } : {})}
              onScroll={event => {
                offset.current.y = event.nativeEvent.contentOffset.y
              }}
              scrollEventThrottle={16}
            >
              {player.observations.map(obs => {
                const name = names.get(obs.assessorId) ?? ''
                const included =
                  pending?.id === obs.assessorId
                    ? pending.included
                    : obs.included
                return (
                  <View
                    key={obs.assessorId}
                    style={[
                      s.tableRow,
                      !included && { backgroundColor: '#EEEEEE' }
                    ]}
                  >
                    <UmpireCell compact divided width={nameWidth}>
                      {name}
                    </UmpireCell>
                    {columns.map(({ rating, width: w }) => (
                      <UmpireCell key={rating.id} compact divided width={w}>
                        <ChangingText
                          style={s.tableText}
                          text={
                            rating.type === 'text'
                              ? (obs.note ?? 'N/A')
                              : assessmentReadingText(obs.scores[rating.id])
                          }
                        />
                      </UmpireCell>
                    ))}
                    <UmpireCell compact width={switchWidth}>
                      <Switch
                        accessibilityLabel={`Included rating for ${name}`}
                        accessibilityState={{
                          checked: included,
                          disabled: !editable || pending != null
                        }}
                        value={included}
                        disabled={!editable || pending != null}
                        onValueChange={v => {
                          save(obs, v).catch(() => undefined)
                        }}
                      />
                    </UmpireCell>
                  </View>
                )
              })}
            </ScrollView>
            <View style={s.tableRow}>
              {heading('Combined ratings', nameWidth)}
              {columns.map(({ rating, width: w }) => {
                const reading = player.combined[rating.id]
                const count = reading?.contributors ?? 0
                return (
                  <UmpireCell compact divided key={rating.id} width={w}>
                    {rating.type !== 'text' && (
                      <>
                        <ChangingText
                          style={[s.tableText, s.tableHeading]}
                          text={combinedReadingText(player, rating.id)}
                        />
                        <ChangingText
                          style={s.tableHint}
                          text={
                            count +
                            (count === 1 ? ' contributor' : ' contributors')
                          }
                        />
                      </>
                    )}
                  </UmpireCell>
                )
              })}
            </View>
          </View>
        </ScrollView>
        {/* On a phone, Done sits under the combined ratings, both held at
            the sheet's foot; the sheet keeps them clear of the home
            indicator. */}
        {!web && (
          <View
            style={{
              alignItems: 'center',
              paddingTop: theme.rem(0.75),
              paddingBottom: theme.rem(0.25)
            }}
          >
            <Button label="Done" onPress={onClose} />
          </View>
        )}
      </View>
    </Sheet>
  )
}
