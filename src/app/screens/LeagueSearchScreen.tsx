import React, { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Platform, Text, type TextInput, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import { MAX_RUN_LEAGUES } from '../../common/divisionScheduling'
import type { PublicGroup } from '../../common/publicGroups'
import type { SearchGroupResult } from '../../common/search/types'
import type {
  SearchSocket,
  SearchSocketResults,
  SearchSocketStatus
} from '../../common/searchSocket'
import {
  Button,
  Screen,
  StepHeader,
  useDockBottom,
  useScreenBottom
} from '../components'
import { GroupSearchCard } from '../components/GroupSearchCard'
import { InPlaceFade } from '../components/InPlaceFade'
import { CarriedFade, MoveScope } from '../components/Moved'
import { MovedReveal } from '../components/MovedReveal'
import { Reveal, useLeaving } from '../components/Reveal'
import { useSceneReveals, useSceneShown } from '../components/sceneShown'
import { useColumnSide } from '../components/Screen'
import { SEARCH_FIELD_HEIGHT, SearchField } from '../components/SearchField'
import { useTitleHandoff } from '../components/useTitleHandoff'
import {
  makeSearchSocket,
  SearchSocketFactoryContext
} from '../hooks/searchSocketFactory'
import {
  addRunLeague,
  hasRunRoom,
  openSchedulerRun,
  readRunLeagues,
  removeRunLeague,
  useSchedulerRun
} from '../scheduling/schedulerRun'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { AddedLeagues } from './AddedLeagues'
import { dismissKeyboard } from './SearchDock'
import {
  SearchFieldClearance,
  SearchFieldDock,
  searchFieldOnTop
} from './SearchFieldDock'
import { SEARCH_SIGNED_OUT_MESSAGE } from './SearchScreen'

const TITLE = 'Pick other leagues'
const idOf = (result: { id: string }): string => result.id

/** Said under a league that has no season to schedule. */
const NEEDS_SEASON = 'Needs a season first'
/** Whether it can join a run; an older server does not say it cannot. */
const canJoin = (result: SearchGroupResult): boolean =>
  result.hasSeason !== false
/** What stands under its name, which sets its card's height. */
const detailOf = (result: SearchGroupResult): string =>
  [result.associations, canJoin(result) ? '' : NEEDS_SEASON]
    .filter(Boolean)
    .join('\n')

/** A league found, as the search card draws a group. */
function cardGroup({ id, name, imageUrl }: SearchGroupResult): PublicGroup {
  return {
    id,
    kind: 'league',
    name,
    imageUrl,
    locality: null,
    startsOn: null,
    endsOn: null,
    timezone: 'UTC',
    external: false,
    parentNames: [],
    leagueId: null,
    leaguePictureUrl: null
  }
}

/** What the rows ask of their page, the same for its whole life. */
interface RowSteps {
  add: (league: SearchGroupResult) => void
  /** A league no longer found has left the page. */
  gone: (leagueId: string) => void
  handleOpen: (leagueId: string) => void
  handleRemove: (leagueId: string) => void
}

/**
 * A league found, in a card a tap on which adds it. Memoized: a letter typed
 * draws none of them, and an arrow key the two it moves between.
 */
const FoundLeague = React.memo(function FoundLeague({
  league,
  name,
  listed,
  fresh,
  gap,
  added,
  highlighted,
  disabled,
  steps
}: {
  league: SearchGroupResult
  /** Its name, with what tells it from another of that name. */
  name: string
  /** False as it goes. */
  listed: boolean
  fresh: boolean
  gap: number
  added: boolean
  /** Whether the keyboard is on it; undefined where there is none. */
  highlighted: boolean | undefined
  /** No league can be added now. */
  disabled: boolean
  steps: RowSteps
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const joins = canJoin(league)
  const detail = detailOf(league)
  return (
    <MovedReveal
      shown={listed}
      appear={fresh}
      gapBefore={gap}
      resizes
      // Drawing the answer to a search can hold a phone for the first frames of
      // the ease: it plays by the frames drawn, so nothing under it jumps.
      paced={Platform.OS !== 'web'}
      size={detail}
      onGone={() => {
        steps.gone(league.id)
      }}
    >
      {/* A longer line under its name makes it taller: one card fades into the
          other, whatever the motion setting, as the box around them eases. */}
      <InPlaceFade id={detail} stays>
        <GroupSearchCard
          group={cardGroup(league)}
          detail={detail}
          muted={!joins}
          accessibilityLabel={
            !joins
              ? `${name}, ${NEEDS_SEASON}`
              : added
                ? `${name}, added`
                : `Add ${name}`
          }
          highlighted={highlighted}
          disabled={!listed || !joins || added || disabled}
          onPress={() => {
            steps.add(league)
          }}
          action={
            joins && (
              <View style={styles.action}>
                <CarriedFade id={added ? 'added' : 'add'} anchor="end">
                  <Text style={added ? styles.added : styles.add}>
                    {added ? 'Added' : 'Add'}
                  </Text>
                </CarriedFade>
              </View>
            )
          }
        />
      </InPlaceFade>
    </MovedReveal>
  )
})

/**
 * Finds the leagues to schedule together with the Auto-Scheduler's own, among
 * those the person administers, over the search socket. A tap on one adds it,
 * in its current season. In a browser the arrows move through what was found
 * while the cursor stays in the field, and Enter adds the one highlighted.
 * The leagues added stand under the results. One with no season is listed, and
 * cannot be added.
 */
export function LeagueSearchScreen({
  client,
  leagueId,
  runSeasonId,
  onOpenLeague
}: {
  client: TeamStationClient
  /** The league whose Auto-Scheduler this is, which is never listed. */
  leagueId: string
  runSeasonId?: string
  onOpenLeague: (leagueId: string) => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(1)
  const handoff = useTitleHandoff(TITLE)
  const bottom = useDockBottom()
  const pageBottom = useScreenBottom()
  const side = useColumnSide()
  const shown = useSceneShown()
  const reveals = useSceneReveals()
  const makeSocket = useContext(SearchSocketFactoryContext)
  const run = useSchedulerRun(client, leagueId)
  const [text, setText] = useState('')
  const [socket, setSocket] = useState<SearchSocket>()
  const [status, setStatus] = useState<SearchSocketStatus>('connecting')
  const [answer, setAnswer] = useState<SearchSocketResults>()
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [revision, setRevision] = useState(0)
  /** The result the keyboard is on; the first until it moves. */
  const [picked, setPicked] = useState<string>()
  const [dockHeight, setDockHeight] = useState(SEARCH_FIELD_HEIGHT)
  const latest = useRef(0)
  const input = useRef<React.ComponentRef<typeof TextInput>>(null)
  // A browser has no keyboard to rise over: the field is on top, with the
  // cursor in it.
  const top = searchFieldOnTop()

  // Opened by its address, the run is not read yet; opened from the
  // Auto-Scheduler, it is.
  useEffect(() => {
    let active = true
    setLoadError('')
    openSchedulerRun(client, leagueId, runSeasonId).then(
      () => {
        readRunLeagues(client, leagueId)
      },
      () => {
        if (active) setLoadError('The leagues in this schedule could not load.')
      }
    )
    return () => {
      active = false
    }
  }, [client, leagueId, runSeasonId, revision])

  useEffect(() => {
    let made: SearchSocket
    try {
      if (makeSocket == null) throw new Error('No search socket')
      made = makeSearchSocket(makeSocket, client, true)
    } catch {
      // No address or no WebSocket here: searching needs a connection.
      setStatus('offline')
      return
    }
    setStatus(made.status)
    const stops = [
      made.onStatus(next => {
        setStatus(next)
        // As a REST call's 401 is handled.
        if (next === 'unauthorized') client.onSessionRefused?.()
      }),
      made.onResults(results => {
        // Only the latest ask is answered: one resent after a reconnect too.
        latest.current = Math.max(latest.current, results.seq)
        setAnswer(results)
        setError('')
      }),
      made.onError(refused => {
        setError(refused.message)
      })
    ]
    setSocket(made)
    return () => {
      for (const stop of stops) stop()
      made.close()
      setSocket(undefined)
    }
  }, [client, makeSocket])

  const empty = text.trim() === ''
  useEffect(() => {
    if (socket == null) return
    // Nothing asked yet and nothing to ask: no frame.
    if (empty && socket.latestSeq === 0) return
    latest.current = socket.search({
      text,
      location: null,
      mode: 'adminLeagues'
    })
    setError('')
    // Shown again after a league's page: asked afresh.
  }, [socket, text, empty, reveals])

  const focus = (): void => {
    if (!top) return
    const field = input.current as unknown as HTMLElement | null
    // Never scrolls the page sliding in to where the field will be.
    field?.focus({ preventScroll: true })
  }
  const focusNow = useRef(focus)
  focusNow.current = focus
  useEffect(() => {
    focusNow.current()
  }, [])

  const signedOut = status === 'unauthorized'
  const offline = status === 'offline' || signedOut
  const answered = answer?.seq === latest.current
  const found = useMemo(
    () =>
      empty || offline || answer == null
        ? []
        : answer.results.filter(
            (result): result is SearchGroupResult => result.kind === 'league'
          ),
    [answer, empty, offline]
  )
  const results = useMemo(
    () => found.filter(result => result.id !== leagueId),
    [found, leagueId]
  )
  /** The names more than one of them has. */
  const alike = useMemo(() => {
    const once = new Set<string>()
    const twice = new Set<string>()
    for (const { name } of results) (once.has(name) ? twice : once).add(name)
    return twice
  }, [results])
  const { entries, gone } = useLeaving(results, idOf)
  // Those the keyboard moves among.
  const choices = results.filter(canJoin)
  const at = Math.max(
    0,
    choices.findIndex(result => result.id === picked)
  )
  const isAdded = (id: string): boolean =>
    run.leagues.some(league => league.leagueId === id)
  const full = !hasRunRoom(run)
  const add = (result: SearchGroupResult): void => {
    addRunLeague(client, leagueId, {
      leagueId: result.id,
      name: result.name,
      imageUrl: result.imageUrl,
      detail: result.associations
    })
    // The cursor stays in the field, ready for the next league.
    focus()
  }
  // Enter's place among the results, which only a browser's keyboard has.
  const handleKey = (key: string): boolean => {
    if (!top || results.length === 0) return false
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      const next = at + (key === 'ArrowDown' ? 1 : -1)
      setPicked(choices[Math.min(choices.length - 1, Math.max(0, next))]?.id)
      return true
    }
    if (key !== 'Enter') return false
    // Until what was typed last is answered, the results on show are of what
    // was typed before it.
    const current = answer?.seq === latest.current
    const choice = choices.at(at)
    if (run.loaded && current && choice != null) add(choice)
    return true
  }
  const field = (
    <SearchField
      testID="League search field"
      placeholder="Search leagues you’re an admin of"
      value={text}
      onChangeText={next => {
        setText(next)
        setPicked(undefined)
      }}
      autoCapitalize="words"
      inputRef={input}
      onKey={handleKey}
    />
  )
  const alert = offline
    ? signedOut
      ? SEARCH_SIGNED_OUT_MESSAGE
      : 'Search needs a connection.'
    : ''
  const none =
    !offline && !empty && answered && error === '' && results.length === 0
  // What the line said last, for it to say while it goes.
  const nothing = useRef('')
  if (none)
    nothing.current =
      found.length > 0
        ? 'Already in this schedule.'
        : 'No league you administer matches.'
  // Whatever comes or goes above something else on the page.
  const arrangement = [
    empty,
    alert,
    error,
    loadError,
    none ? nothing.current : '',
    full && results.length > 0,
    results.map(result => `${result.id} ${detailOf(result)}`).join('\n'),
    run.leagues.map(league => league.leagueId).join(' ')
  ].join('\n')
  // Each row calls the latest of these through steps kept for the page's
  // life, so that a change draws only the rows it changes.
  const does = useRef({ add, client, gone, leagueId, onOpenLeague })
  does.current = { add, client, gone, leagueId, onOpenLeague }
  const [steps] = useState<RowSteps>(() => ({
    add: league => {
      does.current.add(league)
    },
    gone: id => {
      does.current.gone(id)
    },
    handleOpen: id => {
      does.current.onOpenLeague(id)
    },
    handleRemove: id => {
      const { client, leagueId } = does.current
      removeRunLeague(client, leagueId, id)
    }
  }))
  const said = useRef({ alert, error })
  if (alert !== '') said.current.alert = alert
  if (error !== '') said.current.error = error
  return (
    <View style={styles.fill}>
      <Screen
        onScroll={handoff.handleScroll}
        // As Search: a drag puts the keyboard away through the keyboard
        // controller, which the dock follows.
        onScrollBeginDrag={top ? undefined : dismissKeyboard}
      >
        <MoveScope style={styles.page} arrangement={arrangement}>
          <View ref={handoff.ref} collapsable={false}>
            <Text accessibilityRole="header" style={styles.title}>
              {TITLE}
            </Text>
          </View>
          <Text style={styles.meta}>
            Leagues you’re an admin of. Their divisions can be grouped with
            yours and scheduled together.
          </Text>
          {top && field}
          <Reveal shown={!offline && empty} gapBefore={gap}>
            <Text style={styles.meta}>
              Type a league’s name. Only leagues you administer are listed.
            </Text>
          </Reveal>
          <Reveal shown={alert !== ''} gapBefore={gap}>
            <Text accessibilityRole="alert" style={styles.meta}>
              {said.current.alert}
            </Text>
          </Reveal>
          <Reveal shown={!offline && error !== ''} gapBefore={gap}>
            <Text accessibilityRole="alert" style={styles.error}>
              {said.current.error}
            </Text>
          </Reveal>
          <Reveal shown={loadError !== ''} gapBefore={gap} style={styles.page}>
            <Text accessibilityRole="alert" style={styles.error}>
              {loadError}
            </Text>
            <Button
              label="Retry"
              kind="secondary"
              onPress={() => {
                setRevision(value => value + 1)
              }}
            />
          </Reveal>
          <Reveal shown={none} gapBefore={gap}>
            <Text style={styles.meta}>{nothing.current}</Text>
          </Reveal>
          <Reveal shown={full && results.length > 0} gapBefore={gap}>
            <Text accessibilityRole="alert" style={styles.meta}>
              {`A schedule holds at most ${MAX_RUN_LEAGUES} leagues.`}
            </Text>
          </Reveal>
          {entries.map(({ key, item, shown: listed, fresh }) => (
            <FoundLeague
              key={key}
              league={item}
              name={
                alike.has(item.name) && item.associations !== ''
                  ? `${item.name}, ${item.associations}`
                  : item.name
              }
              listed={listed}
              fresh={fresh}
              gap={gap}
              added={isAdded(key)}
              highlighted={top ? listed && choices[at]?.id === key : undefined}
              disabled={full || !run.loaded}
              steps={steps}
            />
          ))}
          <MovedReveal shown={run.leagues.length > 0} gapBefore={gap}>
            <StepHeader
              title="In this schedule"
              note={String(run.leagues.length)}
            />
          </MovedReveal>
          <AddedLeagues
            leagues={run.leagues}
            gap={gap}
            onOpen={steps.handleOpen}
            onRemove={steps.handleRemove}
          />
          {!top && (
            <SearchFieldClearance
              dockHeight={dockHeight}
              under={bottom - pageBottom}
            />
          )}
        </MoveScope>
      </Screen>
      {!top && (
        <SearchFieldDock
          bottom={bottom}
          active={shown}
          side={side}
          field={field}
          onHeight={setDockHeight}
        />
      )}
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  fill: { flex: 1 },
  page: { gap: theme.rem(1) },
  title: {
    fontFamily: theme.primaryTextFont,
    fontSize: theme.rem(1.75),
    color: theme.primaryTextColor
  },
  meta: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.secondaryTextColor
  },
  error: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.9375),
    color: theme.dangerColor
  },
  // As wide with Add as with Added, so the row beside it stands still.
  action: { minWidth: theme.rem(3), alignItems: 'flex-end' as const },
  add: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    color: theme.linkTextColor
  },
  added: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  }
}))
