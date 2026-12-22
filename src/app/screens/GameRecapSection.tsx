import React, { useMemo } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'

import type { GameDetail, TeamStationClient } from '../../common/api'
import type { RecapDocument } from '../../common/gameRecap'
import { Button } from '../components/Button'
import { Reveal, useLeaving } from '../components/Reveal'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { MembershipAccess } from './MembershipAccess'
import type { RecapRead } from './useGameRecap'

export interface GameRecapSectionProps {
  client: TeamStationClient
  game: Pick<
    GameDetail,
    | 'id'
    | 'nonMemberView'
    | 'homeTeamId'
    | 'awayTeamId'
    | 'homeTeamName'
    | 'awayTeamName'
  >
  /** null while the session is still being restored. */
  signedIn: boolean | null
  onSignIn: () => void
  read: RecapRead
  /** Reads again, after the first read failed. */
  onRetry: () => void
}

/** What the section shows: one at a time, each named by its `key`. */
type Shown =
  | { key: 'session' }
  | { key: string; wall: { signedIn: boolean } }
  | { key: string; document: RecapDocument }
  | { key: Exclude<RecapRead['state'], 'ready'> }

function shownOf(
  game: GameRecapSectionProps['game'],
  signedIn: boolean | null,
  read: RecapRead
): Shown {
  if (signedIn === null) return { key: 'session' }
  if (!signedIn || game.nonMemberView)
    return { key: `wall:${game.id}:${signedIn}`, wall: { signedIn } }
  // Another text is another article; new clips for the same one are not.
  return read.state === 'ready'
    ? { key: JSON.stringify(read.document), document: read.document }
    : { key: read.state }
}

/**
 * A final game's Recap: its written article, or why there is none to read
 * yet. What it shows gives way in place to what it shows next, the one fading
 * out where the other fades in: a spinner to the article, the membership wall
 * once a request is approved, an old text to the wait for a new one.
 */
export function GameRecapSection({
  read,
  ...props
}: GameRecapSectionProps): React.ReactElement {
  const now = shownOf(props.game, props.signedIn, read)
  const shown = useMemo(() => [now], [now.key])
  const { entries, gone } = useLeaving(shown, item => item.key)
  return (
    <View testID="game-recap">
      {entries.map(({ key, item, shown, fresh }) => (
        <Reveal
          key={key}
          shown={shown}
          appear={fresh}
          still
          onGone={() => {
            gone(key)
          }}
        >
          <RecapState shown={item} {...props} />
        </Reveal>
      ))}
    </View>
  )
}

function RecapState(
  props: Omit<GameRecapSectionProps, 'read'> & { shown: Shown }
): React.ReactElement | null {
  const { shown, client, game } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  if ('document' in shown) return <RecapArticle document={shown.document} />
  if ('wall' in shown)
    return (
      <View style={styles.column} testID="recap-members-only">
        <MembershipAccess
          client={client}
          signedIn={shown.wall.signedIn}
          resource="recap"
          teams={[
            { id: game.homeTeamId, name: game.homeTeamName },
            { id: game.awayTeamId, name: game.awayTeamName }
          ]}
          onSignIn={props.onSignIn}
        />
      </View>
    )
  switch (shown.key) {
    case 'session':
    case 'loading':
      return (
        <View style={styles.centre} testID="recap-loading">
          <ActivityIndicator
            accessibilityLabel={
              shown.key === 'session'
                ? 'Loading session'
                : lstrings.recap_loading
            }
            color={theme.primaryTextColor}
          />
        </View>
      )
    case 'unavailable':
      return (
        <View
          style={[styles.column, styles.message]}
          testID="recap-unavailable"
        >
          <Text accessibilityRole="alert" style={styles.messageText}>
            {lstrings.recap_unavailable}
          </Text>
          <Button
            label={lstrings.recap_retry}
            onPress={props.onRetry}
            style={styles.retry}
          />
        </View>
      )
    case 'pending':
      return (
        <View style={[styles.column, styles.message]} testID="recap-pending">
          <View aria-hidden>
            <ActivityIndicator color={theme.primaryTextColor} />
          </View>
          <Text accessibilityLiveRegion="polite" style={styles.waiting}>
            {lstrings.recap_waiting}
          </Text>
        </View>
      )
    case 'failed':
      return (
        <View style={[styles.column, styles.message]} testID="recap-failed">
          <Text accessibilityRole="alert" style={styles.messageText}>
            {lstrings.recap_failed}
          </Text>
        </View>
      )
    // The page turns to another section.
    default:
      return null
  }
}

function RecapArticle(props: { document: RecapDocument }): React.ReactElement {
  const { headline, dateLine, paragraphs } = props.document
  const styles = getStyles(useTheme())
  return (
    <View style={styles.column} testID="recap-article">
      <Text accessibilityRole="header" style={[styles.text, styles.headline]}>
        {headline}
      </Text>
      <Text style={[styles.text, styles.date]}>{dateLine}</Text>
      {paragraphs.map((sentences, at) => (
        <Text key={at} style={styles.text}>
          {sentences.map(({ text }) => text).join(' ')}
        </Text>
      ))}
    </View>
  )
}

// The column and the messages are the Plays tab's (`PlaysTab`), and the
// article's text is a reply of Tess's (`TessMarkdown`).
const getStyles = cacheStyles((theme: Theme) => ({
  centre: {
    alignItems: 'center',
    justifyContent: 'center',
    padding: theme.rem(1)
  },
  column: {
    width: '100%',
    maxWidth: theme.rem(theme.maxContentWidthRem),
    alignSelf: 'center',
    gap: theme.rem(theme.spaceMdRem),
    paddingBottom: theme.rem(1)
  },
  message: { padding: theme.rem(1), alignItems: 'center' },
  messageText: {
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    textAlign: 'center'
  },
  retry: { alignSelf: 'center' },
  text: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    lineHeight: theme.rem(1.375),
    color: theme.primaryTextColor
  },
  waiting: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(1),
    textAlign: 'center',
    color: theme.primaryTextColor
  },
  headline: {
    fontFamily: theme.boldTextFont,
    fontWeight: '700',
    fontSize: theme.rem(1.25),
    lineHeight: theme.rem(1.75)
  },
  date: { color: theme.secondaryTextColor }
}))
