import React, { useState } from 'react'
import { Text, View } from 'react-native'

import type {
  GameDetail,
  SaveLineupsBody,
  TeamStationClient
} from '../../common/api'
import { openSidesOf } from '../../common/openSides'
import type { Side } from '../../common/scoring/state'
import { usePhoneOffline } from '../sync/useOffline'
import { useTheme } from '../theme/ThemeContext'
import { ScoringButton, ScoringError } from './ScoringSheet'

/** What the gate stands in front of: the scoring screen, or Coach Game. */
export type OpenSidePurpose = 'score' | 'lineup'

export const ONE_SIDE_TBD = 'The opponent is TBD'
export const BOTH_SIDES_TBD = 'Both teams are TBD'
export const CHOOSE_TEAM = 'Choose team'
export const SCORE_AGAINST_TBD = 'Score against TBD'
export const LINEUP_AGAINST_TBD = 'Set lineup against TBD'
export const OPEN_SIDE_CANCEL = 'Cancel'
export const OPEN_SIDE_OFFLINE =
  'Go online to start scoring a game whose team is TBD.'

/** What the gate says, for the scoring screen and for a coach's lineup. */
export const OPEN_SIDE_TEXT: Record<OpenSidePurpose, string> = {
  score:
    'Choose the team in Game Settings before you score. Scoring now plays this game against a placeholder team named TBD, and the team cannot be chosen after that.',
  lineup:
    'Choose the team in Game Settings before you set a lineup. Saving a lineup now plays this game against a placeholder team named TBD, and the team cannot be chosen after that.'
}

export interface OpenSideGateProps {
  client: TeamStationClient
  /** The game read, one of whose sides is open. */
  game: GameDetail
  purpose: OpenSidePurpose
  /**
   * The lineup the first scoring write saves, on the lineups digest the gate
   * read: by default the first open side's, empty, which is all its new
   * placeholder team (no roster) can field. A coach who does not score may
   * save only his own team's, and the server takes that only with every
   * available player of it, so Coach Game gives the lineup its editor would
   * first save (`firstLineupBody`).
   */
  lineup?: (base: string) => Promise<SaveLineupsBody>
  /** Opens Game Settings for the game; without it, no Choose team. */
  onChooseTeam?: () => void
  /** The game's open sides were filled: open it again. */
  onFilled: () => void
  onCancel: () => void
}

/**
 * Stands in front of scoring, or a coach's lineup, of a game whose side is
 * open (TBD). Its write, a lineup of one side, is the first scoring write,
 * which gives every open side a placeholder team named TBD; the game is
 * then read again, so its stored copy has the filled sides, and opened
 * again. A refused write fills nothing: the game stays open.
 */
export function OpenSideGate(props: OpenSideGateProps): React.ReactElement {
  const { client, game, purpose } = props
  const theme = useTheme()
  const offline = usePhoneOffline(client)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const open = openSidesOf(game)
  const fill = async (): Promise<void> => {
    // The game as the server holds it now, not the copy this screen opened,
    // which may be stale: another phone may have filled it, or Game Settings
    // named its team, since. Then there is nothing to fill, and a lineup
    // saved on a fresh digest would replace the one set there: open it.
    const now = await client.game(game.id)
    const side: Side | undefined = openSidesOf(now)[0]
    if (side == null) return
    const read = await client.gameLineups(game.id)
    await client.saveLineups(
      game.id,
      props.lineup != null
        ? await props.lineup(read.digest)
        : {
            side,
            base: read.digest,
            players: [],
            battingOrder: [],
            defense: {}
          }
    )
    // The filled sides, stored where the screen reads the game from.
    await client.game(game.id)
  }
  const text = {
    color: theme.primaryTextColor,
    fontFamily: theme.regularTextFont,
    textAlign: 'center' as const
  }
  return (
    <View
      testID="openSideGate"
      style={{
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        padding: 24,
        gap: 12
      }}
    >
      <Text
        accessibilityRole="header"
        style={{ ...text, fontFamily: theme.boldTextFont, fontSize: 20 }}
      >
        {open.length > 1 ? BOTH_SIDES_TBD : ONE_SIDE_TBD}
      </Text>
      <Text style={text}>{OPEN_SIDE_TEXT[purpose]}</Text>
      <ScoringError message={problem} />
      {offline && <Text style={text}>{OPEN_SIDE_OFFLINE}</Text>}
      {props.onChooseTeam != null && (
        <ScoringButton
          label={CHOOSE_TEAM}
          disabled={busy}
          onPress={props.onChooseTeam}
        />
      )}
      <ScoringButton
        label={purpose === 'score' ? SCORE_AGAINST_TBD : LINEUP_AGAINST_TBD}
        disabled={busy || offline}
        onPress={() => {
          if (busy) return
          setBusy(true)
          setProblem(undefined)
          fill()
            .then(() => {
              props.onFilled()
            })
            .catch((caught: unknown) => {
              setProblem(
                caught instanceof Error && caught.message !== ''
                  ? caught.message
                  : 'That did not work. Retry.'
              )
            })
            .finally(() => {
              setBusy(false)
            })
        }}
      />
      <ScoringButton
        label={OPEN_SIDE_CANCEL}
        disabled={busy}
        onPress={props.onCancel}
      />
    </View>
  )
}
