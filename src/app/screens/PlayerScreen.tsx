import React, {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type {
  MyRoles,
  PlayerDetail,
  PlayerHighlight,
  PlayerStats,
  PlayerTeam,
  RosterEntry,
  TeamStationClient
} from '../../common/api'
import { HttpError } from '../../common/errors'
import { formatName, rosterFullName } from '../../common/names'
import { DEFAULT_PLAYER_NAME_PRIVACY } from '../../common/playerNamePrivacy'
import { coachesTeam, keepsSongs, managesRoster } from '../../common/roles'
import type { WalkUpSong } from '../../common/walkUpSong'
import {
  type MessageRow,
  PersonMessageButton
} from '../chat/PersonMessageButton'
import {
  Button,
  Card,
  CardBand,
  GameRow,
  HandoffView,
  PersonEmblem,
  PillBand,
  PillTabs,
  PinnedContent,
  PinnedSpacer,
  Screen,
  SettingsGear,
  type StatFilter,
  StatFilterModal,
  useBreakpoint,
  useHeaderHandoff,
  usePinnedHandoff,
  usePinnedTabs
} from '../components'
import { CrossFade } from '../components/CrossFade'
import {
  HEADER_PILL_REM,
  HEADER_PILL_TARGET,
  HeaderPill
} from '../components/HeaderPill'
import { listGap } from '../components/listGap'
import { PagedList } from '../components/PagedList'
import { PagedListEnd } from '../components/PagedListEnd'
import { ReducedCrossFade } from '../components/ReducedCrossFade'
import { Reveal } from '../components/Reveal'
import { useSceneReveals } from '../components/sceneShown'
import { columnSpace } from '../components/Screen'
import { TabPages } from '../components/TabPages'
import { useFadedChange } from '../components/useFadedChange'
import { useMotionPreference } from '../components/useMotionPreference'
import { usePagedList } from '../hooks/usePagedList'
import { edgeMarginRem } from '../layout/margins'
import { lstrings, sprintf } from '../locales/strings'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import webMusic, { type WalkUpMusic } from '../walkup/walkUpMusic'
import { WalkUpTab } from '../walkup/WalkUpTab'
import { battingLine, exactDateTime } from './format'
import { GuardianInvite, GuardianRequest } from './PlayerGuardians'
import { PlayerRemoveFromTeam } from './PlayerRemoveFromTeam'
import { PlayerSettingsTab } from './PlayerSettingsTab'
import { PlayerStatsTable, shownKey } from './PlayerStatsTable'
import { PlayerTeamRoles } from './PlayerTeamRoles'
import { PlayerTeamsTab } from './PlayerTeamsTab'
import { advancedPill, statsViewOf } from './statsView'

export interface PlayerScreenProps {
  client: TeamStationClient
  userId: string
  onOpenChat?: (chat: { id: string; title: string }) => void | Promise<void>
  /** The name the row that was tapped showed, so the header has one at once. */
  title?: string
  /** Which tab to open on, from the address. */
  initialTab?: PlayerTab
  onTab?: (tab: PlayerTab, correcting?: boolean) => void
  /** Back from a profile the viewer may not see. */
  onBack?: () => void
  /**
   * The team the page was opened for, the address's `onTeam`: the roster
   * row or the box-score side that was tapped. Both filters start on it, and
   * the Settings and Walk-up tabs edit the player on it. Without one the page
   * is the player's whole career, opened from Home. The filters never change
   * it.
   */
  forTeam?: string
  /**
   * The viewer's roles, from `GET /me/roles`, which decide whether Settings
   * and Walk-up are offered: Settings to a guardian of the player, or to
   * whoever manages the roster of `forTeam` — a coach, assistant,
   * scorekeeper or admin of it (`managesRoster`; of any team the player
   * plays on, without one); Walk-up beside `forTeam` to a guardian or a
   * keeper of its songs. Undefined while that is still being asked, so an
   * address that opens on either is not sent back to Videos before the
   * answer is in.
   */
  roles?: MyRoles
  /** After Settings saves the player on `forTeam`, their roster entry. */
  onSettingsSaved?: (entry: RosterEntry) => void
  /**
   * After a role write on this page lands, so the shell reloads
   * `GET /me/roles`. Tabs and controls read that copy.
   */
  onRolesChanged?: () => void
  /**
   * Who is signed in, if anybody. Somebody who is not the player and has no
   * say over them yet is offered "Request to be a guardian".
   */
  viewer?: { userId: string; isAdmin: boolean }
  /** The Walk-up tab. The song itself is read from `forTeam`'s roster. */
  walkUp?: {
    /** Finds the song on this phone, for Preview. */
    resolve?: (song: WalkUpSong) => Promise<string | null>
    /**
     * Opens the song picker, titled with the player's name: the loaded
     * player's, which an address opened from a link has no other way to know.
     */
    onPick?: (song: WalkUpSong | null, playerName: string) => void
    /** Whether Preview fades Apple Music on the phone's volume. */
    fadeAppleMusic?: boolean
  }
  /** The phone's music; the web's adapter, which has none, by default. */
  music?: WalkUpMusic
  /**
   * What the Stats tab opens narrowed to, from the address.
   *
   * A reader who tapped a name in a box score is asking about that division, not
   * about a career, so the game they came from sets this. With nothing set,
   * the tab opens on `forTeam`, or on a career without one.
   */
  initialFilter?: StatFilter
  /** So the address follows the filter, and a link can be sent. */
  onFilter?: (filter: StatFilter) => void
  /** What the Videos tab opens narrowed to, from the address, as above. */
  initialVideoFilter?: StatFilter
  /** So the address follows the Videos filter. */
  onVideoFilter?: (filter: StatFilter) => void
  /** A row of the Teams tab. */
  onOpenTeam?: (teamId: string, name: string) => void
  /**
   * The team's administrator took the player off `forTeam` from Settings:
   * back to that team's roster, saying so with `notice`.
   */
  onRemovedFromTeam?: (teamId: string, teamName: string, notice: string) => void
  /**
   * Opens the game's video at the moment of one of their highlights: in the
   * app in the full-screen player, stopping at `untilSec` where the server
   * says; in a browser in the game page's picture, playing from the moment.
   */
  onOpenMoment?: (
    gameId: string,
    videoId: string,
    atSec: number,
    title: string,
    untilSec?: number
  ) => void
}

export type PlayerTab = 'videos' | 'stats' | 'teams' | 'settings' | 'walkup'

const NO_OPTIONS: PlayerStats['options'] = {
  divisions: [],
  teams: [],
  years: []
}

/** A highlight's height before it has been measured. */
const HIGHLIGHT_ROW_HEIGHT = 131
/** A list's space between its cards; the page ends at its last card. */
const ROW_GAP = listGap(theme => theme.spaceMdRem)

const highlightKey = (highlight: PlayerHighlight): string =>
  `${highlight.eventId} ${highlight.videoId}`

const TABS: Array<{ id: PlayerTab; label: string }> = [
  { id: 'videos', label: lstrings.player_videos },
  { id: 'stats', label: lstrings.player_stats }
]
const WALKUP_TAB = {
  id: 'walkup' as const,
  label: lstrings.player_walkup
}
const TEAMS_TAB = {
  id: 'teams' as const,
  label: lstrings.player_teams
}

/**
 * One player: their face, their name, how they bat and throw, and then what
 * they have actually done.
 *
 * Shaped like a team's page, deliberately — an identity card and a strip of
 * tabs — because they are the same kind of thing and a reader who has learned
 * one has learned the other. The photograph is a circle rather than the team's
 * rounded badge: a face is a circle everywhere else in this app already.
 *
 * The title is the short name, for everybody. The whole name sits under it
 * only when the server sent one, which it does for a coach or an
 * administrator of the player's team, a parent, the player and a site
 * administrator; this screen never decides that for itself.
 */
export function PlayerScreen(props: PlayerScreenProps): React.ReactElement {
  const {
    client,
    userId,
    title,
    initialTab,
    initialFilter,
    initialVideoFilter,
    onTab,
    onFilter,
    onVideoFilter,
    onOpenMoment,
    onOpenTeam,
    onRemovedFromTeam,
    onBack,
    onRolesChanged,
    forTeam,
    roles,
    viewer,
    walkUp,
    music = webMusic
  } = props
  const theme = useTheme()
  const breakpoint = useBreakpoint()
  const styles = getStyles(theme)

  const savedPlayer = useRef<
    { userId: string; entry: RosterEntry; profileName: string } | undefined
  >(undefined)
  // The name the page draws after a save, the saved entry's until the
  // player is read again: drawn even while the page's own first read has
  // not landed. `savedPlayer` holds the same for reads still in flight.
  // `publicName` is drawn instead once the viewer may no longer manage the
  // player: the save named him in full only for the viewer it answered.
  const [savedName, setSavedName] = useState<
    { userId: string; name: string; publicName: string } | undefined
  >(undefined)
  // Whether the viewer manages `forTeam`'s roster, and so may read the
  // player's whole name from it: undefined while their roles are asked.
  const rosterManager =
    forTeam == null
      ? false
      : roles == null
        ? undefined
        : managesRoster(roles, forTeam)
  const [privateName, setPrivateName] = useState<string>()
  const [privateNameDenied, setPrivateNameDenied] = useState(false)
  const privateNameGeneration = useRef(0)
  useEffect(() => {
    let live = true
    const generation = ++privateNameGeneration.current
    setPrivateName(undefined)
    setPrivateNameDenied(false)
    if (rosterManager === true && forTeam != null) {
      client
        .roster(forTeam, { includeFullNames: true })
        .then(rows => {
          if (!live || privateNameGeneration.current !== generation) return
          const entry = rows.find(
            row => String(row.userId) === userId && row.isPlayer
          )
          if (entry == null) setPrivateNameDenied(true)
          setPrivateName(
            entry?.nameDetails == null
              ? undefined
              : rosterFullName({ id: entry.userId, ...entry.nameDetails })
          )
        })
        .catch(() => {
          if (live && privateNameGeneration.current === generation) {
            setPrivateName(undefined)
            setPrivateNameDenied(true)
          }
        })
    }
    return () => {
      live = false
    }
  }, [client, userId, forTeam, rosterManager])
  const [tab, setTab] = useState<PlayerTab>(initialTab ?? 'videos')
  /**
   * The address is allowed to change this, not only to start it.
   *
   * Seeded once, the two disagreed the moment anything but a tap moved the
   * address: Back from the box score wrote `/games/g1` and left the box score
   * on the screen — on a phone, where Back is how people leave things, a
   * button that does nothing reads as a hang. Both ends of the app gain the
   * same thing, because it is the same code.
   *
   * The default is repeated rather than guarded against: an address that names
   * no half means the first one.
   */
  useEffect(() => {
    setTab(initialTab ?? 'videos')
  }, [initialTab])

  const [player, setPlayer] = useState<PlayerDetail | undefined>(undefined)

  // Settings is offered to a guardian of the player, and to whoever manages
  // the roster of the team the page was opened for (of any team the player
  // plays on now, opened from anywhere else: not one they have left, as the
  // server decides it); Walk-up, beside a team, to a guardian or a keeper of
  // its songs. On the web and on a phone alike, and to nobody else. An
  // address that asks for either without that right opens on Videos, and
  // says so, once the answer to "do they hold it?" is in; until then an
  // address that asks for Settings shows it loading.
  // `guardianOf` names each child by the row they sign in as, which is the
  // loaded player's; an address made before a merge names a closed row, so
  // the route's id stands in only until the player is in.
  const guardian =
    roles == null
      ? undefined
      : roles.guardianOf.includes(player?.userId ?? userId)
  const canManage =
    roles == null
      ? undefined
      : guardian === true ||
        (forTeam != null
          ? managesRoster(roles, forTeam)
          : player == null
            ? undefined
            : player.teams.some(
                team =>
                  team.current &&
                  !player.openAddTeams.includes(team.teamId) &&
                  managesRoster(roles, team.teamId)
              ))
  const canKeepSongs =
    forTeam == null
      ? false
      : roles == null
        ? undefined
        : guardian === true || keepsSongs(roles, forTeam)
  // The signed-in player's own page offers Settings before the roster
  // answer is in, from the route id, and after it from the loaded player.
  // The roster editor stays behind canManage; the gear is what reaches the
  // roles they hold themselves.
  const ownPlayer =
    viewer != null &&
    (player?.userId === viewer.userId ||
      (player == null && userId === viewer.userId))
  const settingsShown = canManage === true || ownPlayer
  const settingsPending = canManage == null && tab === 'settings'
  // Who may invite a guardian is the server's to say, since it turns on
  // whether the player has one yet: a guardian invites another from Settings
  // wherever it opens, in their own name; a team's admin, coach or assistant
  // invites from that team's Settings, only while the player has none.
  const inviteAs = player?.guardianInviteAs ?? null
  const invitesGuardians =
    inviteAs === 'guardian' ||
    (inviteAs === 'team' && forTeam != null && coachesTeam(roles, forTeam))
  // Anybody else signed in who can see the player — not the player,
  // not a guardian, and with no say over them on any team they play on now
  // (a coach of one they left has none) — may ask to be one, once the player
  // and the viewer's roles are both known.
  const asksToGuard =
    viewer != null &&
    !viewer.isAdmin &&
    roles != null &&
    player != null &&
    guardian === false &&
    viewer.userId !== player.userId &&
    viewer.userId !== userId &&
    !coachesTeam(roles, forTeam) &&
    !player.teams.some(team => team.current && coachesTeam(roles, team.teamId))
  const walkUpShown = canKeepSongs === true
  // Taking the player off `forTeam` is for its administrators (an owner's or
  // manager's membership counts, as `GET /me/roles` says) and a site
  // administrator, whether or not the player can sign in; the server decides
  // again. Named once the player is in, and only while they play on it now:
  // a team they have left has nobody to take off.
  const removesFromTeam =
    forTeam != null &&
    (viewer?.isAdmin === true ||
      (roles?.teams[forTeam] ?? []).includes('admin'))
  const teamName = player?.teams.find(
    team => team.teamId === forTeam && team.current
  )?.teamName
  const tabs = [...TABS, ...(walkUpShown ? [WALKUP_TAB] : []), TEAMS_TAB]
  const refused =
    (tab === 'settings' && canManage === false && !ownPlayer) ||
    (tab === 'walkup' && canKeepSongs === false)
  useEffect(() => {
    if (!refused) return
    setTab('videos')
    onTab?.('videos', true)
  }, [refused, onTab])
  const shownTab =
    (tab === 'settings' && !settingsShown && !settingsPending) ||
    (tab === 'walkup' && !walkUpShown)
      ? 'videos'
      : tab

  const [error, setError] = useState<string | undefined>(undefined)
  // A profile the viewer may not see, or that is gone: the server answers
  // 404 for both, so that it never says which.
  const [denied, setDenied] = useState(false)
  const [withoutVideo, setWithoutVideo] = useState(0)
  const [stats, setStats] = useState<PlayerStats | undefined>(undefined)
  // The filter the stats on show answer, which a new filter changes only
  // once its own answer comes.
  const [answered, setAnswered] = useState<StatFilter>({})
  // Each tab keeps a filter of its own, starting from what the address or
  // the tap asked for, else the team the page was opened for, else a career.
  const [filter, setFilter] = useState<StatFilter>(() =>
    startingFilter(initialFilter, forTeam)
  )
  const [videoFilter, setVideoFilter] = useState<StatFilter>(() =>
    startingFilter(initialVideoFilter, forTeam)
  )
  /** Which tab's filter the sheet is open for. */
  const [filtering, setFiltering] = useState<'stats' | 'videos' | undefined>(
    undefined
  )
  const [loadingStats, setLoadingStats] = useState(true)
  // Which view of the figures both stats cards show: the simple one as the
  // page opens, and the one chosen last while it stays open.
  const [advanced, setAdvanced] = useState(false)
  // What the Message row has to draw and whether its last DM failed, which
  // its button tells only with Reduce Motion on: the card waits for both.
  const [messageDrawn, setMessageDrawn] = useState<MessageRow>()
  /** Whether that button has told anything yet, if only that motion is on. */
  const messageTold = useRef(false)
  const [messageFailed, setMessageFailed] = useState<boolean>()
  const [askError, setAskError] = useState<string>()
  useEffect(() => {
    setAskError(undefined)
  }, [userId])

  // Their highlights, a page at a time: every play they are credited on in
  // the games the Videos filter is on. Held here, so that they outlast a turn
  // on another tab; a new filter or player is a new list.
  const highlightsKey = JSON.stringify([userId, videoFilter])
  const showingHighlights = useRef(highlightsKey)
  showingHighlights.current = highlightsKey
  const highlights = usePagedList<PlayerHighlight>({
    listKey: highlightsKey,
    keyOf: highlightKey,
    read: async cursor => {
      const page = await client.playerHighlights(userId, {
        before: cursor ?? undefined,
        ...videoFilter
      })
      // Added up across pages, since a page of nothing but plays with no
      // video is still why the list is empty.
      if (showingHighlights.current === highlightsKey)
        setWithoutVideo(held => (cursor == null ? 0 : held) + page.withoutVideo)
      return {
        items: page.highlights,
        nextCursor: page.nextBefore ?? null,
        prevCursor: null,
        anchorId: null,
        counts: null
      }
    }
  })
  const openMoment = useRef(onOpenMoment)
  openMoment.current = onOpenMoment
  const openHighlight = useCallback((highlight: PlayerHighlight) => {
    openMoment.current?.(
      highlight.gameId,
      highlight.videoId,
      highlight.startOffsetSec,
      highlight.outcome,
      highlight.endOffsetSec
    )
  }, [])
  const renderHighlight = useCallback(
    (highlight: PlayerHighlight) => (
      <HighlightRow highlight={highlight} onOpen={openHighlight} />
    ),
    [openHighlight]
  )
  const { loadMore } = highlights
  const readMoreHighlights = useCallback(() => {
    loadMore().catch(() => undefined)
  }, [loadMore])

  // The name slides up into the header as the card goes under it, the way a
  // team's does. Until the request lands, the name the tapped row showed is
  // what goes up there: it is the same name, and a header that appears half a
  // second late reads as the page having jumped.
  const publicName =
    savedName?.userId === userId
      ? canManage === true
        ? savedName.name
        : savedName.publicName
      : player?.name
  const shown =
    tab === 'settings' && rosterManager === true && !privateNameDenied
      ? (privateName ?? publicName ?? title ?? '')
      : (publicName ?? (privateNameDenied ? '' : title) ?? '')
  // What a guardian invitation or request, or taking them off the team,
  // names the player by: the name the server gives the page, even where a
  // roster manager's Settings header shows the private one.
  const shortShown = publicName ?? (privateNameDenied ? '' : title) ?? ''
  const head = usePinnedHandoff()
  const { handoff } = head
  const progress = handoff.progress
  const avatarUrl = player?.avatarUrl
  useHeaderHandoff(
    useMemo(
      () => (
        <HandoffView progress={progress} style={styles.headerHandoff}>
          <PersonEmblem
            userId={userId}
            name={shown}
            uri={avatarUrl}
            size={1.75}
          />
          <Text style={styles.headerName} numberOfLines={1}>
            {shown}
          </Text>
        </HandoffView>
      ),
      [
        progress,
        styles.headerHandoff,
        styles.headerName,
        avatarUrl,
        shown,
        userId
      ]
    )
  )

  // A screen re-used for a second player must not keep the first one's pages,
  // or the first one's filter: a division the new player never played in is not
  // a narrowing anybody asked for. The stack unmounts between two players
  // today, so this has nothing to undo — and a list that silently appended
  // somebody else's highlights would be very hard to see and impossible to
  // explain.
  //
  // On the first render there is nothing to forget, and clearing then would
  // throw away the filter the address arrived with.
  const showing = useRef(userId)
  useEffect(() => {
    if (showing.current === userId) return
    showing.current = userId
    setPlayer(undefined)
    messageTold.current = false
    setMessageDrawn(undefined)
    setMessageFailed(undefined)
    setWithoutVideo(0)
    setStats(undefined)
    setError(undefined)
    setDenied(false)
    setFilter(startingFilter(undefined, forTeam))
    setVideoFilter(startingFilter(undefined, forTeam))
  }, [userId, forTeam])

  // A name or a photo changed on Account, pushed over this page.
  const reveals = useSceneReveals()
  useEffect(() => {
    let cancelled = false
    client
      .player(userId, forTeam)
      .then(loaded => {
        if (!cancelled) {
          // A read that failed on an earlier return is not this one's.
          setError(undefined)
          setDenied(false)
          const saved = savedPlayer.current
          setPlayer(
            saved?.userId === userId
              ? {
                  ...loaded,
                  name: saved.profileName,
                  bats: saved.entry.bats,
                  throws: saved.entry.throws
                }
              : loaded
          )
        }
      })
      .catch((caught: unknown) => {
        if (cancelled) return
        if (
          caught instanceof HttpError &&
          (caught.status === 404 || caught.status === 403)
        )
          setDenied(true)
        else
          setError(
            caught instanceof Error
              ? caught.message
              : lstrings.player_cannot_load
          )
      })
    return () => {
      cancelled = true
    }
  }, [client, userId, forTeam, reveals])

  // Their figures, for whichever games the filter is on. Asked for again when
  // the filter changes rather than added up here: the arithmetic has one home,
  // and it is the one that was measured against published box scores.
  useEffect(() => {
    let cancelled = false
    setLoadingStats(true)
    client
      .playerStats(userId, { ...filter, advanced: true })
      .then(loaded => {
        if (cancelled) return
        setStats(loaded)
        setAnswered(filter)
      })
      .catch(() => {
        if (!cancelled) setStats(undefined)
      })
      .finally(() => {
        if (!cancelled) setLoadingStats(false)
      })
    return () => {
      cancelled = true
    }
  }, [client, userId, filter])

  const handedness = player == null ? undefined : battingLine(player)
  const applyVideoFilter = (next: StatFilter): void => {
    setVideoFilter(next)
    onVideoFilter?.(next)
  }

  // The card scrolls away and the pills pin under the header, as a team's
  // do; a selected tab starts directly under them. Every tab starts at its
  // top, so nothing waits on data: the card and the tab are measured again
  // as what loads changes their height.
  const { pinned, selectTab } = usePinnedTabs({
    head,
    ready: true,
    tab: shownTab,
    anchorOnRow: false
  })
  // Told as a box under the pills starts to ease its height: the phone's head
  // then sizes its room once, not on every frame (none on the web).
  const handleContentEase = pinned.content.ease
  const handleCardEase = pinned.cardBand.ease

  // What the page draws of its reads. With Reduce Motion on, a part of the
  // card that comes or goes moves all that is under it, so everything drawn
  // waits for the page to have faded out; the error's line, for the tab
  // alone to have.
  const reduced = useMotionPreference(true)
  // The Message row comes to a card already on show, so with Reduce Motion on
  // the card has none until its button has told what it draws, even one that
  // has it from the start. With motion on the row eases in by itself, and is
  // none of the card's to say.
  const messageRow =
    player == null || props.onOpenChat == null
      ? 'none'
      : (messageDrawn ?? (reduced && !messageTold.current ? 'none' : undefined))
  const page = useFadedChange(
    {
      handedness,
      asks: asksToGuard,
      message: messageRow,
      messageFailed,
      askError,
      error,
      stats,
      answered,
      loadingStats
    },
    JSON.stringify([
      handedness != null,
      asksToGuard,
      messageRow ?? 'none',
      messageFailed ?? false,
      askError
    ]),
    // Motion turned off with the row there: it is now the card's to say, and
    // is what it was.
    String(messageRow == null)
  )
  const card = page.value
  const tabFade = useFadedChange(
    {
      error: card.error,
      stats: card.stats,
      answered: card.answered,
      loadingStats: card.loadingStats
    },
    String(card.error != null),
    `${shownTab} ${page.key}`
  )
  const drawn = tabFade.value
  const drawnStats = drawn.stats
  const narrowed = isNarrowed(drawn.answered)
  // What the Stats tab's cards show, but for the view: the block they fade
  // in and out as, with Reduce Motion on, holds the pills that switch it.
  const cardsShow =
    drawnStats != null
      ? `${shownKey(drawnStats, 'batting')}/${shownKey(drawnStats, 'pitching')}`
      : drawn.loadingStats
        ? 'loading'
        : 'none'
  // The tables follow the pill in a render of their own, which a new tap can
  // interrupt: a year of games is slow to draw, and the pill answers at once.
  const view = useDeferredValue(advanced)
  const tables = useFadedChange(view, String(view), cardsShow)
  // With Reduce Motion on, a new one for each change, which stands at once.
  const anew = (part: string, state: string | boolean): string =>
    reduced ? `${part} ${state}` : part
  const columnGap = columnSpace(theme)
  // Between the stats cards: on a phone, the page's side margin.
  const cardGap =
    breakpoint === 'phone'
      ? theme.rem(edgeMarginRem(theme, breakpoint))
      : styles.section.gap
  const scope = scopeOf(drawnStats, filter, player?.teams)

  /** A stats card's title, with the pill that switches both cards' view. */
  const tableTitle = (kind: 'batting' | 'pitching'): React.ReactElement => {
    const line = drawnStats?.[kind]
    const pill = line != null && statsViewOf([line], true) === 'advanced'
    return (
      <View style={styles.cardTitleRow}>
        <Text style={styles.cardTitle}>
          {kind === 'batting'
            ? lstrings.player_batting
            : lstrings.player_pitching}
        </Text>
        <CrossFade
          id={pill ? 'pill' : 'none'}
          anchor="end"
          style={styles.cardTitlePill}
        >
          {pill && (
            <HeaderPill action={advancedPill(kind, advanced, setAdvanced)} />
          )}
        </CrossFade>
      </View>
    )
  }
  const statsTable = (
    kind: 'batting' | 'pitching',
    of: PlayerStats
  ): React.ReactElement => (
    <View key={anew('table', tables.key)}>
      <PlayerStatsTable
        stats={of}
        kind={kind}
        view={tables.value ? 'advanced' : 'simple'}
        onEase={handleContentEase}
      />
    </View>
  )

  return (
    <Screen
      {...pinned.screen}
      pagedList
      contentStyle={denied && styles.unavailablePage}
    >
      {/*
        A player who can no longer be seen, or can again: the page and the
        words that stand for it fade into each other. It holds the column's
        top margin too, so its bands are where they would be in the column.
      */}
      <Reveal
        still
        shown={!denied}
        gapBefore={columnGap}
        style={{ gap: columnGap }}
      >
        <CardBand part={pinned.cardBand}>
          <Card>
            <Animated.View style={[styles.identity, page.style]}>
              <View style={styles.identityTop}>
                <PersonEmblem
                  userId={userId}
                  name={shown}
                  uri={player?.avatarUrl}
                  size={3.5}
                />
                <View style={styles.identityText}>
                  <Text style={styles.playerName}>{shown}</Text>
                  {/*
                Only when there is something to say. `B: —` claims we looked and
                found nothing; a missing line claims nothing at all, which is
                what an empty column actually means.
              */}
                  <Reveal
                    key={anew('hands', card.handedness != null)}
                    onEase={handleCardEase}
                    shown={card.handedness != null}
                    gapBefore={styles.identityText.gap}
                  >
                    <Text style={styles.playerMeta}>{card.handedness}</Text>
                  </Reveal>
                  <Reveal
                    key={anew('asks', card.asks)}
                    onEase={handleCardEase}
                    shown={card.asks}
                    resizes
                    gapBefore={styles.identityText.gap}
                  >
                    {player != null && viewer != null && (
                      <GuardianRequest
                        client={client}
                        playerUserId={player.userId}
                        playerName={shortShown}
                        viewerId={viewer.userId}
                        error={card.askError}
                        onError={setAskError}
                      />
                    )}
                  </Reveal>
                </View>
                {settingsShown && (
                  <SettingsGear
                    label="Player settings"
                    onPress={() => {
                      selectTab('settings')
                      setTab('settings')
                      onTab?.('settings')
                    }}
                  />
                )}
              </View>
              {props.onOpenChat != null && player != null && (
                <PersonMessageButton
                  key={player.userId}
                  client={client}
                  userId={player.userId}
                  name={shortShown}
                  onOpenChat={props.onOpenChat}
                  row={{
                    gapBefore: styles.identity.gap,
                    style: styles.identityAction
                  }}
                  onDrawn={drawnRow => {
                    messageTold.current = true
                    setMessageDrawn(drawnRow)
                  }}
                  shown={card.message}
                  onFailed={setMessageFailed}
                  failureShown={card.messageFailed}
                />
              )}
            </Animated.View>
          </Card>
        </CardBand>

        <PillBand part={pinned.pillBand}>
          <Animated.View style={page.style}>
            <PillTabs
              tabs={tabs}
              selected={shownTab}
              onSelect={next => {
                selectTab(next)
                setTab(next)
                onTab?.(next)
              }}
              size="compact"
              dense={tabs.length >= 5}
              accessibilityLabel={lstrings.player_sections}
            />
          </Animated.View>
        </PillBand>

        <Reveal
          onEase={handleContentEase}
          shown={drawn.error != null}
          gapAfter={columnGap}
        >
          <Animated.View style={page.style}>
            <Text style={styles.error}>{drawn.error}</Text>
          </Animated.View>
        </Reveal>

        <TabPages
          page={shownTab}
          index={tabs.findIndex(item => item.id === shownTab)}
        >
          <PinnedContent
            key={shownTab}
            part={pinned.content}
            testID="playerTabContent"
          >
            <Animated.View style={page.style}>
              <Animated.View style={[styles.tabContent, tabFade.style]}>
                {shownTab === 'videos' && (
                  <View style={styles.section}>
                    <View style={styles.pillRow}>
                      <Button
                        label={
                          stats == null && player == null
                            ? lstrings.player_filter
                            : filterName(stats, videoFilter, player?.teams)
                        }
                        accessibilityLabel={lstrings.player_videos_filter}
                        icon="filter_alt"
                        kind="secondary"
                        compact
                        onPress={() => {
                          setFiltering('videos')
                        }}
                      />
                    </View>
                    <PagedList
                      data={highlights.rows}
                      keyOf={highlightKey}
                      renderItem={renderHighlight}
                      estimatedItemSize={HIGHLIGHT_ROW_HEIGHT}
                      separator={ROW_GAP}
                      empty={
                        highlights.loading ? (
                          <Card>
                            <Text style={styles.muted}>
                              {lstrings.player_loading}
                            </Text>
                          </Card>
                        ) : highlights.failed ? null : (
                          // A first page that could not be read lands here too:
                          // the hero card and the stats are still worth showing.
                          <Card>
                            <Text style={styles.muted}>
                              {withoutVideo > 0
                                ? lstrings.player_videos_none_recorded
                                : isNarrowed(videoFilter)
                                  ? lstrings.player_videos_filter_empty
                                  : lstrings.player_videos_empty}
                            </Text>
                            {isNarrowed(videoFilter) && (
                              <Button
                                label={lstrings.player_filter_clear}
                                kind="secondary"
                                onPress={() => {
                                  applyVideoFilter({})
                                }}
                              />
                            )}
                          </Card>
                        )
                      }
                      footer={<PagedListEnd list={highlights} />}
                      onEndReached={readMoreHighlights}
                    />
                  </View>
                )}

                {shownTab === 'walkup' && forTeam != null && (
                  <View style={styles.section}>
                    <WalkUpTab
                      client={client}
                      teamId={forTeam}
                      userId={userId}
                      music={music}
                      resolve={walkUp?.resolve}
                      onPick={
                        walkUp?.onPick == null
                          ? undefined
                          : song => {
                              walkUp.onPick?.(song, shown)
                            }
                      }
                      fadeAppleMusic={walkUp?.fadeAppleMusic}
                    />
                  </View>
                )}

                {shownTab === 'teams' && (
                  <View style={styles.section}>
                    <PlayerTeamsTab
                      teams={player?.teams}
                      onOpenTeam={onOpenTeam}
                    />
                  </View>
                )}

                {shownTab === 'settings' && (
                  <View style={styles.section}>
                    {settingsPending ? (
                      <Text style={styles.muted}>
                        {lstrings.common_loading}
                      </Text>
                    ) : canManage === true ? (
                      <PlayerSettingsTab
                        client={client}
                        teamId={forTeam}
                        userId={userId}
                        fullNames={rosterManager === true}
                        onSaved={(hands, entry) => {
                          if (entry == null) {
                            // How they bat and throw is on the card above; keep it true.
                            setPlayer(held =>
                              held == null
                                ? held
                                : {
                                    ...held,
                                    bats: hands.bats,
                                    throws: hands.throws
                                  }
                            )
                            return
                          }
                          // The page draws the name the server gives it, which
                          // only the server can write: the saved entry's until the
                          // player is read again.
                          const saved = {
                            userId,
                            entry,
                            profileName: entry.shortName
                          }
                          savedPlayer.current = saved
                          // A full name only for this viewer keeps the public label
                          // beside it; any other name the page is given is public.
                          const publicOf = (name: string): string =>
                            entry.compactName ?? name
                          setSavedName({
                            userId,
                            name: entry.shortName,
                            publicName: publicOf(entry.shortName)
                          })
                          // Should the server never answer, the page's own name: a
                          // full one is the entry's, and otherwise the saved parts
                          // in the entry's format, written alone as the roster
                          // writes every name, or what the page drew before.
                          const pageName =
                            entry.nameFormat === 'full'
                              ? entry.shortName
                              : entry.nameDetails != null
                                ? formatName(
                                    { id: entry.userId, ...entry.nameDetails },
                                    entry.nameFormat ??
                                      DEFAULT_PLAYER_NAME_PRIVACY
                                  )
                                : player?.name
                          const named = (name: string): void => {
                            saved.profileName = name
                            if (savedPlayer.current !== saved) return
                            setSavedName({
                              userId,
                              name,
                              publicName: publicOf(name)
                            })
                            setPlayer(held =>
                              held == null ? held : { ...held, name }
                            )
                          }
                          client
                            .player(userId, forTeam)
                            .then(({ name }) => {
                              named(name)
                            })
                            .catch(() => {
                              if (pageName != null) named(pageName)
                            })
                          props.onSettingsSaved?.(entry)
                          if (entry.nameDetails != null) {
                            privateNameGeneration.current++
                            setPrivateNameDenied(false)
                            setPrivateName(
                              rosterFullName({
                                id: entry.userId,
                                ...entry.nameDetails
                              })
                            )
                          }
                          // How they bat and throw is on the card above; keep it true.
                          setPlayer(held =>
                            held == null
                              ? held
                              : {
                                  ...held,
                                  name: saved.profileName,
                                  bats: entry.bats,
                                  throws: entry.throws
                                }
                          )
                        }}
                      />
                    ) : null}
                    {!settingsPending && invitesGuardians && (
                      <GuardianInvite
                        client={client}
                        teamId={inviteAs === 'team' ? forTeam : undefined}
                        playerUserId={player?.userId ?? userId}
                        playerName={shortShown}
                      />
                    )}
                    {
                      // Staff edit anyone's roles. The player edits the roles they
                      // hold themselves, on their own page.
                      forTeam != null &&
                        (coachesTeam(roles, forTeam) || ownPlayer) && (
                          <PlayerTeamRoles
                            client={client}
                            teamId={forTeam}
                            userId={player?.userId ?? userId}
                            onChanged={onRolesChanged}
                          />
                        )
                    }
                    {
                      // Last: taking them off the team, for its administrators alone.
                      forTeam != null &&
                        removesFromTeam &&
                        teamName != null && (
                          <PlayerRemoveFromTeam
                            client={client}
                            teamId={forTeam}
                            teamName={teamName}
                            userId={player?.userId ?? userId}
                            shortName={shortShown}
                            onRemoved={notice => {
                              onRemovedFromTeam?.(forTeam, teamName, notice)
                            }}
                          />
                        )
                    }
                  </View>
                )}

                {shownTab === 'stats' && (
                  <View style={styles.section}>
                    <View style={styles.filterRow}>
                      <CrossFade id={scope} style={styles.scopeBox}>
                        <Text style={styles.scope}>{scope}</Text>
                      </CrossFade>
                      <Button
                        label={filterName(drawnStats, filter, player?.teams)}
                        accessibilityLabel="Filter stats"
                        icon="filter_alt"
                        kind="secondary"
                        compact
                        onPress={() => {
                          setFiltering('stats')
                        }}
                      />
                    </View>

                    {/*
                Each card grows in and shrinks out as a filter, or a read,
                adds or drops it. With Reduce Motion on, the old cards fade out
                as the new ones fade in, rather than moving what is below one.
                Each ease is told to the pinned head (`onEase`), which sizes its
                room once, not every frame.
              */}
                    <ReducedCrossFade
                      key={anew('cards', page.key)}
                      shows={cardsShow}
                      style={{ gap: cardGap }}
                      testID="player-stats-cards"
                    >
                      <Reveal
                        onEase={handleContentEase}
                        shown={cardsShow === 'loading'}
                        gapAfter={cardGap}
                      >
                        <Card>
                          <Text style={styles.muted}>
                            {lstrings.player_loading}
                          </Text>
                        </Card>
                      </Reveal>

                      <Reveal
                        growsOnceDrawn
                        onEase={handleContentEase}
                        shown={
                          drawnStats != null &&
                          drawnStats.batting == null &&
                          drawnStats.pitching == null
                        }
                        gapAfter={cardGap}
                      >
                        <Card>
                          {/*
                      Two different silences. "Nothing under this filter" is a
                      narrowing the reader chose and can undo; "no stats yet"
                      is about the player. Saying the second when the first is
                      true reads as a boy with twelve games having none. Said
                      of the filter these stats answer, not the one asked for:
                      cleared, it still says the first until the answer comes.
                    */}
                          <Text style={styles.muted}>
                            {narrowed
                              ? lstrings.player_filter_empty
                              : lstrings.player_stats_empty}
                          </Text>
                          {narrowed && (
                            <Button
                              label={lstrings.player_filter_clear}
                              kind="secondary"
                              onPress={() => {
                                setFilter({})
                                onFilter?.({})
                              }}
                            />
                          )}
                        </Card>
                      </Reveal>

                      <Reveal
                        growsOnceDrawn
                        onEase={handleContentEase}
                        shown={drawnStats?.batting != null}
                        gapAfter={cardGap}
                      >
                        <Card>
                          {tableTitle('batting')}
                          {/* Its height moves the pitching card, not its own title. */}
                          <Animated.View style={tables.style}>
                            {drawnStats != null &&
                              statsTable('batting', drawnStats)}
                          </Animated.View>
                        </Card>
                      </Reveal>

                      {/*
                  A card that says why it is empty, rather than one that is not
                  there: a pitcher with no plate appearances and a pitcher we
                  have no figures for look identical when the card is simply
                  dropped.
                */}
                      <Reveal
                        growsOnceDrawn
                        onEase={handleContentEase}
                        shown={
                          drawnStats != null &&
                          drawnStats.batting == null &&
                          drawnStats.pitching != null
                        }
                        gapAfter={cardGap}
                      >
                        <Card>
                          <Text
                            style={[styles.cardTitle, styles.cardTitleAlone]}
                          >
                            {lstrings.player_batting}
                          </Text>
                          <Text style={styles.muted}>
                            {lstrings.player_no_batting}
                          </Text>
                        </Card>
                      </Reveal>

                      <Reveal
                        growsOnceDrawn
                        onEase={handleContentEase}
                        shown={drawnStats?.pitching != null}
                        gapBefore={cardGap}
                      >
                        <Animated.View style={tables.style}>
                          <Card>
                            {tableTitle('pitching')}
                            {drawnStats != null &&
                              statsTable('pitching', drawnStats)}
                          </Card>
                        </Animated.View>
                      </Reveal>
                    </ReducedCrossFade>
                  </View>
                )}
              </Animated.View>
            </Animated.View>
          </PinnedContent>
        </TabPages>
        <PinnedSpacer part={pinned.spacer} />
      </Reveal>
      {/* Centred in the window, clear of the page's margins. */}
      <Reveal
        still
        shown={denied}
        boxStyle={styles.unavailableRoom}
        style={styles.unavailableRoom}
      >
        <View testID="Player unavailable" style={styles.unavailable}>
          <Text accessibilityRole="header" style={styles.unavailableTitle}>
            {lstrings.player_unavailable}
          </Text>
          <Text style={styles.unavailableBody}>
            {lstrings.player_unavailable_body}
          </Text>
          {onBack != null && (
            <Button
              label={lstrings.common_back}
              kind="secondary"
              onPress={onBack}
            />
          )}
        </View>
      </Reveal>

      {/* Kept while hidden, so it fades out as it came. */}
      <StatFilterModal
        visible={filtering != null && stats != null && !denied}
        options={stats?.options ?? NO_OPTIONS}
        filter={filtering === 'videos' ? videoFilter : filter}
        onApply={next => {
          setFiltering(undefined)
          if (filtering === 'videos') {
            applyVideoFilter(next)
            return
          }
          setFilter(next)
          onFilter?.(next)
        }}
        onClose={() => {
          setFiltering(undefined)
        }}
      />
    </Screen>
  )
}

/**
 * Where a tab's filter starts: what the address or the tap asked for wins;
 * otherwise the team the page was opened for; otherwise a career.
 */
function startingFilter(
  asked: StatFilter | undefined,
  forTeam: string | undefined
): StatFilter {
  if (asked != null && isNarrowed(asked)) return asked
  return forTeam == null ? {} : { teamId: forTeam }
}

function isNarrowed(filter: StatFilter): boolean {
  return (
    filter.divisionId != null || filter.teamId != null || filter.year != null
  )
}

/** `12 games · Spring 2026`, or just the games for a career. */
function scopeOf(
  stats: PlayerStats | undefined,
  filter: StatFilter,
  teams?: PlayerTeam[]
): string {
  const named = filterName(stats, filter, teams)
  if (stats == null) return named
  const games =
    stats.games === 1
      ? lstrings.player_one_game
      : sprintf(lstrings.player_games, String(stats.games))
  return sprintf(lstrings.player_stats_scope, games, named)
}

/**
 * `Spring 2026`, `Hawks`, `2025`, or `Career`. A team or division the player
 * has no figures for yet is named from their teams instead.
 */
function filterName(
  stats: PlayerStats | undefined,
  filter: StatFilter,
  teams: PlayerTeam[] = []
): string {
  // A division renamed or re-imported since the link was sent is a filter with
  // no name left. Saying so beats `12 games · ` with nothing after it.
  return filter.divisionId != null
    ? (stats?.options.divisions.find(
        division => division.divisionId === filter.divisionId
      )?.name ??
        teams.find(team => team.divisionId === filter.divisionId)
          ?.divisionName ??
        lstrings.player_filter_unknown)
    : filter.teamId != null
      ? (stats?.options.teams.find(team => team.teamId === filter.teamId)
          ?.name ??
        teams.find(team => team.teamId === filter.teamId)?.teamName ??
        lstrings.player_filter_unknown)
      : filter.year != null
        ? String(filter.year)
        : lstrings.player_filter_career
}

/** One play they are credited on, which opens the game's video at it. */
const HighlightRow = memo(function HighlightRow(props: {
  highlight: PlayerHighlight
  onOpen: (highlight: PlayerHighlight) => void
}): React.ReactElement {
  const { highlight, onOpen } = props
  return (
    <View testID={`player-highlight-${highlight.eventId}`}>
      <Card>
        <GameRow
          first={highlight.teamName ?? ''}
          second={highlight.outcome}
          detail={exactDateTime(highlight.playAt)}
          posterUrl={highlight.stillUrl}
          onPress={() => {
            onOpen(highlight)
          }}
        />
      </Card>
    </View>
  )
})

const getStyles = cacheStyles((theme: Theme) => ({
  pillRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end'
  },
  filterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.rem(theme.spaceSmRem)
  },
  scopeBox: { flex: 1 },
  scope: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  cardTitle: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    fontWeight: '600',
    color: theme.primaryTextColor
  },
  cardTitleAlone: { marginBottom: theme.rem(theme.spaceSmRem) },
  // As tall as its pill, with or without one.
  cardTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.rem(theme.spaceSmRem),
    minHeight: theme.rem(HEADER_PILL_REM),
    marginBottom: theme.rem(theme.spaceSmRem)
  },
  // The pill's taller target overhangs the row. Its place keeps that height
  // without one, so a pill that goes fades out where it stood.
  cardTitlePill: {
    minHeight: HEADER_PILL_TARGET,
    marginVertical: (theme.rem(HEADER_PILL_REM) - HEADER_PILL_TARGET) / 2
  },
  // The gaps of the view that holds a tab (`PinnedContent`), inside it.
  tabContent: {
    gap: theme.rem(theme.spaceLgRem)
  },
  headerHandoff: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceXsRem)
  },
  headerName: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.0625),
    fontWeight: '700',
    color: theme.headerTextColor,
    textAlign: 'center'
  },
  section: {
    gap: theme.rem(theme.spaceMdRem)
  },
  identity: {
    gap: theme.rem(theme.spaceMdRem)
  },
  identityTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: theme.rem(theme.spaceMdRem)
  },
  identityText: {
    flex: 1,
    gap: theme.rem(0.125)
  },
  // The Message pill, on a line of its own at the card's bottom right, under
  // the gear.
  identityAction: {
    marginTop: theme.rem(theme.spaceSmRem)
  },
  playerName: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.5),
    fontWeight: '700',
    letterSpacing: theme.rem(-0.02),
    color: theme.primaryTextColor
  },
  playerMeta: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  muted: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.dangerColor
  },
  // As tall as the window, for the words that stand for the page.
  unavailablePage: { flexGrow: 1 },
  unavailableRoom: { flexGrow: 1, justifyContent: 'center' },
  unavailable: {
    alignItems: 'center',
    gap: theme.rem(theme.spaceMdRem),
    paddingVertical: theme.rem(theme.spaceXlRem)
  },
  unavailableBody: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor,
    textAlign: 'center'
  },
  unavailableTitle: {
    fontFamily: theme.boldTextFont,
    fontSize: theme.rem(1.25),
    fontWeight: '700',
    color: theme.primaryTextColor,
    textAlign: 'center'
  }
}))
