import React from 'react'

import {
  type DecisionContent,
  DecisionOption,
  ScoringDecisionSheet
} from './ScoringDecisionSheet'
import type { ScoringEvent, ScoringState } from './scoringTypes'

/** Asks which of the fielders who handled the ball committed the error. */
export function ErrorCreditSheet({
  state,
  dispatch
}: {
  state: ScoringState
  dispatch: (event: ScoringEvent) => void
}): React.ReactElement {
  return <ScoringDecisionSheet content={errorCredit(state, dispatch)} />
}

function errorCredit(
  state: ScoringState,
  dispatch: (event: ScoringEvent) => void
): DecisionContent | null {
  if (state.phase !== 'errorCredit') return null
  const ids = [
    ...new Set(state.runnerAction?.defensiveRoute?.map(hop => hop.id))
  ]
  return {
    key: 'errorCredit',
    title: 'Who committed the error?',
    onClose: () => {
      dispatch({ type: 'ERROR_CANCEL' })
    },
    children: ids.map(id => {
      // A stand-in at an empty position is named by the position.
      const player =
        typeof id === 'number' ? state.session.gameData.players[id] : null
      const label =
        player == null
          ? String(id)
          : [player.jersey, player.fullName].filter(Boolean).join(' ')
      return (
        <DecisionOption
          key={id}
          label={`Error by ${label}`}
          text={label}
          onPress={() => {
            dispatch({ type: 'ERROR_CREDIT', id, generation: state.generation })
          }}
        />
      )
    })
  }
}
