import React, { useState } from 'react'
import { ActivityIndicator, Platform, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type { GameDetail, TeamStationClient } from '../../common/api'
import {
  type GameRecap,
  type RecapDocument,
  recapPlay,
  type RecapSentence
} from '../../common/gameRecap'
import { Button } from '../components/Button'
import { ChangeFade } from '../components/ChangeFade'
import { useMovedFade, useMovedTransition } from '../components/presenceMotion'
import { lstrings } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { MembershipAccess } from './MembershipAccess'
import { RecapPeg } from './RecapPeg'
import type { RecapPegProps } from './recapPegProps'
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
  /** A sentence that has a video was tapped: the play it tells of. */
  onOpenClip: (play: number) => void
  /**
   * In a short window, where the player stands beside the article. Without
   * it the player is above, and `playerAbove` says that it is there.
   */
  beside?: Omit<RecapPegProps, 'children'>
  playerAbove?: boolean
}

/** What the section shows: one at a time, each named by its `key`. */
type Shown =
  | { key: 'session' }
  | { key: string; wall: { signedIn: boolean } }
  | { key: string; document: RecapDocument; clips: GameRecap['clips'] }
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
    ? {
        key: JSON.stringify(read.document),
        document: read.document,
        clips: read.clips
      }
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
  beside,
  playerAbove = false,
  ...props
}: GameRecapSectionProps): React.ReactElement {
  const now = shownOf(props.game, props.signedIn, read)
  const columns = useColumns(now, beside != null)
  // With Reduce Motion on, a player that opens above moves it at once.
  const above = playerAbove ? 'under' : 'alone'
  const moved = useMovedTransition(above)
  // On the phones it is the page's own column that the player moves.
  const faded = useMovedFade(above)
  return (
    <Animated.View
      testID="game-recap"
      layout={Platform.OS === 'web' ? moved : undefined}
      style={Platform.OS === 'web' ? undefined : faded}
    >
      <ChangeFade change={`${columns.arrivals}:${now.key}`} holds>
        <RecapState
          shown={now}
          beside={columns.kept ? beside : undefined}
          {...props}
        />
      </ChangeFade>
    </Animated.View>
  )
}

/**
 * Whether an article keeps the player's column beside it: from its first
 * clip, for as long as it is on screen. `arrivals` counts the times that
 * column came to an article already standing in the whole width of a short
 * window; one that turns with the phone is simply there.
 */
function useColumns(
  shown: Shown,
  short: boolean
): { kept: boolean; arrivals: number } {
  const has = 'document' in shown && Object.keys(shown.clips).length > 0
  const [held, setHeld] = useState({
    key: shown.key,
    kept: has,
    short,
    arrivals: 0
  })
  const same = held.key === shown.key
  const kept = has || (same && held.kept)
  const arrives = same && held.short && short && kept && !held.kept
  const next = {
    key: shown.key,
    kept,
    short,
    arrivals: held.arrivals + (arrives ? 1 : 0)
  }
  if (!same || kept !== held.kept || short !== held.short) setHeld(next)
  return next
}

function RecapState(
  props: Omit<GameRecapSectionProps, 'read' | 'playerAbove'> & { shown: Shown }
): React.ReactElement | null {
  const { shown, client, game, beside } = props
  const theme = useTheme()
  const styles = getStyles(theme)
  if ('document' in shown) {
    const article = (
      <RecapArticle
        document={shown.document}
        clips={shown.clips}
        onOpenClip={props.onOpenClip}
      />
    )
    return beside == null ? article : <RecapPeg {...beside}>{article}</RecapPeg>
  }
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

function RecapArticle(props: {
  document: RecapDocument
  clips: GameRecap['clips']
  onOpenClip: (play: number) => void
}): React.ReactElement {
  const { clips, onOpenClip } = props
  const { headline, dateLine, paragraphs } = props.document
  const styles = getStyles(useTheme())
  return (
    <View style={styles.column} testID="recap-article">
      <Text accessibilityRole="header" style={[styles.text, styles.headline]}>
        {headline}
      </Text>
      <Text style={[styles.text, styles.date]}>{dateLine}</Text>
      {paragraphs.map((sentences, at) => (
        <RecapParagraph
          key={at}
          sentences={sentences}
          clips={clips}
          onOpenClip={onOpenClip}
        />
      ))}
    </View>
  )
}

/**
 * A paragraph whose sentences about one play on video open it. A sentence
 * that becomes a link, or stops being one, keeps its size: the paragraph
 * fades across where it stands, and what did not change stays solid.
 */
function RecapParagraph(props: {
  sentences: RecapSentence[]
  clips: GameRecap['clips']
  onOpenClip: (play: number) => void
}): React.ReactElement {
  const { sentences, clips, onOpenClip } = props
  const styles = getStyles(useTheme())
  const plays = sentences.map(sentence => {
    const play = recapPlay(sentence)
    return play != null && clips[String(play)] != null ? play : null
  })
  return (
    <ChangeFade
      steady
      change={plays.map(play => (play == null ? '-' : 'v')).join('')}
    >
      <Text style={styles.text}>
        {sentences.map(({ text }, at) => {
          const play = plays[at]
          const space = at === 0 ? '' : ' '
          return play == null ? (
            `${space}${text}`
          ) : (
            <React.Fragment key={at}>
              {space}
              <Text
                accessibilityRole="link"
                style={styles.link}
                onPress={() => {
                  onOpenClip(play)
                }}
              >
                {text}
              </Text>
            </React.Fragment>
          )
        })}
      </Text>
    </ChangeFade>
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
  date: { color: theme.secondaryTextColor },
  link: { color: theme.linkTextColor, textDecorationLine: 'underline' }
}))
