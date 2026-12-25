import React, { createContext, useContext, useMemo, useState } from 'react'
import { Text, View } from 'react-native'

import { applyAction, endGameFiling } from '../../common/scoring/session'
import { copyGame, type GameState } from '../../common/scoring/state'
import { useTheme } from '../theme/ThemeContext'
import { ScoringButton, ScoringSheet, SheetTurns } from './ScoringSheet'

export function EndGameConfirmation({
  session,
  disabled,
  onConfirm
}: {
  session: GameState
  disabled: boolean
  onConfirm: () => void
}): React.ReactElement {
  const theme = useTheme()
  const { away, home } = session.gameData.teams
  // The score shown is the one End Game stores, whatever it files. A game
  // the engine would refuse to end keeps the score on the board.
  const runs = useMemo(() => {
    const ended = applyAction(
      copyGame(session),
      { type: 'gameFlow', kind: 'endGame' },
      { inPlace: true }
    )
    return (ended.problems.length === 0 ? ended.state : session).liveData
      .linescore.teams
  }, [session])
  const filing = endGameFiling(session)
  let detail: string | undefined
  if (filing.kind === 'batted')
    detail = 'The pitch in play is left out of the book.'
  if (filing.kind === 'begun')
    detail = 'The open at-bat is saved with its pitches.'
  if (filing.kind === 'partial')
    detail = `The play is saved as ${filing.result}. What is still undecided is left undecided.`
  const style = {
    color: theme.primaryTextColor,
    fontFamily: theme.regularTextFont
  }
  return (
    <View style={{ gap: 12 }}>
      <Text style={style}>
        End the game at {away.name} {runs.away.runs}, {home.name}{' '}
        {runs.home.runs}? Undo takes it back.
      </Text>
      {detail != null && <Text style={style}>{detail}</Text>}
      <ScoringButton
        label="Confirm End Game"
        disabled={disabled}
        onPress={onConfirm}
      />
    </View>
  )
}

/** Decision sheets reuse their presented modal, so Cancel returns to the same choice on iOS. */
export const EndGameContext = createContext<React.ReactElement | null>(null)

export function useDecisionEndGame(): {
  button: React.ReactElement | null
  confirmation: React.ReactElement | null
  handleCancel: () => void
} {
  const content = useContext(EndGameContext)
  const [asking, setAsking] = useState(false)
  return {
    button:
      content == null ? null : (
        <EndGameButton
          onPress={() => {
            setAsking(true)
          }}
        />
      ),
    confirmation: asking ? content : null,
    handleCancel: () => {
      setAsking(false)
    }
  }
}

/** What the decision sheet asks: its title, its answers and its Cancel. */
export interface ScoringDecision {
  /** One key per question, so the next one cross-fades. */
  id: string
  title: string
  fullScreen?: boolean
  content: React.ReactNode
  onClose: () => void
}

/**
 * The sheet a decision is asked in, which offers End Game under its answers.
 * It is one sheet for as long as something is asked: another question, End
 * Game and the question End Game is cancelled back to cross-fade in it. Only
 * a question that needs another frame gets a sheet of its own. With no
 * decision it slides out showing what it last showed.
 */
export function ScoringDecisionSheet({
  decision
}: {
  decision: ScoringDecision | null
}): React.ReactElement {
  return (
    <SheetTurns
      of={decision}
      keyOf={asked => (asked.fullScreen === true ? 'full' : 'docked')}
    >
      {(asked, visible) => <DecisionSheet decision={asked} visible={visible} />}
    </SheetTurns>
  )
}

function DecisionSheet({
  decision,
  visible
}: {
  decision: ScoringDecision
  visible: boolean
}): React.ReactElement {
  const content = useContext(EndGameContext)
  /** The question End Game was asked from: the next one drops it. */
  const [asking, setAsking] = useState<string>()
  if (asking != null && asking !== decision.id) setAsking(undefined)
  const ending = asking === decision.id && content != null
  return (
    <ScoringSheet
      visible={visible}
      fullScreen={decision.fullScreen}
      title={ending ? 'End Game' : decision.title}
      contentId={ending ? 'endGame' : decision.id}
      onClose={() => {
        if (ending) setAsking(undefined)
        else decision.onClose()
      }}
    >
      {ending ? (
        content
      ) : (
        <>
          {decision.content}
          {content != null && (
            <EndGameButton
              onPress={() => {
                setAsking(decision.id)
              }}
            />
          )}
        </>
      )}
    </ScoringSheet>
  )
}

function EndGameButton({
  onPress
}: {
  onPress: () => void
}): React.ReactElement {
  return <ScoringButton row label="End Game" onPress={onPress} />
}
