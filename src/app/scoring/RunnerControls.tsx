import React, { useMemo, useRef } from 'react'
import { Text, View, type ViewStyle } from 'react-native'

import { hasEligiblePitch, homeBackProposal } from '../../common/scoring/rules'
import { CancelAction } from '../components/CancelAction'
import { type GrowOrigin, GrowPresence } from '../components/GrowPresence'
import { useLeaving } from '../components/Reveal'
import type { BaseProjection } from '../field/fieldTypes'
import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'
import type { Theme } from '../theme/types'
import { chainBackError, chainDropError, chainOutError } from './runnerChain'
import {
  choiceDecisionFrame,
  type DecisionFrame,
  homeDecisionFrame
} from './runnerControlLayout'
import {
  type DecisionContent,
  DecisionOption,
  ScoringDecisionSheet
} from './ScoringDecisionSheet'
import {
  hasCurrentRunnerPitch,
  runnerDecisionError,
  runnerReasons
} from './scoringFlow'
import { fielderName } from './scoringSelectors'
import { ScoringButton, ScoringError } from './ScoringSheet'
import type { ScoringEvent, ScoringState } from './scoringTypes'

interface RunnerControlsProps {
  state: ScoringState
  anchor: { x: number; y: number } | null
  projection?: BaseProjection
  dispatch: (event: ScoringEvent) => void
  /** Off while a menu, a sheet or a picture takes over: what asks goes, and comes back after. */
  active: boolean
}

/** One pop-up on the field: a runner's buttons, or the floating Cancel. */
interface PopUp {
  key: string
  /** The point it grows from: its runner's base. */
  origin: GrowOrigin
  label?: string
  frame: ViewStyle
  look?: ViewStyle
  content: React.ReactNode
}
const NO_POP_UPS: PopUp[] = []
const FLOATING: ViewStyle = {
  position: 'absolute',
  bottom: 130,
  alignSelf: 'center'
}
const popUpKey = (popUp: PopUp): string => popUp.key

/**
 * What the scorer decides about a runner: on the field, Safe, Out and Back
 * beside him; and, in a sheet over it, why he moved and who put him out.
 * While a sheet asks, the pop-ups it takes over from shrink back to their
 * bases, and grow again once it is answered or left. A pop-up on its way out
 * takes no taps and chooses nothing.
 */
export function RunnerControls({
  state,
  anchor,
  projection,
  dispatch,
  active
}: RunnerControlsProps): React.ReactElement {
  const theme = useTheme()
  const latest = useRef(dispatch)
  latest.current = dispatch
  const asked = useRef(NO_POP_UPS)
  const popUps = useMemo(() => {
    const made: PopUp[] = active
      ? popUpsOf(state, anchor, projection, theme, event => {
          // Not from one drawn leaving, which has been answered or put away.
          if (asked.current === made) latest.current(event)
        })
      : NO_POP_UPS
    return made
  }, [active, state, anchor, projection, theme])
  asked.current = popUps
  const { entries, gone } = useLeaving(popUps, popUpKey)
  return (
    <>
      {entries.length > 0 && (
        <View
          pointerEvents="box-none"
          style={{ position: 'absolute', inset: 0 }}
        >
          {entries.map(({ key, item, shown }) => (
            <GrowPresence
              key={key}
              shown={shown}
              origin={item.origin}
              accessibilityLabel={item.label}
              style={item.frame}
              contentStyle={item.look}
              onGone={() => {
                gone(key)
              }}
            >
              {item.content}
            </GrowPresence>
          ))}
        </View>
      )}
      <ScoringDecisionSheet
        content={active ? runnerDecision(state, dispatch) : null}
      />
    </>
  )
}

/** The decision about a runner this phase asks in a sheet, if any. */
function runnerDecision(
  state: ScoringState,
  dispatch: (event: ScoringEvent) => void
): DecisionContent | null {
  const action = state.runnerAction
  const cancel = (): void => {
    dispatch({ type: 'RUNNER_CANCEL' })
  }
  const choice = state.pendingPlay?.fieldersChoice
  if (state.phase === 'fieldersChoice' && choice?.choosingPutout != null) {
    const runner = state.session.gameData.players[choice.choosingPutout]
    const first = Math.max(0, ...choice.runners.map(move => move.putout ?? 0))
    return {
      key: `putout:${runner.id}`,
      title: `Who put out ${runner.fullName}?`,
      onClose: () => {
        dispatch({ type: 'CHOICE_CANCEL', generation: state.generation })
      },
      children: choice.route.slice(first).map((hop, offset) => {
        const index = first + offset
        const name = fielderName(state.session, hop.id)
        return (
          <DecisionOption
            key={index}
            label={`Putout by ${name}, ${index === 0 ? 'fielded ball' : `catch ${index}`}`}
            text={name}
            detail={index === 0 ? 'Fielded the ball' : `Catch ${index}`}
            onPress={() => {
              dispatch({
                type: 'CHOICE_DECIDE',
                id: runner.id,
                decision: 'out',
                putout: index,
                generation: state.generation
              })
            }}
          />
        )
      })
    }
  }
  if (state.phase === 'runnerErrorReuse')
    return {
      key: 'errorReuse',
      title: 'Was this the same error?',
      onClose: cancel,
      children: (
        <>
          <DecisionOption
            label="Use previous error"
            onPress={() => {
              dispatch({ type: 'RUNNER_ERROR_REUSE', reuse: true })
            }}
          />
          <DecisionOption
            label="Record another error"
            onPress={() => {
              dispatch({ type: 'RUNNER_ERROR_REUSE', reuse: false })
            }}
          />
        </>
      )
    }
  if (state.phase === 'runnerPitch' && action?.reason === 'Passed Ball')
    return {
      key: 'passedBall',
      title: 'Was the passed ball the previous pitch?',
      onClose: cancel,
      children: (
        <>
          <DecisionOption
            label="YES"
            disabled={!hasCurrentRunnerPitch(state)}
            onPress={() => {
              dispatch({ type: 'RUNNER_PITCH', addBall: false })
            }}
          />
          <DecisionOption
            label="NO"
            disabled={state.session.pending != null}
            onPress={() => {
              dispatch({ type: 'RUNNER_PITCH_NEW' })
            }}
          />
          {state.session.pending != null && (
            <ScoringError message="Finish the current play before adding another pitch." />
          )}
        </>
      )
    }
  if (state.phase === 'runnerPitch')
    return {
      key: 'pitch',
      title: action!.reason!,
      onClose: cancel,
      children: (
        <>
          <DecisionOption
            label="Add a pitched ball to the count"
            disabled={state.session.pending != null}
            onPress={() => {
              dispatch({ type: 'RUNNER_PITCH', addBall: true })
            }}
          />
          <DecisionOption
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
        </>
      )
    }
  if (state.phase === 'runnerReason')
    return {
      key: `reason:${action?.decision ?? ''}`,
      title: action?.decision === 'safe' ? 'Runner advance' : 'Runner out',
      onClose: cancel,
      children: runnerReasons(state).map(reason => (
        <DecisionOption
          key={reason}
          label={reason}
          onPress={() => {
            dispatch({ type: 'RUNNER_REASON', reason })
          }}
        />
      ))
    }
  return null
}

/** The pop-ups the step the scorer is on puts beside its runners. */
function popUpsOf(
  state: ScoringState,
  anchor: { x: number; y: number } | null,
  projection: BaseProjection | undefined,
  theme: Theme,
  dispatch: (event: ScoringEvent) => void
): PopUp[] {
  const action = state.runnerAction
  if (state.phase === 'fieldersChoice') {
    const choice = state.pendingPlay?.fieldersChoice
    if (choice == null || choice.choosingPutout != null || projection == null)
      return NO_POP_UPS
    const waiting = choice.runners.filter(move => move.decision == null)
    return waiting.map((move, index) => {
      const name = state.session.gameData.players[move.playerId].fullName
      const together = waiting.filter(other => other.to % 4 === move.to % 4)
      const slot = waiting
        .slice(0, index)
        .filter(other => other.to % 4 === move.to % 4).length
      const count = together.length
      const horizontal = move.to % 4 === 2 || (move.to % 4 === 0 && count > 1)
      return buttonsPopUp({
        // A group whose place at home changes as another there is answered
        // shrinks away where it was and grows in its new place.
        key: `choice-${move.playerId}-${slot}-${count}`,
        label: `Fielder's choice decision for ${name}`,
        frame: choiceDecisionFrame(projection, move.to, slot, count),
        projection,
        to: move.to,
        horizontal,
        buttons: (['safe', 'out'] as const).map(decision => (
          <ScoringButton
            key={decision}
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
        ))
      })
    })
  }
  if (state.phase === 'chainDecision') {
    if (projection == null) return NO_POP_UPS
    // Every pushed runner still to answer, each beside the base he was
    // pushed to, all at once.
    const waiting =
      state.runnerChain?.pushed.filter(runner => runner.decision == null) ?? []
    // The runner pushed to second keeps his room once he is answered, so the
    // pop-ups still up stay where they are.
    const atSecond =
      state.runnerChain?.pushed.some(runner => runner.to % 4 === 2) === true
        ? 3
        : 2
    return waiting.map(runner => {
      const name = state.session.gameData.players[runner.playerId].fullName
      // The ground relay already advanced this runner. Safe keeps that call.
      const errors = {
        safe:
          state.runnerChain?.dragged == null
            ? undefined
            : chainDropError(state, runner.playerId, runner.to),
        out: chainOutError(state, runner.playerId),
        back: chainBackError(state, runner.playerId)
      }
      const texts = { safe: 'Safe', out: 'Out', back: lstrings.scoring_back }
      const colors = {
        safe: theme.scoringSafeColor,
        out: theme.scoringOutColor,
        back: undefined
      }
      return buttonsPopUp({
        key: `chain-${runner.playerId}`,
        label: `Pushed runner decision for ${name}`,
        frame: choiceDecisionFrame(projection, runner.to, 0, 1, 3, atSecond),
        projection,
        to: runner.to,
        horizontal: runner.to % 4 === 2,
        buttons: (['safe', 'out', 'back'] as const).map(decision => (
          <ScoringButton
            key={decision}
            label={`${texts[decision]} ${name}`}
            text={texts[decision]}
            hint={errors[decision]}
            disabled={errors[decision] != null}
            color={colors[decision]}
            onPress={() => {
              dispatch({
                type: 'CHAIN_DECIDE',
                id: runner.playerId,
                decision,
                generation: state.generation
              })
            }}
          />
        ))
      })
    })
  }
  if (state.phase === 'runnerError' || state.phase === 'runnerPitchType')
    // No control on the field opened it: it grows from its own centre.
    return [
      {
        key: 'cancel',
        origin: ['50%', '50%'],
        frame: FLOATING,
        content: (
          <CancelAction
            accessibilityLabel="Cancel"
            onPress={() => {
              dispatch({ type: 'RUNNER_CANCEL' })
            }}
          />
        )
      }
    ]
  const home = state.phase === 'homeDecision'
  if (!home && (state.phase !== 'runnerDecision' || action == null))
    return NO_POP_UPS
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
  const frame: DecisionFrame | undefined = home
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
  const { fullName } = state.session.gameData.players[id]
  return [
    {
      key: `${home ? 'home' : 'runner'}-${id}-${base}`,
      label: `${home ? 'Home plate' : 'Runner'} decision for ${fullName}`,
      frame: frame ?? FLOATING,
      origin:
        frame == null || point == null
          ? ['50%', '50%']
          : [point.x - frame.left, point.y - frame.top],
      look: home
        ? undefined
        : {
            gap: 6,
            padding: frame == null ? 10 : 8,
            borderRadius: 8,
            backgroundColor: theme.backgroundColor
          },
      content: (
        <>
          {!home && (
            <Text
              style={{
                color: theme.primaryTextColor,
                fontFamily: theme.regularTextFont,
                textAlign: 'center'
              }}
            >
              {fullName}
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
        </>
      )
    }
  ]
}

/** A runner's buttons, in a column or, over second and in a crowd, a row. */
function buttonsPopUp({
  key,
  label,
  frame,
  projection,
  to,
  horizontal,
  buttons
}: {
  key: string
  label: string
  frame: DecisionFrame
  projection: BaseProjection
  to: number
  horizontal: boolean
  buttons: React.ReactElement[]
}): PopUp {
  const base = projection.bases[to % 4]
  const flexDirection = horizontal ? 'row' : 'column'
  return {
    key,
    label,
    origin: [base.x - frame.left, base.y - frame.top],
    frame: { ...frame, flexDirection },
    look: { flexGrow: 1, flexDirection, gap: 8 },
    content: buttons.map(button => (
      <View key={button.key} style={horizontal ? { flex: 1 } : undefined}>
        {button}
      </View>
    ))
  }
}
