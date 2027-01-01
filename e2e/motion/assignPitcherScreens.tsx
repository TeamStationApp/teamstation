import React, { useState } from 'react'
import { AppRegistry } from 'react-native'

import { ModalPresenceProvider } from '../../src/app/components/modalPresence'
import { DefensiveRosterSheet } from '../../src/app/scoring/DefensiveRosterSheet'
import { RosterEditor } from '../../src/app/scoring/RosterEditor'
import { initialScoringState } from '../../src/app/scoring/scoringMachine'
import { ThemeProvider } from '../../src/app/theme/ThemeContext'
import { copyState, SELF_PITCH_ID } from '../../src/common/scoring/state'
import { gameFixture } from '../../src/test/gameFixture'
import { scoringSession } from '../../src/test/scoringSession'
import { softballGame } from '../../src/test/softballRules'

/**
 * The page `assignPitcher.ts` checks: the Assign pitcher sheet over an
 * invented softball game, offering the team at P as the scoring screen does,
 * or with `?screen=defense` the roster screen of a team that pitches to
 * itself. The page's own functions change what the sheet is handed.
 */
declare global {
  interface Window {
    sheet: {
      /** The game's rules let a team pitch to itself, or stop letting it. */
      offer: (offered: boolean) => void
      /** The game is being read again. */
      refresh: (busy: boolean) => void
    }
  }
}

const session = scoringSession(gameFixture)
session.gameData.rules = softballGame({ homeRunLimit: 1 })
// Somebody on the bench too, so both headings are drawn under the card.
session.liveData.boxscore.teams.home.defense.RF = null

const idle = (): void => undefined

const pitching = copyState(session)
pitching.liveData.boxscore.teams.home.defense.P = SELF_PITCH_ID
const pitchingState = initialScoringState(pitching)

function Defense(): React.ReactElement {
  return (
    <ThemeProvider>
      <ModalPresenceProvider>
        <RosterEditor
          state={pitchingState}
          audience="coach"
          fixedSide="home"
          renderBoxScore={() => null}
          onReload={idle}
          onClose={idle}
          onSave={idle}
        />
      </ModalPresenceProvider>
    </ThemeProvider>
  )
}

function Page(): React.ReactElement {
  const [offered, setOffered] = useState(true)
  const [chosen, setChosen] = useState(false)
  const [busy, setBusy] = useState(false)
  window.sheet = { offer: setOffered, refresh: setBusy }
  return (
    <ThemeProvider>
      <ModalPresenceProvider>
        <DefensiveRosterSheet
          session={session}
          side="home"
          position="P"
          onClose={idle}
          onChoose={idle}
          onRefresh={idle}
          onAddPlayer={async () => undefined}
          onAddPlaceholders={async () => undefined}
          busy={busy}
          selfPitch={
            offered
              ? {
                  chosen,
                  onChoose: () => {
                    setChosen(true)
                  }
                }
              : undefined
          }
        />
      </ModalPresenceProvider>
    </ThemeProvider>
  )
}
const defense = new URLSearchParams(location.search).get('screen') === 'defense'
AppRegistry.registerComponent('App', () => (defense ? Defense : Page))
AppRegistry.runApplication('App', {
  // On the web the root is the element itself, which the types don't say.
  rootTag: document.getElementById('root')
} as unknown as Parameters<typeof AppRegistry.runApplication>[1])
