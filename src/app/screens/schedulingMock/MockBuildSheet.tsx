/**
 * UI MOCKUP ONLY: the build window, the real `ScheduleBuildModal`, played
 * from a script: each named pass, then the time limit's question.
 */
import React, { useEffect, useReducer, useState } from 'react'

import {
  ScheduleBuildModal,
  type ScheduleBuildState
} from '../../components/ScheduleBuildModal'
import { logReducer, startLog } from '../../scheduling/buildLog'

const SCRIPT: Array<[number, string]> = [
  [400, 'Reading the leagues’ fields, divisions and games'],
  [1400, 'Placing games…'],
  [3600, 'Games placed'],
  [3800, 'Booking over other leagues’ time…'],
  [5200, 'Booked over other leagues’ time'],
  [5400, 'Applying field priorities…']
]

export function MockBuildSheet({
  leagues,
  groups,
  onClose
}: {
  leagues: number
  groups: number
  onClose: () => void
}): React.ReactElement {
  const [started] = useState(() => Date.now())
  const [log, dispatch] = useReducer(logReducer, started, startLog)
  const [state, setState] = useState<ScheduleBuildState>({ kind: 'building' })
  useEffect(() => {
    const timers = [
      setTimeout(() => {
        dispatch({
          type: 'note',
          text: `${leagues} ${leagues === 1 ? 'league' : 'leagues'}, ${groups} division ${groups === 1 ? 'group' : 'groups'}`,
          at: Date.now()
        })
      }, 100),
      ...SCRIPT.map(([after, text]) =>
        setTimeout(() => {
          dispatch({ type: 'note', text, at: Date.now() })
        }, after)
      ),
      setTimeout(() => {
        dispatch({ type: 'pause', at: Date.now() })
        setState({ kind: 'limit', solvedMs: 6000, bestGames: 412, boundGames: 420 })
      }, 6400)
    ]
    return () => {
      timers.forEach(clearTimeout)
    }
  }, [leagues, groups])
  return (
    <ScheduleBuildModal
      state={state}
      log={log}
      onCancel={onClose}
      onClose={onClose}
      onContinue={() => {
        dispatch({ type: 'resume', at: Date.now() })
        setState({ kind: 'building' })
        setTimeout(() => {
          dispatch({ type: 'note', text: 'Field priorities applied', at: Date.now() })
        }, 1200)
        setTimeout(onClose, 2400)
      }}
      onUse={onClose}
    />
  )
}
