import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import Animated, {
  interpolateColor,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'

import { elevationFor } from '../theme/elevation'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  HeroReplayButton,
  type HeroReplayButtonProps
} from './HeroReplayButton'
import { InPlaceFade, widthOf } from './InPlaceFade'
import { LivePill } from './LivePill'
import {
  FADE_EASE,
  FADE_IN_MS,
  fromFirstFrame,
  useSlidAcross
} from './presenceMotion'
import { Reveal } from './Reveal'
import { SettingsGear } from './SettingsGear'
import { SlideSlot } from './SlideSlot'
import { TeamEmblem } from './TeamEmblem'
import { useBreakpoint } from './useBreakpoint'
import { VideoPoster } from './VideoPoster'

export interface GameHeroCardProps {
  onSettings?: () => void
  testID?: string
  /** Each side's team id, which picks its tile's colour. */
  awayTeamId: string
  homeTeamId: string
  awayName: string
  homeName: string
  awayScore: number | null
  homeScore: number | null
  /** `FINAL`, `TOP 3RD`, `SAT 10:00 AM`. */
  status: string
  pendingApproval?: boolean
  /**
   * The game is being played now. Its status is then the red `live` pill,
   * top right on the date's line, rather than a chip or a word between the
   * two teams.
   */
  live?: boolean
  /**
   * Whether a live game says so in the date's line. Off on the game's own
   * page when the hero draws its Live button (`replay`), which says it
   * instead; with it off a live game's status slot is empty. On by default.
   */
  liveLabel?: boolean
  winner?: 'away' | 'home'
  /** A frame of the game's video. Absent until one has been cut. */
  posterUrl?: string | null
  /**
   * Play the game in the card, silently, instead of showing a still.
   *
   * The score, the two teams and `FINAL` stay drawn over it, and the frame
   * clips it to the card's corners, so the card looks the same — it just
   * moves.
   *
   * There is no play button on this card. It plays by itself, so a button
   * offering to start it would be describing something that already happened;
   * sound is what `Watch Replay` underneath is for.
   */
  videoUrl?: string | null
  /** That video is streaming now, so it plays behind its newest footage. */
  videoLive?: boolean
  /** That video's sample-entry tag, from the same playback answer. */
  videoCodecs?: string | null
  /**
   * Draw the score plainly instead of over a picture.
   *
   * The game screen has the video itself a few pixels below, and a 16:9 frame
   * above a 16:9 player is two large pictures of the same game with the thing
   * you came for pushed off the bottom of the window.
   */
  compact?: boolean
  /**
   * What each side did, counted from the plays.
   *
   * Not the runs: the score is a few lines up in numerals twice this size, so
   * a card that repeats it has spent a line saying nothing. Null on a side
   * means the plays were never counted, which is not the same as none — that
   * side gets no line rather than a row of zeroes.
   */
  teamStats?: {
    away: TeamStatLine | null
    home: TeamStatLine | null
  } | null
  /** `WED, MAY 13`, on its own line above the ground. */
  date?: string
  dateNumberOfLines?: number
  dateLines?: readonly [string, string]
  /** `VALE FIELD`, under the date, where we know it. */
  venue?: string
  /** `12–3`, under each team's name. */
  awayRecord?: string | null
  homeRecord?: string | null
  /** Each side's mark, beside its name. */
  awayLogoUrl?: string | null
  homeLogoUrl?: string | null
  /**
   * Opens a side's team, from its name and its mark.
   *
   * Nothing is drawn to say so — no colour, no chevron, no underline. Paul
   * asked for it to be there without announcing itself, so the card reads
   * exactly as it did and the two names happen to answer a tap. Left out for
   * a side that has no page to open, an opponent from outside the division
   * being the usual one, and then its name is simply a name.
   */
  onOpenAwayTeam?: () => void
  onOpenHomeTeam?: () => void
  /**
   * Score, Record and Coach, drawn as the card's last row. The home screen
   * leaves this out: those actions belong to the game.
   */
  actions?: React.ReactNode
  /**
   * The game's Live / Replay button, centred on a row of its own after
   * `actions`, as the card's last row. The home screen leaves this out.
   */
  replay?: HeroReplayButtonProps
}

/**
 * The card that stands for a game: its own picture, with the score on it.
 *
 * One component in both places it appears — the recent game on the home
 * screen and the top of a game — because they are the same card. What differs
 * is only what sits under it, which is the caller's business.
 *
 * A game that was never filmed keeps the dark panel. That is not a fallback
 * but a designed state: plenty of games are scored and never recorded, and a
 * panel says the score plainly where an empty grey rectangle would say
 * nothing at all.
 *
 * What a reopen or an End Game changes eases on a card already showing: the
 * stats, the actions and the Live / Replay row grow and shrink, and the
 * status, the winner's star and the records cross-fade. The first draw stands
 * still.
 */
/** One side's half of the card's stat block. */
export interface TeamStatLine {
  h: number
  bb: number
  /** This side's batters who struck out. */
  k: number
  hr: number
  e: number
  /** The strikeouts this side's pitching earned — the other side's `k`. */
  kDef: number
}

/** What the hero last drawn of a game showed, for the one that takes over. */
export interface HeroHandover {
  gameId: string
  props: GameHeroCardProps
  /** The card that drew it. */
  card: object
}

/** What fades or eases on a card already showing, as one string. */
const changing = (props: GameHeroCardProps): string =>
  JSON.stringify([
    props.status,
    props.live,
    props.winner,
    props.awayScore,
    props.homeScore,
    props.awayRecord,
    props.homeRecord,
    props.replay?.kind,
    props.teamStats != null,
    props.actions != null,
    props.onSettings != null
  ])

/**
 * The hero of a page with two layouts, each with a card of its own. A change
 * of the game can turn the page to the other layout: its card is first drawn
 * as the one before it was, then takes the change, so that it eases as on a
 * card that stays.
 */
export function HandedHeroCard({
  gameId,
  handover,
  ...props
}: GameHeroCardProps & {
  gameId: string
  handover: React.RefObject<HeroHandover | undefined>
}): React.ReactElement {
  const [card] = useState(() => ({}))
  const [before, setBefore] = useState(() => {
    const last = handover.current
    return last?.gameId === gameId && changing(last.props) !== changing(props)
      ? last.props
      : undefined
  })
  useLayoutEffect(() => {
    handover.current = { gameId, props, card }
  })
  useLayoutEffect(
    () => () => {
      // Gone with no card in its place, such as a phone on its side.
      if (handover.current?.card === card) handover.current = undefined
    },
    [card, handover]
  )
  // Once it has been laid out: the star slides from its width.
  useEffect(() => {
    if (before == null) return
    const frame = requestAnimationFrame(() => {
      setBefore(undefined)
    })
    return () => {
      cancelAnimationFrame(frame)
    }
  }, [before])
  return <GameHeroCard {...(before ?? props)} />
}

export function GameHeroCard(props: GameHeroCardProps): React.ReactElement {
  const {
    awayName,
    homeName,
    awayScore: providedAwayScore,
    homeScore: providedHomeScore,
    status: providedStatus,
    pendingApproval = false,
    live: providedLive = false,
    liveLabel = true,
    winner: providedWinner,
    posterUrl,
    videoUrl,
    videoLive = false,
    videoCodecs,
    compact = false,
    teamStats,
    date,
    dateNumberOfLines = 1,
    dateLines,
    venue,
    awayRecord,
    homeRecord,
    awayLogoUrl,
    homeLogoUrl,
    onOpenAwayTeam,
    onOpenHomeTeam,
    actions,
    replay
  } = props
  const awayScore = pendingApproval ? null : providedAwayScore
  const homeScore = pendingApproval ? null : providedHomeScore
  const status = pendingApproval ? 'Pending approval' : providedStatus
  const live = !pendingApproval && providedLive
  const winner = pendingApproval ? undefined : providedWinner
  const theme = useTheme()
  const styles = getStyles(theme)
  const narrow = useBreakpoint() === 'phone'
  // Whether the gear takes room in its row: until it has shrunk away.
  const [geared, setGeared] = useState(props.onSettings != null)
  if (props.onSettings != null && !geared) setGeared(true)
  const across = useSlidAcross(geared ? 'gear' : '', 'end')
  const ungear = (): void => {
    setGeared(false)
  }
  const pill = live ? (liveLabel ? LIVE_PILL : '') : status
  // The pill takes room too, until it has shrunk away.
  const [pilled, setPilled] = useState(pill !== '')
  if (pill !== '' && !pilled) setPilled(true)
  const unpill = (): void => {
    setPilled(false)
  }
  // Going, the pill is drawn as it last was.
  const lastPill = useRef(pill)
  if (pill !== '') lastPill.current = pill
  // What takes room beside the date: on a phone its words wrap to the rest.
  const beside = narrow
    ? `${geared ? 'gear' : ''}:${pilled ? lastPill.current : ''}`
    : ''
  const hasMeta =
    props.onSettings != null ||
    dateLines != null ||
    (date != null && date !== '') ||
    (venue != null && venue !== '')

  const counted =
    teamStats != null && (teamStats.away != null || teamStats.home != null)
  const acts = actions != null

  const plain = compact || posterUrl == null || posterUrl === ''
  // The score rows, the stats line and the actions row each end in the card's
  // inset, so the Live / Replay row takes one above only straight under the
  // poster. The insets are inside the `Reveal`s, whose own padding they would
  // replace.
  const rows = (
    <>
      <Reveal resizes shown={counted}>
        {teamStats != null && (
          <View testID="game-hero-stats" style={styles.line}>
            <StatLines name={awayName} stats={teamStats.away} />
            <StatLines name={homeName} stats={teamStats.home} />
          </View>
        )}
      </Reveal>
      <Reveal resizes shown={acts}>
        {actions}
      </Reveal>
      <Reveal resizes shown={replay != null}>
        {replay != null && (
          <View
            testID="game-hero-replay-row"
            style={[
              styles.replayRow,
              !plain && !counted && !acts && styles.replayRowAlone
            ]}
          >
            <InPlaceFade id={replay.kind}>
              <View style={styles.replayButton}>
                <HeroReplayButton {...replay} />
              </View>
            </InPlaceFade>
          </View>
        )}
      </Reveal>
    </>
  )

  if (plain) {
    // A light card, not the dark panel: the panel was drawn for a screen with
    // nothing else on it, and against a pale background it reads as a hole.
    return (
      <View testID={props.testID} style={styles.card}>
        <Reveal eases shown={hasMeta} onGone={ungear}>
          <View style={styles.meta}>
            {/*
              The date on its own line above the ground, rather than the two
              run together with a dot between them: a long field name on a
              phone truncated the date off the end of the line, which is the
              half somebody is actually looking for.
            */}
            <Reveal resizes eases boxStyle={styles.metaLines}>
              {/* On a phone the gear and the pill take room: the two
                  wrappings cross-fade, the old one at the width it had. */}
              <InPlaceFade id={beside} anchor="start">
                {dateLines != null
                  ? dateLines.map((line, index) => (
                      <Text
                        key={index}
                        testID={
                          index === 0 ? 'event-hero-date' : 'event-hero-time'
                        }
                        style={styles.eventDate}
                      >
                        {line}
                      </Text>
                    ))
                  : date != null &&
                    date !== '' && (
                      <Text
                        style={styles.metaText}
                        numberOfLines={dateNumberOfLines}
                      >
                        {date.toUpperCase()}
                      </Text>
                    )}
                {venue != null && venue !== '' && (
                  <Text style={styles.metaVenue} numberOfLines={1}>
                    {venue.toUpperCase()}
                  </Text>
                )}
              </InPlaceFade>
            </Reveal>
            <View style={styles.actions}>
              <Animated.View layout={across} testID="game-hero-status">
                <Reveal eases shown={pill !== ''} onGone={unpill}>
                  <InPlaceFade id={lastPill.current} anchor="end">
                    {lastPill.current === LIVE_PILL ? (
                      <LivePill inline />
                    ) : (
                      <View style={styles.statusChip}>
                        <Text style={styles.statusChipText}>
                          {lastPill.current}
                        </Text>
                      </View>
                    )}
                  </InPlaceFade>
                </Reveal>
              </Animated.View>
              <Reveal eases shown={props.onSettings != null} onGone={ungear}>
                <SettingsGear
                  label="Event settings"
                  onPress={() => {
                    props.onSettings?.()
                  }}
                />
              </Reveal>
            </View>
          </View>
        </Reveal>
        <View style={[styles.plain, narrow && styles.plainStacked]}>
          <ScoreLine
            teamId={props.awayTeamId}
            name={awayName}
            score={awayScore}
            record={awayRecord}
            logoUrl={awayLogoUrl}
            note="Away"
            won={winner === 'away'}
            stacked={narrow}
            onPress={onOpenAwayTeam}
          />
          <Reveal
            eases
            shown={!hasMeta}
            gapBefore={narrow ? theme.rem(theme.spaceSmRem) : undefined}
          >
            {/* Between the sides its middle stays; stacked, its left edge. */}
            <View testID="game-hero-status">
              <InPlaceFade id={status} anchor={narrow ? 'start' : 'center'}>
                <Text style={styles.plainStatus}>{status}</Text>
              </InPlaceFade>
            </View>
          </Reveal>
          <ScoreLine
            teamId={props.homeTeamId}
            name={homeName}
            score={homeScore}
            record={homeRecord}
            logoUrl={homeLogoUrl}
            note="Home"
            won={winner === 'home'}
            alignEnd={!narrow}
            stacked={narrow}
            onPress={onOpenHomeTeam}
          />
        </View>
        {rows}
      </View>
    )
  }

  return (
    <View testID={props.testID} style={styles.card}>
      <VideoPoster
        uri={posterUrl}
        videoUrl={videoUrl}
        live={videoLive}
        codecs={videoCodecs}
        size="hero"
      >
        <View style={styles.over}>
          <Text style={styles.team} numberOfLines={1}>
            {`${awayName} ${awayScore ?? ''}`.trim()}
          </Text>
          <Text style={styles.team} numberOfLines={1}>
            {`${homeName} ${homeScore ?? ''}`.trim()}
          </Text>
          {!pendingApproval && (
            <View testID="game-hero-status">
              <InPlaceFade id={status} anchor="start">
                <Text style={styles.status}>{status}</Text>
              </InPlaceFade>
            </View>
          )}
        </View>
      </VideoPoster>
      {pendingApproval && (
        <View style={[styles.statusChip, styles.pendingOverlay]}>
          <Text style={styles.statusChipText}>{status}</Text>
        </View>
      )}
      {rows}
    </View>
  )
}

/** Names the live pill among the status pill's words. */
const LIVE_PILL = 'live pill'

/**
 * `Hawks  4R · 7H · 1E`, leaving out what the plays cannot say.
 *
 * A game with only a final score on it has no hits *recorded*, which is not
 * the same as no hits. Printing `0H` there would be a claim about the game
 * rather than about our records.
 */
/**
 * One side, in two lines: what it did at the plate, then what it did in the
 * field.
 *
 * `Def:` names the second line because the two carry the same letter for
 * different things — a side's own batters who struck out, and the strikeouts
 * its pitching earned. Without the label they read as a contradiction.
 */
function StatLines(props: {
  name: string
  stats: TeamStatLine | null
}): React.ReactElement | null {
  const { name, stats } = props
  const styles = getStyles(useTheme())
  if (stats == null) return null
  // One line, not two: batting, then what the same side did in the field. A
  // second line per side made the card half as tall again for four numbers.
  const batting = [
    `${stats.h} H`,
    `${stats.bb} BB`,
    `${stats.k} K`,
    `${stats.hr} HR`
  ].join(' · ')
  return (
    <View style={styles.statLine}>
      <Text style={styles.statName} numberOfLines={1}>
        {name}
      </Text>
      <Text style={styles.statValues} numberOfLines={1}>
        {batting}
        {' · '}
        <Text style={styles.statLabel}>Def:</Text>
        {` ${stats.e} E · ${stats.kDef} K`}
      </Text>
    </View>
  )
}

function ScoreLine(props: {
  teamId: string
  name: string
  score: number | null
  record?: string | null
  logoUrl?: string | null
  note: string
  won: boolean
  alignEnd?: boolean
  /** One side per line rather than two across, on a phone. */
  stacked?: boolean
  /** Opens this side's team. Absent where there is no page to open. */
  onPress?: () => void
}): React.ReactElement {
  const {
    name,
    score,
    record,
    logoUrl,
    note,
    won,
    alignEnd = false,
    stacked = false,
    onPress
  } = props
  const styles = getStyles(useTheme())
  // Every side has a mark: its logo, or a tile of its initials in a colour of
  // its own where it has none, or where the logo will not load. With a mark
  // on one side only, the two names started at different places.
  //
  // Wrapped rather than the whole row made pressable: the row is laid out two
  // ways — the mark beside the name across the card, and the mark beside a
  // *column* holding the name and the record on a phone — so a press put
  // around the row would take in the record on one of them and not the other.
  // The mark and the name are the two things Paul named, and they are the two
  // things wrapped, in both.
  const emblem = (
    <TeamEmblem teamId={props.teamId} uri={logoUrl} name={name} size={2} />
  )
  const mark =
    onPress == null ? (
      emblem
    ) : (
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={name}
        onPress={onPress}
        style={styles.markPress}
      >
        {emblem}
      </Pressable>
    )
  /**
   * `Text`'s own `onPress`, not a `Pressable` around it.
   *
   * The name shrinks and truncates to one line inside a row that is measured
   * to the pixel; a wrapper is another box for the browser to size and the
   * ellipsis moved with it. `onPress` on the text itself changes no layout at
   * all, which on a card this tight is the whole point.
   */
  const nameText = (
    <Text
      style={styles.sideName}
      numberOfLines={1}
      onPress={onPress}
      accessibilityRole={onPress == null ? undefined : 'link'}
      accessibilityLabel={won ? `${name} ★` : undefined}
    >
      {name}
    </Text>
  )
  // The name gives way to the star, and right-aligned slides with it.
  const named = (
    <View style={[styles.sideNamed, stacked && styles.sideNamedStacked]}>
      <View style={styles.sideNameBox}>{nameText}</View>
      <WinnerStar won={won} stacked={stacked} />
    </View>
  )
  const words = record == null || record === '' ? note : `${note} · ${record}`
  const noteText = (
    <Text style={styles.sideNote} numberOfLines={1}>
      {words}
    </Text>
  )

  // Stacked — a phone — each side is one line: the name at the left margin and
  // the score hard against the right, which is how a score is read.
  if (stacked) {
    return (
      <View style={styles.sideStacked}>
        {mark}
        <View style={styles.sideRowText}>
          {named}
          <InPlaceFade id={words} anchor="start">
            {noteText}
          </InPlaceFade>
        </View>
        <SideScore score={score} won={won} stacked />
      </View>
    )
  }

  // Side by side — the two teams face each other across the card, so each is a
  // column: the mark and the name, the score under them, and the record last.
  return (
    <View style={[styles.side, alignEnd && styles.sideEnd]}>
      <View style={[styles.sideNameRow, alignEnd && styles.sideNameRowEnd]}>
        {mark}
        {named}
      </View>
      <SideScore score={score} won={won} alignEnd={alignEnd} />
      <InPlaceFade id={words} anchor={alignEnd ? 'topEnd' : 'start'}>
        {noteText}
      </InPlaceFade>
    </View>
  )
}

/**
 * The star after a winner's name, whose room opens and closes beside it. A
 * star's width is its font's, so one that may still come is measured before it
 * does, unseen and out of the flow.
 */
function WinnerStar({
  won,
  stacked
}: {
  won: boolean
  stacked: boolean
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const [width, setWidth] = useState<number>()
  const view = useRef<React.ComponentRef<typeof View>>(null)
  // One there from the first draw is as wide as it is until it has to go. The
  // slot of one that may come has its width before it does: a style reaches
  // the page a frame after what is in it.
  const [stood] = useState(won)
  const [turned, setTurned] = useState(false)
  if (won !== stood && !turned) setTurned(true)
  const star = (
    <View
      ref={view}
      onLayout={event => {
        setWidth(widthOf(view.current, event.nativeEvent.layout.width))
      }}
    >
      <Star stacked={stacked} />
    </View>
  )
  return (
    <>
      <View
        testID="game-hero-star"
        style={stacked ? styles.starStacked : styles.starAcross}
      >
        <SlideSlot shown={won} width={stood && !turned ? undefined : width}>
          {star}
        </SlideSlot>
      </View>
      {!won && !turned && width == null && (
        <View aria-hidden pointerEvents="none" style={styles.starMeasured}>
          {star}
        </View>
      )}
    </>
  )
}

/**
 * The winner's star, which is said with the name. The app's font has none, so
 * it comes from one of the device's, whose taller line has its baseline lower
 * than the name's. A star that is not seen keeps the room of that line, and
 * the one that is stands on the baseline of a gap in the name's font, which is
 * where the name is: at the top of that room, or stacked in the middle of it.
 */
function Star({ stacked }: { stacked: boolean }): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <View aria-hidden>
      <Text style={[styles.sideName, styles.starRoom]}>{'\u00a0★'}</Text>
      <View style={[styles.starPlace, stacked && styles.starPlaceStacked]}>
        <View style={styles.starLine}>
          <Text style={styles.sideName}>{'\u00a0'}</Text>
          <Text style={[styles.sideName, styles.star]}>★</Text>
        </View>
      </View>
    </View>
  )
}

interface SideScoreProps {
  score: number | null
  won: boolean
}

/**
 * A side's score: a run or an official result fades in where the last one
 * stood, and its colour eases as the side becomes the winner.
 */
function SideScore({
  alignEnd = false,
  stacked = false,
  ...figure
}: SideScoreProps & {
  alignEnd?: boolean
  stacked?: boolean
}): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <InPlaceFade
      id={String(figure.score ?? '–')}
      anchor={stacked || alignEnd ? 'end' : 'start'}
      style={stacked && styles.sideScoreStacked}
    >
      <ScoreFigure {...figure} />
    </InPlaceFade>
  )
}

function ScoreFigure({ score, won }: SideScoreProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const winning = useSharedValue(won ? 1 : 0)
  useEffect(() => {
    winning.value = fromFirstFrame(
      withTiming(won ? 1 : 0, {
        duration: FADE_IN_MS,
        easing: FADE_EASE,
        reduceMotion: ReduceMotion.Never
      })
    )
  }, [winning, won])
  const { primaryTextColor, activeColor } = theme
  const color = useAnimatedStyle(
    () => ({
      color: interpolateColor(
        winning.value,
        [0, 1],
        [primaryTextColor, activeColor]
      )
    }),
    [primaryTextColor, activeColor]
  )
  return (
    <Animated.Text style={[styles.sideScore, color]}>
      {score ?? '–'}
    </Animated.Text>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  card: {
    backgroundColor: theme.cardBackgroundColor,
    borderRadius: theme.rem(theme.radiusRem),
    borderWidth: 1,
    borderColor: theme.defaultBorderColor,
    // Heavier than an ordinary card's. This one is the thing the screen is
    // about, and on the game screen the list passes underneath it — a shadow
    // is what says *underneath* rather than *cut off*.
    shadowColor: theme.shadowColor,
    shadowOpacity: 1,
    shadowRadius: theme.rem(0.75),
    shadowOffset: { width: 0, height: theme.rem(0.25) },
    elevation: elevationFor(theme.rem(0.75)),
    overflow: 'hidden'
  },
  over: {
    gap: theme.rem(0.0625)
  },
  team: {
    color: '#ffffff',
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1.0625),
    fontWeight: '700'
  },
  status: {
    color: '#ffffff',
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.75),
    letterSpacing: theme.rem(0.04),
    opacity: 0.85
  },
  // The Live / Replay row: the card's inset at the sides and below, and above
  // only where nothing over it already ends in that inset.
  replayRow: {
    paddingHorizontal: theme.rem(theme.cardContentInsetRem),
    paddingBottom: theme.rem(theme.cardContentInsetRem)
  },
  replayRowAlone: {
    paddingTop: theme.rem(theme.cardContentInsetRem)
  },
  replayButton: {
    alignItems: 'center'
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    flexShrink: 0,
    gap: theme.rem(0.5)
  },
  meta: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: theme.rem(theme.spaceSmRem),
    paddingHorizontal: theme.rem(theme.cardContentInsetRem),
    paddingTop: theme.rem(theme.cardContentInsetRem)
  },
  metaText: {
    flexShrink: 1,
    color: theme.secondaryTextColor,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.6875),
    fontWeight: '700',
    letterSpacing: theme.rem(0.0625)
  },
  eventDate: {
    color: '#000000',
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.6875 * 1.25),
    lineHeight: theme.rem(0.6875 * 1.25 * 1.4),
    fontWeight: '700'
  },
  statusChip: {
    backgroundColor: theme.containerBackgroundColor,
    borderRadius: theme.radiusPill,
    paddingHorizontal: theme.rem(theme.spaceSmRem),
    paddingVertical: theme.rem(0.125)
  },
  pendingOverlay: {
    position: 'absolute',
    top: theme.rem(theme.spaceSmRem),
    right: theme.rem(theme.spaceSmRem),
    zIndex: 2
  },
  statusChipText: {
    color: theme.activeColor,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.6875),
    fontWeight: '700',
    letterSpacing: theme.rem(0.04)
  },
  // Two sides across a 390px phone left `Lake Mu…` against `Badgers (…` —
  // both names cut, and the full ones legible in the line score directly
  // below. Stacked they each get the whole width, away over home, which is
  // the order every other list on the screen uses.
  plainStacked: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: theme.rem(theme.spaceSmRem)
  },
  plain: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceMdRem),
    paddingHorizontal: theme.rem(theme.cardContentInsetRem),
    paddingVertical: theme.rem(theme.cardContentInsetRem)
  },
  sideText: {
    flexShrink: 1,
    gap: theme.rem(0.0625)
  },
  sideTextEnd: {
    alignItems: 'flex-end'
  },
  sideNote: {
    color: theme.secondaryTextColor,
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.75)
  },
  plainStatus: {
    color: theme.secondaryTextColor,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.75),
    letterSpacing: theme.rem(0.04)
  },
  // Across the card: the two sides share its width, each a column of the
  // mark and the name, the score, and the record.
  side: {
    flex: 1,
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: theme.rem(0.125)
  },
  sideEnd: {
    alignItems: 'flex-end'
  },
  // The mark is a fixed square and must stay one: a press around it inherits
  // the row's shrinking otherwise and the circle goes oval on a long name.
  markPress: {
    flexShrink: 0
  },
  sideNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceXsRem)
  },
  sideNameRowEnd: {
    flexDirection: 'row-reverse'
  },
  // The name and its star, which stays against it.
  sideNamed: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'flex-start'
  },
  sideNamedStacked: {
    alignItems: 'center'
  },
  sideNameBox: {
    flexShrink: 1
  },
  // The star's line is taller than the name's and must not count, or the name,
  // and stacked all that is below it, would move as the star came or went.
  starAcross: {
    marginBottom: -theme.rem(1)
  },
  // Stacked, its middle is the name's.
  starStacked: {
    marginVertical: -theme.rem(1)
  },
  // Wider than any star, which a box with no width would squeeze.
  starMeasured: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: theme.rem(3),
    alignItems: 'flex-start',
    opacity: 0
  },
  starRoom: {
    opacity: 0
  },
  starPlace: {
    position: 'absolute',
    top: 0,
    left: 0
  },
  starPlaceStacked: {
    bottom: 0,
    justifyContent: 'center'
  },
  starLine: {
    flexDirection: 'row',
    alignItems: 'baseline'
  },
  // Out of the way of the gap, whose line is then no taller than the name's.
  star: {
    flexShrink: 0,
    marginVertical: -theme.rem(1)
  },
  // Stacked, one side per line, and a style of its own rather than `side`
  // with overrides. `flex: 1` is a basis of 0, and React Native keeps that
  // basis even under a later `flexBasis: 'auto'`, which it reads as unset.
  // In the column of two sides that left each row 0 tall, clipped by the
  // card: the phone showed the date and half a logo, and nothing else. A
  // browser takes the override, so the web never showed it.
  sideStacked: {
    alignSelf: 'stretch',
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceSmRem)
  },
  // The name takes what the mark and the score leave, against the row's
  // definite width, and truncates.
  sideRowText: {
    flex: 1
  },
  sideScoreStacked: {
    flexShrink: 0
  },

  sideName: {
    color: theme.primaryTextColor,
    flexShrink: 1,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    fontWeight: '600'
  },
  sideScore: {
    color: theme.primaryTextColor,
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(2),
    lineHeight: theme.rem(2.25),
    fontWeight: '700'
  },
  line: {
    borderTopWidth: 1,
    borderTopColor: theme.defaultBorderColor,
    paddingHorizontal: theme.rem(theme.cardContentInsetRem),
    paddingVertical: theme.rem(theme.cardContentInsetRem),
    gap: theme.rem(0.125)
  },
  lineText: {
    color: theme.secondaryTextColor,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.8125)
  },
  statLine: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.rem(theme.spaceSmRem)
  },
  statName: {
    // The numbers are the point of the line; the name is there to say which
    // side they belong to and gives way first.
    flexShrink: 1,
    maxWidth: '40%',
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.8125),
    fontWeight: '600'
  },
  statValues: {
    flexGrow: 1,
    flexShrink: 0,
    textAlign: 'right',
    color: theme.secondaryTextColor,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.8125)
  },
  statLabel: {
    color: theme.secondaryTextColor,
    fontFamily: theme.semiBoldTextFont,
    fontWeight: '700'
  },
  metaLines: {
    flexShrink: 1
  },
  metaVenue: {
    color: theme.secondaryTextColor,
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.6875),
    letterSpacing: theme.rem(0.04)
  }
}))
