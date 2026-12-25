import React, { useRef } from 'react'
import { Pressable, Text, View, type ViewStyle } from 'react-native'

import { hasEligiblePitch, homeBackProposal } from '../../common/scoring/rules'
import { CancelAction } from '../components/CancelAction'
import type { BaseProjection } from '../field/fieldTypes'
import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import type { ScoringDecision } from './EndGameConfirmation'
import { FIELD_SCALE, FieldMotions, type FieldView } from './FieldMotion'
import { chainBackError, chainDropError, chainOutError } from './runnerChain'
import {
  choiceDecisionFrame,
  type DecisionFrame,
  homeDecisionFrame
} from './runnerControlLayout'
import {
  hasCurrentRunnerPitch,
  runnerDecisionError,
  runnerReasons
} from './scoringFlow'
import { fielderName } from './scoringSelectors'
import { ScoringButton, ScoringError } from './ScoringSheet'
import { useScoringSheetTheme } from './scoringSheetTheme'
import type { ScoringEvent, ScoringState } from './scoringTypes'

/**
 * What the decision sheet asks about a runner now, or nothing. The sheet is
 * `ScoringScreen`'s to draw, outside `RunnerControls`, so its slide is never
 * cut short by what takes the field's buttons away.
 */
export function runnerQuestion(
  state: ScoringState,
  dispatch: (event: ScoringEvent) => void
): ScoringDecision | null {
  const action = state.runnerAction
  const choice = state.pendingPlay?.fieldersChoice
  const handleCancel = (): void => {
    dispatch({ type: 'RUNNER_CANCEL' })
  }
  const unfinished =
    state.session.pending == null
      ? undefined
      : 'Finish the current play before adding another pitch.'
  if (state.phase === 'fieldersChoice' && choice?.choosingPutout != null) {
    const runner = state.session.gameData.players[choice.choosingPutout]
    return {
      id: `putout ${runner.id}`,
      title: `Who put out ${runner.fullName}?`,
      fullScreen: true,
      content: <PutoutChoices state={state} dispatch={dispatch} />,
      onClose: () => {
        dispatch({ type: 'CHOICE_CANCEL', generation: state.generation })
      }
    }
  }
  if (state.phase === 'runnerErrorReuse')
    return {
      id: 'errorReuse',
      title: 'Was this the same error?',
      content: (
        <>
          <ScoringButton
            row
            label="Use previous error"
            onPress={() => {
              dispatch({ type: 'RUNNER_ERROR_REUSE', reuse: true })
            }}
          />
          <ScoringButton
            row
            label="Record another error"
            onPress={() => {
              dispatch({ type: 'RUNNER_ERROR_REUSE', reuse: false })
            }}
          />
        </>
      ),
      onClose: handleCancel
    }
  if (state.phase === 'runnerPitch' && action?.reason === 'Passed Ball')
    return {
      id: 'passedBall',
      title: 'Was the passed ball the previous pitch?',
      content: (
        <>
          <ScoringButton
            row
            label="YES"
            disabled={!hasCurrentRunnerPitch(state)}
            onPress={() => {
              dispatch({ type: 'RUNNER_PITCH', addBall: false })
            }}
          />
          <ScoringButton
            row
            label="NO"
            disabled={state.session.pending != null}
            onPress={() => {
              dispatch({ type: 'RUNNER_PITCH_NEW' })
            }}
          />
          <ScoringError message={unfinished} />
        </>
      ),
      onClose: handleCancel
    }
  if (state.phase === 'runnerPitch')
    return {
      id: 'pitch',
      title: action!.reason!,
      content: (
        <>
          <ScoringButton
            row
            label="Add a pitched ball to the count"
            disabled={state.session.pending != null}
            onPress={() => {
              dispatch({ type: 'RUNNER_PITCH', addBall: true })
            }}
          />
          <ScoringButton
            row
            label={`Use previous pitch as ${action!.reason!.toLowerCase()}`}
            disabled={!hasEligiblePitch(state.session)}
            onPress={() => {
              dispatch({ type: 'RUNNER_PITCH', addBall: false })
            }}
          />
          <ScoringError
            message={
              hasEligiblePitch(state.session)
                ? undefined
                : 'No previous ball or strike is available.'
            }
          />
          <ScoringError message={unfinished} />
        </>
      ),
      onClose: handleCancel
    }
  if (state.phase === 'runnerReason')
    return {
      id: `reason ${action?.decision ?? ''}`,
      title: action?.decision === 'safe' ? 'Runner advance' : 'Runner out',
      content: (
        <>
          {runnerReasons(state).map(reason => (
            <ScoringButton
              row
              key={reason}
              label={reason}
              onPress={() => {
                dispatch({ type: 'RUNNER_REASON', reason })
              }}
            />
          ))}
        </>
      ),
      onClose: handleCancel
    }
  return null
}

/** The fielders a putout may be credited to, in the order they had the ball. */
function PutoutChoices({
  state,
  dispatch
}: {
  state: ScoringState
  dispatch: (event: ScoringEvent) => void
}): React.ReactElement | null {
  const theme = useScoringSheetTheme()
  const choice = state.pendingPlay?.fieldersChoice
  if (choice?.choosingPutout == null) return null
  const runner = state.session.gameData.players[choice.choosingPutout]
  const first = Math.max(0, ...choice.runners.map(move => move.putout ?? 0))
  return (
    <>
      {choice.route.slice(first).map((hop, offset) => {
        const index = first + offset
        const name = fielderName(state.session, hop.id)
        return (
          <Pressable
            key={index}
            accessibilityRole="button"
            accessibilityLabel={`Putout by ${name}, ${index === 0 ? 'fielded ball' : `catch ${index}`}`}
            style={{
              minHeight: 48,
              padding: 12,
              gap: 4,
              borderBottomWidth: 1,
              borderBottomColor: theme.defaultBorderColor
            }}
            onPress={() => {
              dispatch({
                type: 'CHOICE_DECIDE',
                id: runner.id,
                decision: 'out',
                putout: index,
                generation: state.generation
              })
            }}
          >
            <Text
              style={{
                color: theme.primaryTextColor,
                fontFamily: theme.semiBoldTextFont
              }}
            >
              {name}
            </Text>
            <Text
              style={{
                color: theme.secondaryTextColor,
                fontFamily: theme.regularTextFont
              }}
            >
              {index === 0 ? 'Fielded the ball' : `Catch ${index}`}
            </Text>
          </Pressable>
        )
      })}
    </>
  )
}

/** Where a box grows from: the base it stands by, in the box's own points. */
function fromBase(
  projection: BaseProjection,
  to: number,
  frame: DecisionFrame
): string {
  const base = projection.bases[to % 4]
  return `${base.x - frame.left}px ${base.y - frame.top}px`
}

/**
 * The buttons on the field that ask about a runner, each box beside the base
 * he is going to. They come and go in `FieldMotion`; `open` is false while a
 * menu, a sheet or a presentation is up.
 */
export function RunnerControls({
  open = true,
  state,
  anchor,
  projection,
  dispatch
}: {
  open?: boolean
  state: ScoringState
  anchor: { x: number; y: number } | null
  projection?: BaseProjection
  dispatch: (event: ScoringEvent) => void
}): React.ReactElement {
  /** The runners the fielder's choice question opened with. */
  const asked = useRef(new Set<number>())
  const choice =
    state.phase === 'fieldersChoice'
      ? state.pendingPlay?.fieldersChoice
      : undefined
  if (choice == null) {
    if (asked.current.size > 0) asked.current = new Set()
  } else
    for (const move of choice.runners)
      if (move.decision == null) asked.current.add(move.playerId)
  const theme = useTheme()
  const boxes = (): FieldView[] => {
    if (choice?.choosingPutout != null) return []
    if (choice != null) return choiceBoxes(choice.runners)
    if (state.phase === 'chainDecision') return chainBoxes()
    if (state.phase === 'runnerError' || state.phase === 'runnerPitchType')
      return [
        {
          key: 'cancel',
          from: FIELD_SCALE,
          style: { position: 'absolute', bottom: 130, alignSelf: 'center' },
          children: (
            <CancelAction
              accessibilityLabel="Cancel"
              onPress={() => {
                dispatch({ type: 'RUNNER_CANCEL' })
              }}
            />
          )
        }
      ]
    return decisionBox()
  }
  const choiceBoxes = (
    runners: NonNullable<typeof choice>['runners']
  ): FieldView[] => {
    if (projection == null) return []
    // Placed among all the question opened with, so that answering for one
    // moves no other.
    const placed = runners.filter(move => asked.current.has(move.playerId))
    return placed.flatMap((move, index): FieldView[] => {
      if (move.decision != null) return []
      const name = state.session.gameData.players[move.playerId].fullName
      const slot = placed
        .slice(0, index)
        .filter(other => other.to % 4 === move.to % 4).length
      const count = placed.filter(other => other.to % 4 === move.to % 4).length
      const horizontal = move.to % 4 === 2 || (move.to % 4 === 0 && count > 1)
      const frame = choiceDecisionFrame(projection, move.to, slot, count)
      return [
        {
          key: `choice ${move.playerId} ${move.to}`,
          accessibilityLabel: `Fielder's choice decision for ${name}`,
          from: FIELD_SCALE,
          origin: fromBase(projection, move.to, frame),
          style: {
            ...frame,
            flexDirection: horizontal ? 'row' : 'column',
            gap: 8
          },
          children: (
            <>
              {(['safe', 'out'] as const).map(decision => (
                <View
                  key={decision}
                  style={horizontal ? { flex: 1 } : undefined}
                >
                  <ScoringButton
                    label={`${decision === 'safe' ? 'Safe' : 'Out'} ${name}`}
                    text={decision === 'safe' ? 'Safe' : 'Out'}
                    color={
                      decision === 'safe'
                        ? theme.scoringSafeColor
                        : theme.scoringOutColor
                    }
                    onPress={() => {
                      dispatch({
                        type: 'CHOICE_DECIDE',
                        id: move.playerId,
                        decision,
                        generation: state.generation
                      })
                    }}
                  />
                </View>
              ))}
            </>
          )
        }
      ]
    })
  }
  const chainBoxes = (): FieldView[] => {
    if (projection == null) return []
    // Every pushed runner still to answer, each beside the base he was
    // pushed to, all at once.
    const waiting =
      state.runnerChain?.pushed.filter(runner => runner.decision == null) ?? []
    return waiting.map(runner => {
      const name = state.session.gameData.players[runner.playerId].fullName
      const horizontal = runner.to % 4 === 2
      const backError = chainBackError(state, runner.playerId)
      // The ground relay already advanced this runner. Safe keeps that call.
      const safeError =
        state.runnerChain?.dragged == null
          ? undefined
          : chainDropError(state, runner.playerId, runner.to)
      const outError = chainOutError(state, runner.playerId)

      const frame = choiceDecisionFrame(projection, runner.to, 0, 1, 3)
      return {
        key: `chain ${runner.playerId} ${runner.to}`,
        accessibilityLabel: `Pushed runner decision for ${name}`,
        from: FIELD_SCALE,
        origin: fromBase(projection, runner.to, frame),
        style: {
          ...frame,
          flexDirection: horizontal ? 'row' : 'column',
          gap: 8
        },
        children: (
          <>
            {(['safe', 'out', 'back'] as const).map(decision => (
              <View key={decision} style={horizontal ? { flex: 1 } : undefined}>
                <ScoringButton
                  label={`${
                    decision === 'safe'
                      ? 'Safe'
                      : decision === 'out'
                        ? 'Out'
                        : lstrings.scoring_back
                  } ${name}`}
                  text={
                    decision === 'safe'
                      ? 'Safe'
                      : decision === 'out'
                        ? 'Out'
                        : lstrings.scoring_back
                  }
                  hint={
                    decision === 'back'
                      ? backError
                      : decision === 'safe'
                        ? safeError
                        : outError
                  }
                  disabled={
                    (decision === 'back' && backError != null) ||
                    (decision === 'safe' && safeError != null) ||
                    (decision === 'out' && outError != null)
                  }
                  color={
                    decision === 'safe'
                      ? theme.scoringSafeColor
                      : decision === 'out'
                        ? theme.scoringOutColor
                        : undefined
                  }
                  onPress={() => {
                    dispatch({
                      type: 'CHAIN_DECIDE',
                      id: runner.playerId,
                      decision,
                      generation: state.generation
                    })
                  }}
                />
              </View>
            ))}
          </>
        )
      }
    })
  }
  const decisionBox = (): FieldView[] => {
    const action = state.runnerAction
    const home = state.phase === 'homeDecision'
    if (!home && (state.phase !== 'runnerDecision' || action == null)) return []
    const id = home ? state.session.homeQueue[0] : action!.playerId
    const stationary = action?.from === action?.to
    const currentHold = !home && stationary && action?.origin === 'current'
    const error = home ? undefined : runnerDecisionError(state)
    const base = home ? 0 : action!.to % 4
    const baseLabel = [
      lstrings.scoring_at_home,
      lstrings.scoring_at_first,
      lstrings.scoring_at_second,
      lstrings.scoring_at_third
    ][base]
    const point = projection?.bases[base] ?? anchor
    const vertical = base !== 2
    const width = vertical ? 130 : 220
    const tall =
      home && homeBackProposal(state.session) != null
        ? 254
        : vertical
          ? 204
          : 138
    const position: DecisionFrame | undefined = home
      ? homeDecisionFrame(
          projection,
          anchor,
          homeBackProposal(state.session) != null
        )
      : point == null
        ? undefined
        : {
            position: 'absolute' as const,
            left: Math.max(
              8,
              Math.min(
                (projection?.width ?? 10000) - width - 8,
                point.x +
                  (base === 3 ? -width - 16 : base === 2 ? -width / 2 : 16)
              )
            ),
            top: Math.max(
              8,
              Math.min(
                (projection?.height ?? 10000) - 128 - tall,
                point.y - tall / 2
              )
            ),
            width
          }

    const place: ViewStyle = position ?? {
      position: 'absolute',
      bottom: 130,
      alignSelf: 'center'
    }
    return [
      {
        key: `${home ? 'home' : 'runner'} ${id} ${base}`,
        accessibilityLabel: `${home ? 'Home plate' : 'Runner'} decision for ${state.session.gameData.players[id].fullName}`,
        from: FIELD_SCALE,
        origin:
          position == null || point == null
            ? undefined
            : `${point.x - position.left}px ${point.y - position.top}px`,
        style: home
          ? place
          : {
              ...place,
              gap: 6,
              padding: position == null ? 10 : 8,
              borderRadius: 8,
              backgroundColor: theme.backgroundColor
            },
        children: (
          <>
            {!home && (
              <Text
                style={{
                  color: theme.primaryTextColor,
                  fontFamily: theme.regularTextFont,
                  textAlign: 'center'
                }}
              >
                {state.session.gameData.players[id].fullName}
              </Text>
            )}
            <View
              style={{
                flexDirection: vertical ? 'column' : 'row',
                gap: 8,
                justifyContent: 'center'
              }}
            >
              {!currentHold && (home || action!.to > 0) && (
                <ScoringButton
                  decision={!home}
                  secondaryLabel={home ? undefined : baseLabel}
                  label={!home && stationary ? 'Safe from Pickoff' : 'Safe'}
                  color={theme.scoringSafeColor}
                  disabled={error != null}
                  onPress={() => {
                    dispatch(
                      home
                        ? { type: 'HOME', decision: 'safe' }
                        : { type: 'RUNNER_DECIDE', decision: 'safe' }
                    )
                  }}
                />
              )}
              <ScoringButton
                decision={!home}
                secondaryLabel={home ? undefined : baseLabel}
                label="Out"
                color={theme.scoringOutColor}
                onPress={() => {
                  dispatch(
                    home
                      ? { type: 'HOME', decision: 'out' }
                      : { type: 'RUNNER_DECIDE', decision: 'out' }
                  )
                }}
              />
              {home && homeBackProposal(state.session) != null && (
                <ScoringButton
                  label="Back"
                  onPress={() => {
                    dispatch({ type: 'HOME', decision: 'back' })
                  }}
                />
              )}
            </View>
            <ScoringError message={error} gap={home ? 0 : 6} />
          </>
        )
      }
    ]
  }
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', inset: 0 }}>
      <FieldMotions views={open ? boxes() : []} />
    </View>
  )
}
