import React from 'react'
import { Pressable, Text, View } from 'react-native'

import { elevationFor } from '../theme/elevation'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  Faded,
  Fading,
  FadingReveal,
  FadingText,
  type FadingTextProps,
  useFading
} from './FadingText'
import {
  HeroReplayButton,
  type HeroReplayButtonProps
} from './HeroReplayButton'
import { LivePill } from './LivePill'
import { Reveal } from './Reveal'
import { SettingsGear } from './SettingsGear'
import { TeamEmblem } from './TeamEmblem'
import { useBreakpoint } from './useBreakpoint'
import { VideoPoster } from './VideoPoster'

export interface GameHeroCardProps {
  onSettings?: () => void
  testID?: string
  /**
   * Each side's team id, which picks its tile's colour. Null for an open
   * (TBD) side, which has no team to open, no logo and no colour.
   */
  awayTeamId: string | null
  homeTeamId: string | null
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
  /**
   * Every part that comes, goes or changes on a card already showing fades
   * and grows from what it was: for the game's own page, whose card stands
   * for one game as it is named, scored and ended. Left out where the card
   * turns to another game, which is drawn at once.
   */
  fadesSides?: boolean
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
    replay,
    fadesSides = false
  } = props
  const awayScore = pendingApproval ? null : providedAwayScore
  const homeScore = pendingApproval ? null : providedHomeScore
  const status = pendingApproval ? 'Pending approval' : providedStatus
  const live = !pendingApproval && providedLive
  const winner = pendingApproval ? undefined : providedWinner
  const theme = useTheme()
  const styles = getStyles(theme)
  const narrow = useBreakpoint() === 'phone'
  const hasMeta =
    props.onSettings != null ||
    dateLines != null ||
    (date != null && date !== '') ||
    (venue != null && venue !== '')

  const line =
    teamStats == null ||
    (teamStats.away == null && teamStats.home == null) ? null : (
      <View style={styles.line}>
        <StatLines name={awayName} stats={teamStats.away} fades={fadesSides} />
        <StatLines name={homeName} stats={teamStats.home} fades={fadesSides} />
      </View>
    )
  // Which sides have a line: one that comes above the other's would push it
  // down within the block, so the block gives way as a whole.
  const lineSides = `${teamStats?.away != null} ${teamStats?.home != null}`

  const plain = compact || posterUrl == null || posterUrl === ''
  // The score rows, the stats line and the actions row each end in the card's
  // inset, so the row takes one above only straight under the poster.
  const replayRow =
    replay == null ? null : (
      <View
        testID="game-hero-replay-row"
        style={[
          styles.replayRow,
          !plain && line == null && actions == null && styles.replayRowAlone
        ]}
      >
        {fadesSides ? (
          <Fading id={replay.label}>
            <HeroReplayButton {...replay} />
          </Fading>
        ) : (
          <HeroReplayButton {...replay} />
        )}
      </View>
    )

  if (plain) {
    // A light card, not the dark panel: the panel was drawn for a screen with
    // nothing else on it, and against a pale background it reads as a hole.
    return (
      <View testID={props.testID} style={styles.card}>
        <HeroMeta
          fades={fadesSides}
          shown={hasMeta}
          lines={
            dateLines ??
            (date != null && date !== '' ? [date.toUpperCase()] : [])
          }
          timed={dateLines != null}
          dateNumberOfLines={dateNumberOfLines}
          venue={venue}
          live={live}
          liveLabel={liveLabel}
          status={status}
          onSettings={props.onSettings}
        />
        <View style={[styles.plain, narrow && styles.plainStacked]}>
          <ScoreLine
            teamId={props.awayTeamId}
            name={awayName}
            score={awayScore}
            record={awayRecord}
            logoUrl={props.awayTeamId == null ? null : awayLogoUrl}
            note="Away"
            won={winner === 'away'}
            stacked={narrow}
            fades={fadesSides}
            onPress={props.awayTeamId == null ? undefined : onOpenAwayTeam}
          />
          {!fadesSides ? (
            !hasMeta && <Text style={styles.plainStatus}>{status}</Text>
          ) : narrow ? (
            <FadingReveal
              testID="game-hero-side-status"
              id={status}
              shown={!hasMeta}
              gapBefore={theme.rem(theme.spaceSmRem)}
            >
              <Text style={styles.plainStatus}>{status}</Text>
            </FadingReveal>
          ) : (
            // The sides stay at the card's edges whether or not it is there.
            <Reveal still testID="game-hero-side-status" shown={!hasMeta}>
              <FadingText style={styles.plainStatus}>{status}</FadingText>
            </Reveal>
          )}
          <ScoreLine
            teamId={props.homeTeamId}
            name={homeName}
            score={homeScore}
            record={homeRecord}
            logoUrl={props.homeTeamId == null ? null : homeLogoUrl}
            note="Home"
            won={winner === 'home'}
            alignEnd={!narrow}
            stacked={narrow}
            fades={fadesSides}
            onPress={props.homeTeamId == null ? undefined : onOpenHomeTeam}
          />
        </View>
        {fadesSides ? (
          <FadingReveal
            testID="game-hero-stats"
            id={lineSides}
            shown={line != null}
          >
            {line}
          </FadingReveal>
        ) : (
          line
        )}
        {actions}
        {fadesSides ? (
          <Reveal testID="game-hero-replay-place" shown={replayRow != null}>
            {replayRow}
          </Reveal>
        ) : (
          replayRow
        )}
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
          {!pendingApproval && <Text style={styles.status}>{status}</Text>}
        </View>
      </VideoPoster>
      {pendingApproval && (
        <View style={[styles.statusChip, styles.pendingOverlay]}>
          <Text style={styles.statusChipText}>{status}</Text>
        </View>
      )}
      {line}
      {actions}
      {replayRow}
    </View>
  )
}

/** One of the card's texts: cross-fading as it changes, or plain. */
function HeroText({
  fades,
  id,
  ...text
}: { fades: boolean } & FadingTextProps): React.ReactElement {
  return fades ? <FadingText id={id} {...text} /> : <Text {...text} />
}

/**
 * The card's top row: the date on its own lines above the ground, then the
 * status and the Event settings gear at the right.
 *
 * The date and the ground are not run together with a dot between them: a
 * long field name on a phone truncated the date off the end of the line,
 * which is the half somebody is actually looking for.
 */
function HeroMeta(props: {
  fades: boolean
  shown: boolean
  /** The date's lines, two of them when `timed`: the day and the time. */
  lines: readonly string[]
  timed: boolean
  dateNumberOfLines: number
  venue?: string
  live: boolean
  liveLabel: boolean
  status: string
  onSettings?: () => void
}): React.ReactElement | null {
  const { fades, shown, lines, timed, venue, live, status, onSettings } = props
  const says = live ? (props.liveLabel ? 'live' : '') : status
  const styles = getStyles(useTheme())
  const pill =
    says === '' ? null : live ? (
      <LivePill inline />
    ) : (
      <View style={styles.statusChip}>
        <Text style={styles.statusChipText}>{status}</Text>
      </View>
    )
  const gear =
    onSettings == null ? null : (
      <SettingsGear label="Event settings" onPress={onSettings} />
    )
  const dates = (
    <>
      {lines.map((line, index) => (
        <HeroText
          key={index}
          fades={fades}
          testID={
            !timed
              ? undefined
              : index === 0
                ? 'event-hero-date'
                : 'event-hero-time'
          }
          style={timed ? styles.eventDate : styles.metaText}
          numberOfLines={timed ? undefined : props.dateNumberOfLines}
        >
          {line}
        </HeroText>
      ))}
      {venue != null && venue !== '' && (
        <Text style={styles.metaVenue} numberOfLines={1}>
          {venue.toUpperCase()}
        </Text>
      )}
    </>
  )
  // What comes and goes changes the row's height, so it is decided here,
  // above the `Reveal` that eases it. The status is keyed by the gear beside
  // it too: it fades to its place there rather than jumping to it.
  const on = fades && shown
  const datesFade = useFading(lines.length === 0 ? null : 'dates', dates, on)
  const pillFade = useFading(
    pill == null
      ? null
      : `${live ? 'live' : `is ${says}`}${gear == null ? '' : ' beside the gear'}`,
    pill,
    on
  )
  const gearFade = useFading(gear == null ? null : 'gear', gear, on)
  if (!fades)
    return shown ? (
      <View style={styles.meta}>
        <View style={styles.metaLines}>{dates}</View>
        <View style={styles.actions}>
          {pill}
          {gear}
        </View>
      </View>
    ) : null
  return (
    <Reveal testID="game-hero-meta" shown={shown} resizes>
      <View style={styles.meta}>
        <View style={styles.metaLines}>
          <Faded fade={datesFade} />
        </View>
        <View style={styles.actions}>
          <Faded testID="game-hero-status" fade={pillFade} />
          <Faded fade={gearFade} />
        </View>
      </View>
    </Reveal>
  )
}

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
  fades: boolean
}): React.ReactElement | null {
  const { name, stats, fades } = props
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
      <HeroText fades={fades} style={styles.statName} numberOfLines={1}>
        {name}
      </HeroText>
      <HeroText
        fades={fades}
        id={`${batting} ${stats.e} ${stats.kDef}`}
        style={styles.statValues}
        numberOfLines={1}
      >
        {batting}
        {' · '}
        <Text style={styles.statLabel}>Def:</Text>
        {` ${stats.e} E · ${stats.kDef} K`}
      </HeroText>
    </View>
  )
}

function ScoreLine(props: {
  /** Null for an open side: the theme's untinted tile. */
  teamId: string | null
  name: string
  score: number | null
  record?: string | null
  logoUrl?: string | null
  note: string
  won: boolean
  alignEnd?: boolean
  /** One side per line rather than two across, on a phone. */
  stacked?: boolean
  /** Its tile, name, score and note cross-fade in place as they change. */
  fades: boolean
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
    fades,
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
  const mark = fades ? (
    // One element whether or not the side has a page, so a link that comes
    // later mounts nothing again.
    <Pressable
      accessibilityRole={onPress == null ? undefined : 'link'}
      accessibilityLabel={onPress == null ? undefined : name}
      disabled={onPress == null}
      onPress={onPress}
      style={styles.markPress}
    >
      <Fading id={props.teamId ?? 'tbd'}>{emblem}</Fading>
    </Pressable>
  ) : onPress == null ? (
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
    <HeroText
      fades={fades}
      style={styles.sideName}
      numberOfLines={1}
      onPress={onPress}
      accessibilityRole={onPress == null ? undefined : 'link'}
    >
      {name}
      {won ? ' ★' : ''}
    </HeroText>
  )
  const noteText = (
    <HeroText fades={fades} style={styles.sideNote} numberOfLines={1}>
      {record == null || record === '' ? note : `${note} · ${record}`}
    </HeroText>
  )
  const scoreText = (
    <HeroText
      fades={fades}
      id={`${score ?? '–'}${won ? ' won' : ''}`}
      style={[
        styles.sideScore,
        stacked && styles.sideScoreStacked,
        won && styles.sideScoreWon
      ]}
    >
      {score ?? '–'}
    </HeroText>
  )

  // Stacked — a phone — each side is one line: the name at the left margin and
  // the score hard against the right, which is how a score is read.
  if (stacked) {
    return (
      <View style={styles.sideStacked}>
        {mark}
        <View style={styles.sideRowText}>
          {nameText}
          {noteText}
        </View>
        {scoreText}
      </View>
    )
  }

  // Side by side — the two teams face each other across the card, so each is a
  // column: the mark and the name, the score under them, and the record last.
  return (
    <View style={[styles.side, alignEnd && styles.sideEnd]}>
      <View style={[styles.sideNameRow, alignEnd && styles.sideNameRowEnd]}>
        {mark}
        {nameText}
      </View>
      {scoreText}
      {noteText}
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  card: {
    backgroundColor: theme.cardBackgroundColor,
    borderRadius: theme.rem(theme.radiusRem),
    borderWidth: 1,
    borderColor: theme.defaultBorderColor,
    overflow: 'hidden',
    // Heavier than an ordinary card's. This one is the thing the screen is
    // about, and on the game screen the list passes underneath it — a shadow
    // is what says *underneath* rather than *cut off*.
    shadowColor: theme.shadowColor,
    shadowOpacity: 1,
    shadowRadius: theme.rem(0.75),
    shadowOffset: { width: 0, height: theme.rem(0.25) },
    elevation: elevationFor(theme.rem(0.75))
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
    alignItems: 'center',
    paddingHorizontal: theme.rem(theme.cardContentInsetRem),
    paddingBottom: theme.rem(theme.cardContentInsetRem)
  },
  replayRowAlone: {
    paddingTop: theme.rem(theme.cardContentInsetRem)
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
  sideScoreWon: {
    color: theme.activeColor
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
