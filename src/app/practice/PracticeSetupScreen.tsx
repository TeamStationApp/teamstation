import React, { useState } from 'react'
import { Text, View } from 'react-native'

import {
  asHomeLists,
  type HomeLists,
  type TeamStationClient
} from '../../common/api'
import { ListCard, ListRow, Screen, SectionHeader } from '../components'
import { Expanding } from '../components/Expanding'
import { FadingButton } from '../components/FadingButton'
import { useKeyboardControllerHeld } from '../components/keyboardControllerOwner'
import { StateCrossFade } from '../components/StateCrossFade'
import { useLastDefined } from '../components/stateMotion'
import { useTitleHandoff } from '../components/useTitleHandoff'
import { lstrings } from '../locales/strings'
import { HOME_LISTS } from '../sync/documentKeys'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { PLACEHOLDER_AWAY, PLACEHOLDER_HOME } from './placeholderTeams'
import type { PracticeTeam } from './practiceGame'
import {
  type MemberTeam,
  type MemberTeams,
  PracticeTeamScene
} from './PracticeTeamScene'

/**
 * What a visit to Practice Scoring has chosen and read. The app holds it, so
 * it outlives the screen while a game is on, and clears it to `{}` when the
 * person leaves for Home.
 */
export interface PracticeSetup {
  home?: PracticeTeam
  away?: PracticeTeam
  /** The person's teams, read once a visit; absent until a search opens. */
  teams?: MemberTeams & {
    /** Which read this is, so an answer to an earlier visit's is dropped. */
    read: object
  }
}

type SetSetup = React.Dispatch<React.SetStateAction<PracticeSetup>>

type Side = 'home' | 'away'

const memberTeams = (lists: HomeLists): MemberTeam[] =>
  lists.teams.filter((team): team is MemberTeam => team.source === 'member')

/**
 * Reads the person's teams into the setup: what the phone last stored first,
 * then the server's answer. It is Home's whole feed, so a visit asks for it
 * once, and again only on Retry.
 */
function readTeams(client: TeamStationClient, onChange: SetSetup): void {
  const read = {}
  const settle = (next: MemberTeams): void => {
    onChange(was =>
      was.teams?.read !== read || was.teams.status !== 'loading'
        ? was
        : { ...was, teams: { ...was.teams, ...next } }
    )
  }
  onChange(was => ({
    ...was,
    teams: { read, status: 'loading', list: was.teams?.list }
  }))
  client.cached(HOME_LISTS, asHomeLists).then(
    stored => {
      const list = stored == null ? [] : memberTeams(stored)
      // A copy with no team says nothing yet: he may have joined one since.
      if (list.length > 0) settle({ status: 'loading', list })
    },
    () => undefined
  )
  client.home().then(
    lists => {
      settle({ status: 'ready', list: memberTeams(lists) })
    },
    () => {
      settle({ status: 'failed' })
    }
  )
}

/**
 * Practice Scoring's first screen: a home and an away team, each one of the
 * person's own or a placeholder built into the app, and Start.
 */
export function PracticeSetupScreen({
  client,
  setup,
  onChange,
  onStart
}: {
  client: TeamStationClient
  setup: PracticeSetup
  onChange: SetSetup
  /** Both sides are chosen: start a game between them. */
  onStart: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const handoff = useTitleHandoff(lstrings.practice_title)
  /** The side whose search is open. */
  const [side, setSide] = useState<Side>()
  const [opening, setOpening] = useState(0)
  // Kept while the search slides away.
  const searched = useLastDefined(side)
  // On Android the search's field rides the keyboard only if the keyboard
  // controller is on before its modal shows.
  const held = useKeyboardControllerHeld()
  const { home, away } = setup
  const ready = home != null && away != null

  const search = (next: Side): void => {
    if (setup.teams == null) readTeams(client, onChange)
    setOpening(count => count + 1)
    setSide(next)
  }
  const teamRow = (of: Side, empty: string): React.ReactElement => {
    const team = setup[of]
    const open = (): void => {
      search(of)
    }
    return (
      <ListCard testID={`practice-${of}`}>
        <Expanding open resize wraps>
          <StateCrossFade id={team?.id ?? ''}>
            {team == null ? (
              <ListRow
                title={empty}
                titleNumberOfLines={0}
                emblemIcon="groups"
                onPress={open}
              />
            ) : (
              <ListRow
                title={team.name}
                subtitle={
                  team.affiliations === '' ? undefined : team.affiliations
                }
                subtitleNumberOfLines={2}
                group={{
                  kind: 'team',
                  id: team.id,
                  name: team.name,
                  uri: team.logoUrl
                }}
                onPress={open}
              />
            )}
          </StateCrossFade>
        </Expanding>
      </ListCard>
    )
  }

  return (
    <>
      <Screen onScroll={handoff.handleScroll}>
        <View ref={handoff.ref} collapsable={false}>
          <Text style={styles.title} accessibilityRole="header">
            {lstrings.practice_title}
          </Text>
        </View>
        <View style={styles.section}>
          <SectionHeader title={lstrings.practice_home_header} />
          {teamRow('home', lstrings.practice_home_empty)}
        </View>
        <View style={styles.section}>
          <SectionHeader title={lstrings.practice_away_header} />
          {teamRow('away', lstrings.practice_away_empty)}
        </View>
        <ListCard testID="practice-placeholders">
          <StateCrossFade id={ready ? 'muted' : 'on'}>
            <ListRow
              title={lstrings.practice_placeholders}
              titleNumberOfLines={0}
              subtitle={lstrings.practice_placeholders_hint}
              subtitleNumberOfLines={0}
              emblemIcon="groups"
              chevron={false}
              muted={ready}
              disabled={ready}
              onPress={() => {
                onChange(was => ({
                  ...was,
                  home: was.home ?? PLACEHOLDER_HOME,
                  away: was.away ?? PLACEHOLDER_AWAY
                }))
              }}
            />
          </StateCrossFade>
        </ListCard>
        <View style={styles.start}>
          <FadingButton
            label={lstrings.practice_start}
            enabled={ready}
            color={theme.scoreActionColor}
            onPress={onStart}
          />
        </View>
      </Screen>
      {held && searched != null && setup.teams != null && (
        <PracticeTeamScene
          client={client}
          title={
            searched === 'home'
              ? lstrings.practice_home_header
              : lstrings.practice_away_header
          }
          visible={side != null}
          opening={opening}
          teams={setup.teams}
          otherId={(searched === 'home' ? away : home)?.id}
          onRetry={() => {
            readTeams(client, onChange)
          }}
          onPick={team => {
            onChange(was => ({ ...was, [searched]: team }))
            setSide(undefined)
          }}
          onClose={() => {
            setSide(undefined)
          }}
        />
      )}
    </>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  title: {
    fontSize: theme.rem(1.5),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  section: { gap: theme.rem(theme.spaceMdRem) },
  start: { alignItems: 'center' }
}))
