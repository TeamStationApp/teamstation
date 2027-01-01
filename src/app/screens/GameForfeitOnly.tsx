import React, { useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import type { GameDetail, TeamStationClient } from '../../common/api'
import { eventHeroLines } from '../../common/eventTime'
import type { GameForfeit } from '../../common/officialResult'
import { Button, Card } from '../components'
import { Badge } from '../components/Badge'
import { InPlaceFade } from '../components/InPlaceFade'
import { ListRow } from '../components/ListRow'
import { Reveal } from '../components/Reveal'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { gameStatusLine } from './format'
import { afterForfeit, GameForfeitCard } from './GameForfeitCard'

/**
 * Game Settings for somebody who may forfeit the game and change nothing
 * else in it: its teams, how it stands and the Forfeit section. The game's
 * notes, address and arrival time are not theirs to see, so none is named
 * here, not even as missing.
 */
export function GameForfeitOnly({
  client,
  gameId,
  game: loadedGame,
  read: loadedRead,
  onBack
}: {
  client: TeamStationClient
  gameId: string
  /** Both as they loaded; read again here after a forfeit and its undo. */
  game: GameDetail
  read: GameForfeit
  onBack: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(PAGE_GAP_REM)
  const [game, setGame] = useState(loadedGame)
  const [read, setRead] = useState(loadedRead)
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const begin = useLatestRequest()
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const refresh = async (): Promise<void> => {
    const current = begin()
    setReading(true)
    try {
      const [nextGame, nextRead] = await Promise.all([
        client.game(gameId),
        client.gameForfeit(gameId)
      ])
      if (!current() || !mounted.current) return
      setGame(nextGame)
      setRead(nextRead)
      setError('')
    } catch (caught) {
      if (current() && mounted.current)
        setError(
          caught instanceof Error
            ? caught.message
            : lstrings.game_settings_not_loaded
        )
    } finally {
      if (current() && mounted.current) setReading(false)
    }
  }
  const home = {
    id: game.homeTeamId,
    name: game.homeTeamName,
    imageUrl: game.homeLogoUrl ?? null
  }
  const away = {
    id: game.awayTeamId,
    name: game.awayTeamName,
    imageUrl: game.awayLogoUrl ?? null
  }
  const status =
    game.status === 'scheduled'
      ? ''
      : game.status === 'cancelled'
        ? lstrings.forfeit_only_canceled
        : gameStatusLine(game)
  // Going, the status is drawn as it last was.
  const said = useRef(status)
  if (status !== '') said.current = status
  return (
    <View style={{ gap }}>
      <Card flush>
        {[home, away].map((team, index) => (
          <React.Fragment key={team.id}>
            {index > 0 && <View style={styles.divider} />}
            <ListRow
              title={team.name}
              subtitle={index === 0 ? 'Home' : 'Away'}
              group={{
                kind: 'team',
                id: team.id,
                name: team.name,
                uri: team.imageUrl
              }}
            />
          </React.Fragment>
        ))}
        {game.startAt != null && (
          // The day and time everybody sees: never the arrival time.
          <Text style={[styles.hint, styles.when]}>
            {eventHeroLines(game.startAt, game.endAt).join(', ')}
          </Text>
        )}
        <Reveal eases shown={status !== ''} style={styles.status}>
          <InPlaceFade id={said.current} anchor="start">
            <Badge label={said.current} />
          </InPlaceFade>
        </Reveal>
      </Card>
      <GameForfeitCard
        client={client}
        gameId={gameId}
        read={read}
        home={home}
        away={away}
        startAt={game.startAt}
        disabled={reading}
        gapBefore={gap}
        onChanged={answer => {
          // The held line follows the answer at once, whatever the reads say.
          setRead(previous => afterForfeit(previous, answer))
          refresh().catch(() => undefined)
        }}
      />
      <Reveal eases shown={error !== ''} gapBefore={gap} style={styles.failed}>
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
        <Button
          label={lstrings.game_settings_reload}
          kind="secondary"
          disabled={reading}
          onPress={() => {
            refresh().catch(() => undefined)
          }}
        />
      </Reveal>
      <Text style={styles.hint}>{lstrings.forfeit_only_note}</Text>
      <Button label="Back" kind="secondary" onPress={onBack} />
    </View>
  )
}

/** The form's own space between its blocks, in rem. */
const PAGE_GAP_REM = 1.25

const getStyles = cacheStyles((theme: Theme) => ({
  divider: {
    height: 1,
    backgroundColor: theme.defaultBorderColor,
    marginHorizontal: theme.rem(theme.cardContentInsetRem)
  },
  status: {
    paddingHorizontal: theme.rem(theme.cardContentInsetRem),
    paddingBottom: theme.rem(theme.cardContentInsetRem)
  },
  when: {
    paddingHorizontal: theme.rem(theme.cardContentInsetRem),
    paddingBottom: theme.rem(theme.cardContentInsetRem)
  },
  failed: { gap: theme.rem(PAGE_GAP_REM) },
  hint: {
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.35),
    color: theme.secondaryTextColor
  },
  error: { fontSize: theme.rem(0.875), color: theme.dangerColor }
}))
