import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  ActivityIndicator,
  FlatList,
  Platform,
  Text,
  useWindowDimensions,
  View
} from 'react-native'

import type { HomeTeam, TeamStationClient } from '../../common/api'
import { HttpError } from '../../common/errors'
import { asPublicGroup } from '../../common/publicGroups'
import { Button } from '../components'
import { Expanding, useBulkChanges, useKept } from '../components/Expanding'
import { GroupSearchCard } from '../components/GroupSearchCard'
import { Modal } from '../components/Modal'
import { PickerHeader } from '../components/PickerScene'
import { SEARCH_FIELD_HEIGHT, SearchField } from '../components/SearchField'
import { StateCrossFade } from '../components/StateCrossFade'
import { ENTER_MS, EXIT_MS } from '../components/stateMotion'
import { useMotionPreference } from '../components/useMotionPreference'
import { lstrings, sprintf } from '../locales/strings'
import { useInsets } from '../platform/safeArea'
import { affiliationLine } from '../screens/affiliationLine'
import { dismissKeyboard } from '../screens/SearchDock'
import {
  SEARCH_FIELD_GAP,
  SearchFieldClearance,
  SearchFieldDock,
  searchFieldOnTop
} from '../screens/SearchFieldDock'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import type { PracticeTeam } from './practiceGame'

/** The content's widest, as the game form's team selector has it. */
const COLUMN_REM = 36

/** A team the person is a member of, directly or through its division or league. */
export type MemberTeam = Extract<HomeTeam, { source: 'member' }>

/** The person's own teams, as far as they have been read. */
export interface MemberTeams {
  status: 'loading' | 'ready' | 'failed'
  /** Absent until something has been read, from the phone or the server. */
  list?: MemberTeam[]
}

/**
 * Nothing, for a team's page that has no copy to read with no signal: the
 * games a phone keeps hold their teams' rosters and not their pages, and the
 * list has the name and the logo. Any other failure stays one.
 */
function unlessOffline(error: unknown): undefined {
  if (error instanceof HttpError && error.code === 'offline') return undefined
  throw error
}

interface PracticeTeamSceneProps {
  client: TeamStationClient
  title: string
  /** Kept drawn and closed by this, so it slides back down. */
  visible: boolean
  /** Counts the openings: each starts with an empty search. */
  opening: number
  teams: MemberTeams
  /** The team on the other side, which is not offered. */
  otherId?: string
  onRetry: () => void
  onPick: (team: PracticeTeam) => void
  onClose: () => void
}

/**
 * Practice Scoring's team search: the teams the person is a member of, in a
 * scene that slides up over the setup screen, laid out as the game form's
 * `TeamSelectorScene`. Typing filters by name on the device. A picked team
 * is read whole, its roster with it, before the scene closes; Cancel changes
 * nothing.
 */
export function PracticeTeamScene(
  props: PracticeTeamSceneProps
): React.ReactElement {
  const reduced = useMotionPreference(true)
  return (
    <Modal
      visible={props.visible}
      animationType={reduced ? 'fade' : 'slide'}
      presentationStyle="fullScreen"
      onRequestClose={props.onClose}
    >
      <TeamSearch key={props.opening} {...props} />
    </Modal>
  )
}

function TeamSearch({
  client,
  title,
  visible,
  teams,
  otherId,
  onRetry,
  onPick,
  onClose
}: PracticeTeamSceneProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const insets = useInsets()
  const window = useWindowDimensions()
  const [query, setQuery] = useState('')
  const [dockHeight, setDockHeight] = useState(SEARCH_FIELD_HEIGHT)
  /** The picked team, while it is read. */
  const [busyId, setBusyId] = useState<string>()
  /** The picked team that could not be read. */
  const [failed, setFailed] = useState<MemberTeam>()
  const picking = useRef(false)
  // Closed, it is still drawn while it slides away: it takes no pick then,
  // and a team that answers after that was not chosen.
  const open = useRef(visible)
  open.current = visible
  useEffect(
    () => () => {
      open.current = false
    },
    []
  )

  const picked = useRef(onPick)
  picked.current = onPick
  const pick = useCallback(
    async (team: MemberTeam): Promise<void> => {
      if (picking.current || !open.current) return
      picking.current = true
      setFailed(undefined)
      setBusyId(team.id)
      try {
        const [detail, roster, answer] = await Promise.all([
          client.teamBrief(team.id).catch(unlessOffline),
          client.roster(team.id),
          // Not read, the game is played as with a placeholder.
          client.teamRules(team.id).catch(() => undefined)
        ])
        if (!open.current) return
        const divisions = detail?.participatingDivisions ?? []
        picked.current({
          id: team.id,
          name: detail?.group.name ?? team.name,
          logoUrl: detail == null ? team.logoUrl : detail.group.imageUrl,
          affiliations: affiliationLine(
            detail == null
              ? [team.record?.divisionName ?? '']
              : [
                  ...divisions.map(division => division.name),
                  ...detail.group.parentNames,
                  ...divisions.flatMap(division => division.parentNames)
                ]
          ),
          placeholder: false,
          roster,
          ...(answer == null ? {} : { rules: answer.rules })
        })
      } catch {
        if (!open.current) return
        picking.current = false
        setBusyId(undefined)
        setFailed(team)
      }
    },
    [client]
  )
  const handlePick = useCallback(
    (team: MemberTeam): void => {
      pick(team).catch(() => undefined)
    },
    [pick]
  )

  const { list, status } = teams
  const words = query.trim()
  const shown = useMemo(() => {
    const typed = words.toLowerCase()
    return (list ?? []).filter(
      team => team.id !== otherId && team.name.toLowerCase().includes(typed)
    )
  }, [list, otherId, words])
  const bulk = useBulkChanges(shown.map(team => team.id))

  const top = searchFieldOnTop()
  const clearance = top ? undefined : (
    <SearchFieldClearance dockHeight={dockHeight} under={insets.bottom} />
  )
  // Over a list that shows, a failure is a line above it.
  const problem =
    list == null
      ? undefined
      : failed != null
        ? {
            message: sprintf(lstrings.practice_team_failed, failed.name),
            onRetry: () => {
              handlePick(failed)
            }
          }
        : status === 'failed'
          ? { message: lstrings.practice_teams_failed, onRetry }
          : undefined

  // The gap above the content is its own on a phone, where it scrolls away
  // under the bar. A failure line has it instead: it leaves the content once
  // the line knows its height and so grows, or for a frame the content rises.
  // The line's view outlives a retry that fails at once, and is not laid out
  // again: only its going forgets the height.
  const [laidOut, setLaidOut] = useState(false)
  const gap = top ? undefined : (
    <Expanding
      open={problem == null || !laidOut}
      ms={problem == null ? EXIT_MS : ENTER_MS}
      testID="practice-team-gap"
    >
      <View style={styles.gap} />
    </Expanding>
  )
  const message = (words: string): React.ReactElement => (
    <Text style={styles.message}>{words}</Text>
  )
  let state: string
  let body: React.ReactElement
  if (list == null && status === 'failed') {
    state = 'failed'
    body = (
      <Failure message={lstrings.practice_teams_failed} onRetry={onRetry} />
    )
  } else if (list == null) {
    state = 'loading'
    body = (
      <ActivityIndicator
        testID="Practice teams loading"
        color={theme.activeColor}
        style={styles.spinner}
      />
    )
  } else if (shown.length > 0) {
    state = `list:${bulk}`
    body = (
      <TeamList
        teams={shown}
        busyId={busyId}
        header={gap}
        footer={clearance}
        onPick={handlePick}
      />
    )
  } else if (words !== '') {
    state = 'noMatch'
    body = message(sprintf(lstrings.practice_no_match, words))
  } else if (list.length > 0) {
    state = 'noOthers'
    body = message(lstrings.practice_no_other_teams)
  } else {
    state = 'noTeams'
    body = message(lstrings.practice_no_teams)
  }

  const field = (
    <SearchField
      testID="Practice team search"
      placeholder={lstrings.practice_search_label}
      value={query}
      onChangeText={setQuery}
      autoCapitalize="words"
    />
  )
  // The dock centres a column of its own, wider than this one: its margins
  // end the field where the cards end.
  const dockSide =
    (Math.min(window.width, theme.rem(theme.maxContentWidthRem)) -
      Math.min(window.width, theme.rem(COLUMN_REM))) /
      2 +
    theme.rem(1)

  return (
    <View
      style={[styles.scene, { paddingTop: insets.top }]}
      testID="practice-team-search"
    >
      <PickerHeader
        title={title}
        cancel={lstrings.practice_search_cancel}
        onClose={onClose}
      />
      {top && <View style={[styles.column, styles.gapBelow]}>{field}</View>}
      <Expanding open={problem != null} appear resize wraps>
        {problem != null && (
          <FailureLine onLaidOut={setLaidOut}>
            <StateCrossFade id={problem.message}>
              <View
                testID="practice-team-problem"
                style={[
                  styles.column,
                  styles.gapBelow,
                  top && styles.underField
                ]}
              >
                <Failure {...problem} />
              </View>
            </StateCrossFade>
          </FailureLine>
        )}
      </Expanding>
      <StateCrossFade id={state} fill>
        {state.startsWith('list:') ? (
          body
        ) : (
          <View style={[styles.column, styles.underField]}>
            {gap}
            {body}
          </View>
        )}
      </StateCrossFade>
      {!top && (
        <SearchFieldDock
          bottom={insets.bottom + SEARCH_FIELD_GAP}
          active={visible}
          leaving={!visible}
          side={{ left: dockSide, right: dockSide }}
          field={field}
          onHeight={setDockHeight}
        />
      )}
    </View>
  )
}

/** Tells whether what it holds has laid out: no longer, once it has gone. */
function FailureLine({
  onLaidOut,
  children
}: {
  onLaidOut: (laidOut: boolean) => void
  children: React.ReactNode
}): React.ReactElement {
  useEffect(
    () => () => {
      onLaidOut(false)
    },
    [onLaidOut]
  )
  return (
    <View
      onLayout={() => {
        onLaidOut(true)
      }}
    >
      {children}
    </View>
  )
}

/** What could not be read, and Retry. */
function Failure({
  message,
  onRetry
}: {
  message: string
  onRetry: () => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    <View style={styles.failure}>
      <Text accessibilityRole="alert" style={styles.error}>
        {message}
      </Text>
      <Button
        label={lstrings.practice_retry}
        kind="secondary"
        onPress={onRetry}
      />
    </View>
  )
}

/**
 * The teams, a card each. A `FlatList` keeps each row its own view rather
 * than recycling it, so one that a search filters out can collapse in place.
 */
function TeamList({
  teams,
  busyId,
  header,
  footer,
  onPick
}: {
  teams: MemberTeam[]
  busyId?: string
  /** The gap above the first card, unless what is above the list has it. */
  header?: React.ReactElement
  footer?: React.ReactElement
  onPick: (team: MemberTeam) => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const rows = useKept(teams, team => team.id)
  // A row that came back grows in once, then: one first drawn as the list
  // scrolls to it, or drawn again after it was far away, stands at once.
  const arrived = useRef(new Set<string>())
  useEffect(() => {
    const timer = setTimeout(() => {
      arrived.current = new Set(teams.map(team => team.id))
    }, ENTER_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [teams])
  const renderItem = useCallback(
    ({ item: row }: { item: (typeof rows)[number] }) => (
      <TeamRow
        team={row.item}
        open={row.open}
        appear={row.appear && !arrived.current.has(row.key)}
        busy={busyId === row.key}
        onPick={onPick}
      />
    ),
    [busyId, onPick]
  )
  return (
    <FlatList
      testID="practice-team-list"
      style={styles.list}
      contentContainerStyle={styles.listColumn}
      data={rows}
      extraData={busyId}
      keyExtractor={row => row.key}
      renderItem={renderItem}
      initialNumToRender={12}
      windowSize={5}
      ListHeaderComponent={header}
      ListFooterComponent={footer}
      keyboardShouldPersistTaps="handled"
      {...(Platform.OS === 'web'
        ? {}
        : {
            onScrollBeginDrag: dismissKeyboard,
            automaticallyAdjustKeyboardInsets: true
          })}
    />
  )
}

const TeamRow = memo(function TeamRow({
  team,
  open,
  appear,
  busy,
  onPick
}: {
  team: MemberTeam
  open: boolean
  appear: boolean
  busy: boolean
  onPick: (team: MemberTeam) => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  return (
    // Outside the `Expanding`, which draws what it holds as it last was: a
    // card that collapses takes no press.
    <View
      style={{ pointerEvents: open ? 'auto' : 'none' }}
      aria-hidden={!open}
      accessibilityElementsHidden={!open}
      importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
    >
      <Expanding open={open} appear={appear}>
        <View style={styles.row}>
          <GroupSearchCard
            group={asPublicGroup({
              kind: 'team',
              id: team.id,
              name: team.name,
              imageUrl: team.logoUrl,
              locality: null
            })}
            detail={team.record?.divisionName ?? undefined}
            accessibilityLabel={team.name}
            busy={busy}
            onPress={() => {
              onPick(team)
            }}
          />
        </View>
      </Expanding>
    </View>
  )
})

const getStyles = cacheStyles((theme: Theme) => ({
  scene: { flex: 1, backgroundColor: theme.backgroundColor },
  column: {
    width: '100%',
    maxWidth: theme.rem(COLUMN_REM),
    alignSelf: 'center',
    paddingHorizontal: theme.rem(1),
    paddingTop: theme.rem(1)
  },
  // The gap under a field at the top, or under a failure line, is theirs, so
  // that it stays as the list scrolls beneath it.
  gapBelow: { paddingBottom: theme.rem(1) },
  underField: { paddingTop: 0 },
  gap: { height: theme.rem(1) },
  list: { flex: 1 },
  listColumn: {
    width: '100%',
    maxWidth: theme.rem(COLUMN_REM),
    alignSelf: 'center',
    paddingHorizontal: theme.rem(1),
    paddingBottom: theme.rem(1)
  },
  row: { paddingBottom: theme.rem(theme.spaceSmRem) },
  spinner: { paddingVertical: theme.rem(1.5) },
  message: {
    paddingVertical: theme.rem(1.5),
    textAlign: 'center',
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.35),
    color: theme.secondaryTextColor
  },
  failure: { alignItems: 'center', gap: theme.rem(theme.spaceSmRem) },
  error: {
    textAlign: 'center',
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.dangerColor
  }
}))
