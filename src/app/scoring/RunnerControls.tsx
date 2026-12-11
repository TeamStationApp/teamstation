import React from 'react'
import { Pressable, Text, View } from 'react-native'

import { hasEligiblePitch, homeBackProposal } from '../../common/scoring/rules'
import { CancelAction } from '../components/CancelAction'
import type { BaseProjection } from '../field/fieldTypes'
import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import { ScoringDecisionSheet } from './EndGameConfirmation'
import { chainBackError, chainDropError, chainOutError } from './runnerChain'
import { choiceDecisionFrame, homeDecisionFrame } from './runnerControlLayout'
import {
  hasCurrentRunnerPitch,
  runnerDecisionError,
  runnerReasons
} from './scoringFlow'
import { fielderName } from './scoringSelectors'
import { ScoringButton, ScoringError } from './ScoringSheet'
import { useScoringSheetTheme } from './scoringSheetTheme'
import type { ScoringEvent, ScoringState } from './scoringTypes'
export function RunnerControls({
  state,
  anchor,
  projection,
  dispatch
}: {
  state: ScoringState
  anchor: { x: number; y: number } | null
  projection?: BaseProjection
  dispatch: (event: ScoringEvent) => void
}): React.ReactElement | null {
  const theme = useTheme()
  const pickerTheme = useScoringSheetTheme()
  const action = state.runnerAction
  const choice = state.pendingPlay?.fieldersChoice
  if (state.phase === 'fieldersChoice' && choice?.choosingPutout != null) {
    const runner = state.session.gameData.players[choice.choosingPutout]
    const first = Math.max(0, ...choice.runners.map(move => move.putout ?? 0))
    return (
      <ScoringDecisionSheet
        fullScreen
        title={`Who put out ${runner.fullName}?`}
        onClose={() => {
          dispatch({ type: 'CHOICE_CANCEL', generation: state.generation })
        }}
      >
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
                borderBottomColor: pickerTheme.defaultBorderColor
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
                  color: pickerTheme.primaryTextColor,
                  fontFamily: pickerTheme.semiBoldTextFont
                }}
              >
                {name}
              </Text>
              <Text
                style={{
                  color: pickerTheme.secondaryTextColor,
                  fontFamily: pickerTheme.regularTextFont
                }}
              >
                {index === 0 ? 'Fielded the ball' : `Catch ${index}`}
              </Text>
            </Pressable>
          )
        })}
      </ScoringDecisionSheet>
    )
  }
  const choiceRunners =
    state.pendingPlay?.fieldersChoice?.runners.filter(
      move => move.decision == null
    ) ?? []
  if (state.phase === 'fieldersChoice')
    return projection == null ? null : (
      <View pointerEvents="box-none" style={{ position: 'absolute', inset: 0 }}>
        {choiceRunners.map((move, index) => {
          const name = state.session.gameData.players[move.playerId].fullName
          const slot = choiceRunners
            .slice(0, index)
            .filter(other => other.to % 4 === move.to % 4).length
          const count = choiceRunners.filter(
            other => other.to % 4 === move.to % 4
          ).length
          const horizontal =
            move.to % 4 === 2 || (move.to % 4 === 0 && count > 1)
          return (
            <View
              key={move.playerId}
              accessibilityLabel={`Fielder's choice decision for ${name}`}
              style={{
                ...choiceDecisionFrame(projection, move.to, slot, count),
                flexDirection: horizontal ? 'row' : 'column',
                gap: 8
              }}
            >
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
            </View>
          )
        })}
      </View>
    )
  if (state.phase === 'chainDecision') {
    // Every pushed runner still to answer, each beside the base he was
    // pushed to, all at once.
    const waiting =
      state.runnerChain?.pushed.filter(runner => runner.decision == null) ?? []
    return projection == null ? null : (
      <View pointerEvents="box-none" style={{ position: 'absolute', inset: 0 }}>
        {waiting.map(runner => {
          const name = state.session.gameData.players[runner.playerId].fullName
          const horizontal = runner.to % 4 === 2
          const backError = chainBackError(state, runner.playerId)
          // The ground relay already advanced this runner. Safe keeps that call.
          const safeError =
            state.runnerChain?.dragged == null
              ? undefined
              : chainDropError(state, runner.playerId, runner.to)
          const outError = chainOutError(state, runner.playerId)
          return (
            <View
              key={runner.playerId}
              accessibilityLabel={`Pushed runner decision for ${name}`}
              style={{
                ...choiceDecisionFrame(projection, runner.to, 0, 1, 3),
                flexDirection: horizontal ? 'row' : 'column',
                gap: 8
              }}
            >
              {(['safe', 'out', 'back'] as const).map(decision => (
                <View
                  key={decision}
                  style={horizontal ? { flex: 1 } : undefined}
                >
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
            </View>
          )
        })}
      </View>
    )
  }
  if (state.phase === 'runnerErrorReuse')
    return (
      <ScoringDecisionSheet
        title="Was this the same error?"
        onClose={() => {
          dispatch({ type: 'RUNNER_CANCEL' })
        }}
      >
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
      </ScoringDecisionSheet>
    )
  if (state.phase === 'runnerError' || state.phase === 'runnerPitchType')
    return (
      <View style={{ position: 'absolute', bottom: 130, alignSelf: 'center' }}>
        <CancelAction
          accessibilityLabel="Cancel"
          onPress={() => {
            dispatch({ type: 'RUNNER_CANCEL' })
          }}
        />
      </View>
    )
  if (state.phase === 'runnerPitch' && action?.reason === 'Passed Ball')
    return (
      <ScoringDecisionSheet
        title="Was the passed ball the previous pitch?"
        onClose={() => {
          dispatch({ type: 'RUNNER_CANCEL' })
        }}
      >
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
        {state.session.pending != null && (
          <ScoringError message="Finish the current play before adding another pitch." />
        )}
      </ScoringDecisionSheet>
    )
  if (state.phase === 'runnerPitch')
    return (
      <ScoringDecisionSheet
        title={action!.reason!}
        onClose={() => {
          dispatch({ type: 'RUNNER_CANCEL' })
        }}
      >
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
        {!hasEligiblePitch(state.session) && (
          <ScoringError message="No previous ball or strike is available." />
        )}
        {state.session.pending != null && (
          <ScoringError message="Finish the current play before adding another pitch." />
        )}
      </ScoringDecisionSheet>
    )
  if (state.phase === 'runnerReason')
    return (
      <ScoringDecisionSheet
        title={action?.decision === 'safe' ? 'Runner advance' : 'Runner out'}
        onClose={() => {
          dispatch({ type: 'RUNNER_CANCEL' })
        }}
      >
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
      </ScoringDecisionSheet>
    )
  const home = state.phase === 'homeDecision'
  if (!home && (state.phase !== 'runnerDecision' || action == null)) return null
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
    home && homeBackProposal(state.session) != null ? 254 : vertical ? 204 : 138
  const position = home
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
          width,
          gap: 6,
          padding: 8,
          borderRadius: 8,
          backgroundColor: theme.backgroundColor
        }
  return (
    <View
      accessibilityLabel={`${home ? 'Home plate' : 'Runner'} decision for ${state.session.gameData.players[id].fullName}`}
      style={
        home
          ? (position ?? {
              position: 'absolute',
              bottom: 130,
              alignSelf: 'center'
            })
          : (position ?? {
              position: 'absolute',
              bottom: 130,
              alignSelf: 'center',
              gap: 6,
              padding: 10,
              backgroundColor: theme.backgroundColor,
              borderRadius: 8
            })
      }
    >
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
      <ScoringError message={error} />
    </View>
  )
}
