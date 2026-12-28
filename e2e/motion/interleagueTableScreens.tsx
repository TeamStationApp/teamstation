import React, { useState } from 'react'
import { AppRegistry, View } from 'react-native'

import { Moved, MoveScope } from '../../src/app/components/Moved'
import { MovedReveal } from '../../src/app/components/MovedReveal'
import { Screen } from '../../src/app/components/Screen'
import { SectionHeader } from '../../src/app/components/SectionHeader'
import { WarningLines } from '../../src/app/components/WarningLines'
import {
  InterleagueGamesTable,
  interleagueGroups,
  type InterleagueLeague,
  leagueLines,
  useInterleagueView
} from '../../src/app/screens/InterleagueGamesTable'
import { ThemeProvider } from '../../src/app/theme/ThemeContext'
import type {
  CrossGroup,
  SetupDivision
} from '../../src/common/divisionScheduling'

/**
 * The page `interleagueTable.ts` checks: step 6's own table over invented
 * leagues and groups, between two headings, as the Auto-Scheduler draws it.
 * `window.setRun` changes what is in the run: groups and leagues, by name.
 */
declare global {
  interface Window {
    setRun: (run: Run) => void
  }
}

export interface Run {
  leagues: LeagueName[]
  groups: GroupName[]
  /** Whether Westside has a second division in the Majors. */
  second?: boolean
  /** Whether a block stands above the step, as steps 1 to 5 do. */
  above?: boolean
  /** Whether Westside asks for more interleague games than the others have. */
  asks?: boolean
  /** The lines of the card under the step, as the early warnings' are. */
  early?: string[]
}
type LeagueName = 'Westside' | 'Eastside' | 'Northside'
type GroupName = 'Majors' | 'Minors'

const GAP = 16
const ABOVE = { height: 220, backgroundColor: '#CBD5E1' }
const division = (
  id: string,
  name: string,
  participants: number
): SetupDivision => ({
  id,
  name,
  year: 2027,
  timezone: 'UTC',
  participants,
  teams: [],
  saved: true,
  settings: {
    fieldSize: '46/60',
    gameMinutes: 120,
    bufferMinutes: 15,
    regularGames: 12,
    exhibitionGames: 0,
    doubleheaders: 'never',
    startsOn: '2027-03-01',
    endsOn: '2027-05-31',
    blackouts: [],
    windows: []
  }
})

const leagueOf = (name: LeagueName): InterleagueLeague => ({
  id: name,
  name,
  imageUrl: null,
  failed: false,
  divisions: [
    division(`${name}-Majors`, 'Majors', 6),
    division(`${name}-Majors-2`, 'Majors B', 4),
    division(`${name}-Minors`, 'Minors', 6)
  ]
})

function groupOf(name: GroupName, { leagues, second, asks }: Run): CrossGroup {
  const divisionIds = leagues.map(league => `${league}-${name}`)
  if (name === 'Majors' && second === true)
    divisionIds.push('Westside-Majors-2')
  return {
    id: name,
    name,
    tint: name === 'Majors' ? '#1D4ED8' : '#B91C1C',
    divisionIds,
    interleagueGames: Object.fromEntries(
      divisionIds.map((id, n) => [id, asks === true && n === 0 ? 10 : 2])
    ),
    exhibition: false
  }
}

const query = new URLSearchParams(window.location.search)

function Page(): React.ReactElement {
  const [run, setRun] = useState<Run>(
    () => JSON.parse(query.get('run') ?? '{"leagues":[],"groups":[]}') as Run
  )
  window.setRun = setRun
  const leagues = run.leagues.map(leagueOf)
  const groups = interleagueGroups(
    run.groups.map(name => groupOf(name, run)),
    leagues
  )
  const { view, leave, forget } = useInterleagueView()
  const balance = view(groups)
  return (
    <Screen>
      <MoveScope
        arrangement={[
          run.above,
          run.early?.join(' '),
          ...groups.map(({ id }) => id),
          leagueLines(leagues, groups).join(' '),
          balance.messages.map(({ text }) => text).join(' ')
        ].join(' ')}
      >
        <MovedReveal shown={run.above === true}>
          <View testID="above" style={ABOVE} />
        </MovedReveal>
        <InterleagueGamesTable
          heading={
            <Moved>
              <SectionHeader title="Interleague games" />
            </Moved>
          }
          leagues={leagues}
          groups={groups}
          view={balance}
          emptyNote="Group divisions in step 4."
          gap={GAP}
          columnStyle={null}
          tableStyle={null}
          onGames={() => undefined}
          onInterleague={() => undefined}
          onLeave={leave}
          onForget={forget}
        />
        <Moved>
          <SectionHeader title="The next step" />
        </Moved>
        <WarningLines
          testID="early-warnings"
          gap={GAP}
          lines={(run.early ?? []).map(text => ({ key: text, text }))}
        />
      </MoveScope>
    </Screen>
  )
}

AppRegistry.registerComponent('screens', () => () => (
  <ThemeProvider>
    <Page />
  </ThemeProvider>
))
AppRegistry.runApplication('screens', {
  // On the web the root is the element itself, which the types don't say.
  rootTag: document.getElementById('root')
} as unknown as Parameters<typeof AppRegistry.runApplication>[1])
