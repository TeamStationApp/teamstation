import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import Animated from 'react-native-reanimated'

import type { TeamStationClient } from '../../common/api'
import {
  noticeWithoutEffects,
  type ParentAction,
  type ParentPreview
} from '../../common/groupLinks'
import { localityLabel } from '../../common/locality'
import type { PublicGroup } from '../../common/publicGroups'
import { slugOf } from '../../common/slug'
import {
  Button,
  Card,
  Screen,
  useDockBottom,
  useScreenBottom
} from '../components'
import { CancelAction } from '../components/CancelAction'
import { GroupSearchCard } from '../components/GroupSearchCard'
import { InPlaceFade } from '../components/InPlaceFade'
import {
  FADE_IN,
  FADE_OUT,
  useMovedTransition
} from '../components/presenceMotion'
import { Reveal, useLeaving } from '../components/Reveal'
import { useSceneShown } from '../components/sceneShown'
import { useColumnSide } from '../components/Screen'
import { SEARCH_FIELD_HEIGHT, SearchField } from '../components/SearchField'
import { SteadyButton } from '../components/SteadyButton'
import { useMotionPreference } from '../components/useMotionPreference'
import { SCREENFUL, useScreenful } from '../components/useScreenful'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  type ExistingDivision,
  rankExistingDivisions,
  searchExistingDivisions
} from './existingDivisions'
import type { GroupLinkChoice } from './GroupScreen'
import { dismissKeyboard } from './SearchDock'
import {
  SearchFieldClearance,
  SearchFieldDock,
  searchFieldOnTop
} from './SearchFieldDock'

const NO_GROUPS: readonly PublicGroup[] = []
/** The gap between a card's children. */
const CARD_GAP_REM = 0.75
const NO_LINES: readonly string[] = []
/** The league's divisions shown at first, and those each See more adds. */
const LEAGUE_PAGE = 20
/** How long the typing rests before a search. */
const SEARCH_WAIT_MS = 500

/**
 * The search field, holding what is typed itself and giving the search up
 * once the typing rests, so a key draws the field alone and not the lists
 * below it.
 */
function QueryField(props: {
  placeholder: string
  /** The search it opens on. */
  query: string
  /** Which search of its host's this field is, given back with each one. */
  search: number
  /** Given each search: one identity. */
  onQuery: (query: string, search: number) => void
}): React.ReactElement {
  const { onQuery, search } = props
  const [text, setText] = useState(props.query)
  const settled = useDebouncedValue(text, SEARCH_WAIT_MS)
  useEffect(() => {
    onQuery(settled, search)
  }, [settled, search, onQuery])
  return (
    <SearchField
      testID="Group search field"
      placeholder={props.placeholder}
      value={text}
      onChangeText={setText}
    />
  )
}

/** A line of the review card's preview. */
interface PreviewLine {
  key: string
  text: string
}
const lineKey = (line: PreviewLine): string => line.key
/** Each line, told from others that read the same: two teams can share a name. */
function previewLines(texts: readonly string[]): PreviewLine[] {
  const seen = new Map<string, number>()
  return texts.map(text => {
    const nth = (seen.get(text) ?? 0) + 1
    seen.set(text, nth)
    return { key: `${nth} ${text}`, text }
  })
}
/**
 * A change in the review card's batch, by the change itself: the same pair
 * can be listed twice, and a change removed from the middle keeps the others'
 * rows.
 */
const actionIds = new WeakMap<ParentAction, string>()
let actionsSeen = 0
const actionKey = (action: ParentAction): string => {
  let id = actionIds.get(action)
  if (id == null) {
    id = String(++actionsSeen)
    actionIds.set(action, id)
  }
  return id
}
const groupKey = (group: PublicGroup): string => group.id
/** A league division as the "In <League>" section ranks and searches it. */
const existing = (group: PublicGroup): ExistingDivision => ({
  id: group.id,
  name: group.name,
  startsOn: group.startsOn ?? null,
  endsOn: group.endsOn ?? null,
  seasonName: group.season?.name ?? null
})

/**
 * What adding one of the league's divisions to the season does to it: it
 * leaves the season it is in, and takes this one's dates unless dates of its
 * own override its season's.
 */
function moveNote(group: PublicGroup): string {
  if (group.season == null) return `${group.name} takes this season’s dates.`
  const dates =
    group.datesOverridden === true ? '' : ', and it takes this season’s dates'
  return `In ${group.season.name}. Adding it here moves it${dates}.`
}

/**
 * What the screen is called and what it says of the relationship it adds. A
 * division joining a league, its season chosen or not, is Add existing
 * division. From a season it says no more: moving in one of the league's own
 * divisions changes no roles, and the review card says it of one that joins
 * the league (`reviewLines`).
 */
function linkWords(choice: GroupLinkChoice): { title: string; about?: string } {
  if (choice.relationship !== 'parent')
    return {
      title: 'Join a division',
      about:
        'Division participation lets the division administrators schedule games between its active participants. It does not grant general team-management permissions or change its parents.'
    }
  const kinds = [choice.subject.kind, choice.targetKind]
  const about =
    kinds.includes('team') && kinds.includes('division')
      ? "The division's administrators manage the team, and the team plays in the division. Games stay unchanged."
      : 'Parent relationships share roles and permissions. Competition memberships and games stay unchanged.'
  if (choice.targetKind !== 'division' || choice.direction !== 'children')
    return { title: 'Add a management relationship', about }
  return {
    title: 'Add existing division',
    ...(choice.seasonId == null ? { about } : {})
  }
}

/**
 * What the review card says of its changes: the server's lines, one for each
 * change and then what follows from them, and between the two, for each
 * division the changes bring into a league, that it shares the league's roles.
 * From a season the page says nothing of roles, so the card does.
 */
function reviewLines(
  preview: ParentPreview,
  nameOf: (ref: { kind: string; id: string }) => string
): readonly string[] {
  const { effects, explanation } = preview
  const joins = effects.filter(
    ({ operation, child, parent }) =>
      operation === 'attach' &&
      child.kind === 'division' &&
      parent.kind === 'league'
  )
  if (joins.length === 0) return explanation
  return [
    ...explanation.slice(0, effects.length),
    ...joins.map(
      ({ child, parent }) =>
        `Joining ${nameOf(parent)} shares roles and permissions: its administrators can manage ${nameOf(child)}.`
    ),
    ...explanation.slice(effects.length)
  ]
}

export function GroupLinkScreen({
  client,
  choice,
  onSent,
  onCancel
}: {
  client: TeamStationClient
  choice: GroupLinkChoice
  onSent: (id: string, result?: { status: string; message: string }) => void
  onCancel: () => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(1)
  const cardGap = theme.rem(CARD_GAP_REM)
  // As Search's: at the top in a browser, else floating at the bottom, over
  // the list, riding the keyboard (`docs/ui-rules.md`).
  const top = searchFieldOnTop()
  const words = linkWords(choice)
  const bottom = useDockBottom()
  const pageBottom = useScreenBottom()
  const side = useColumnSide()
  const sceneShown = useSceneShown()
  const [dockHeight, setDockHeight] = useState(SEARCH_FIELD_HEIGHT)
  const [query, setQuery] = useState('')
  /** A new field for each search started afresh, empty. */
  const [searches, setSearches] = useState(0)
  const clearSearch = useCallback((): void => {
    setQuery('')
    setSearches(count => count + 1)
  }, [])
  const latestSearch = useRef(searches)
  latestSearch.current = searches
  /** A search typed; one from a field fading out after a fresh start is not. */
  const typed = useCallback((text: string, search: number): void => {
    if (search === latestSearch.current) setQuery(text)
  }, [])
  /**
   * The search the candidates on show answer: the league's own divisions and
   * the hint follow it too, so each search changes the page once, not once as
   * it is typed and back again as its answer comes.
   */
  const [answered, setAnswered] = useState('')
  // Under the docked field a new answer opens at its first card: the page may
  // stand scrolled past all of it, down the longer list it replaces.
  const page = useRef<React.ComponentRef<typeof Animated.ScrollView>>(null)
  const still = useMotionPreference(true)
  const shownAnswer = useRef(answered)
  useEffect(() => {
    if (shownAnswer.current === answered) return
    shownAnswer.current = answered
    if (!top) page.current?.scrollTo({ y: 0, animated: !still })
  }, [answered, top, still])
  const [candidates, setCandidates] = useState<PublicGroup[]>([])
  /** The league's own division a slug found: its name does not match it. */
  const [bySlug, setBySlug] = useState<string>()
  const [selected, setSelected] = useState<PublicGroup | undefined>()
  const [preview, setPreview] = useState<ParentPreview | undefined>()
  const [mayBoth, setMayBoth] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(0)
  const [actions, setActions] = useState<ParentAction[]>([])
  const [labels, setLabels] = useState<Record<string, string>>({})
  const [batchStep, setBatchStep] = useState<'child' | 'parent'>()
  const [operation, setOperation] = useState<'attach' | 'detach'>('attach')
  const [childKind, setChildKind] = useState<'team' | 'division'>('team')
  const [parentKind, setParentKind] = useState<'league' | 'division'>('league')
  const [batchChild, setBatchChild] = useState<PublicGroup>()
  /**
   * From a season: the league's own divisions not in it yet, listed before
   * any other group, undated first, then newest; choosing one moves it in.
   */
  const fromSeason =
    choice.seasonId != null &&
    choice.subject.kind === 'league' &&
    choice.targetKind === 'division' &&
    choice.relationship === 'parent'
  /** The league's divisions not in this season, once read: one lean read. */
  const [leagueRead, setLeagueRead] = useState<
    { name: string; divisions: readonly PublicGroup[] } | undefined
  >()
  /** Why that read failed, until the next one answers. */
  const [leagueError, setLeagueError] = useState('')
  useEffect(() => {
    if (!fromSeason) return
    let active = true
    client.leagueDivisions(choice.subject.id).then(
      divisions => {
        if (!active) return
        setLeagueRead({
          // A league division's first parent name is its league's.
          name: divisions[0]?.parentNames[0] ?? '',
          divisions: divisions.filter(
            division => division.season?.id !== choice.seasonId
          )
        })
        setLeagueError('')
      },
      (error: unknown) => {
        if (active)
          setLeagueError(
            error instanceof Error
              ? error.message
              : 'The league could not load. Retry.'
          )
      }
    )
    return () => {
      active = false
    }
  }, [client, fromSeason, choice.subject.id, choice.seasonId, retry])
  const leagueDivisions = leagueRead?.divisions ?? NO_GROUPS
  // Ranked once per read, and each row found again by its id, not searched
  // for, as the query changes.
  const ranked = useMemo(
    () => rankExistingDivisions(leagueDivisions.map(existing)),
    [leagueDivisions]
  )
  const byId = useMemo(
    () => new Map(leagueDivisions.map(group => [group.id, group])),
    [leagueDivisions]
  )
  const shownLeagueDivisions = useMemo(
    () =>
      fromSeason
        ? bySlug != null
          ? [byId.get(bySlug) ?? []].flat()
          : searchExistingDivisions(ranked, answered).flatMap(
              row => byId.get(row.id) ?? []
            )
        : NO_GROUPS,
    [fromSeason, ranked, byId, answered, bySlug]
  )
  /** How many of them are on show for the search answered. */
  const [leagueMore, setLeagueMore] = useState({ query: '', count: 0 })
  const leagueCount =
    LEAGUE_PAGE + (leagueMore.query === answered ? leagueMore.count : 0)
  const leaguePage = useMemo(
    () => shownLeagueDivisions.slice(0, leagueCount),
    [shownLeagueDivisions, leagueCount]
  )
  /** One of the league's own divisions, moved into the season. */
  const moveIn = async (group: PublicGroup): Promise<void> => {
    if (working.current || choice.seasonId == null) return
    working.current = true
    // As in `send`: an answer after the screen is left does nothing.
    const current = begin()
    // As in `select`: a refusal reads under the cards, where it would hide it.
    if (!top) dismissKeyboard()
    setBusy(true)
    setError('')
    try {
      await client.updateGroup(
        { kind: 'division', id: group.id },
        { seasonId: choice.seasonId }
      )
      if (!current()) return
      onSent(choice.subject.id, {
        status: 'accepted',
        message: `${group.name} added to the season`
      })
    } catch (error) {
      if (!current()) return
      setError(
        error instanceof Error
          ? error.message
          : 'The division could not be added. Retry.'
      )
    } finally {
      working.current = false
      if (current()) setBusy(false)
    }
  }
  const lookupKind =
    batchStep === 'child'
      ? childKind
      : batchStep === 'parent'
        ? parentKind
        : choice.targetKind
  /**
   * An attach of a division to the league a season was chosen in carries the
   * season: it reaches the preview and, by its actions, the request.
   */
  const inSeason = (action: ParentAction): ParentAction =>
    choice.seasonId != null &&
    action.operation === 'attach' &&
    action.child.kind === 'division' &&
    action.parent.kind === 'league' &&
    (choice.subject.kind !== 'league' || action.parent.id === choice.subject.id)
      ? { ...action, seasonId: choice.seasonId }
      : action
  const attempt = useRef<{ body: string; key: string } | undefined>(undefined)
  const begin = useLatestRequest()
  const working = useRef(false)
  useEffect(() => {
    begin()
    setSelected(undefined)
    setPreview(undefined)
    setMayBoth(false)
    setActions([])
    setBusy(false)
    setError('')
  }, [
    begin,
    choice.subject.kind,
    choice.subject.id,
    choice.targetKind,
    choice.relationship,
    choice.direction,
    choice.seasonId
  ])
  useEffect(() => {
    let active = true
    // A division already in the league it would join, whether a season was
    // chosen or not: linking it adds nothing, and Add existing division on
    // the Season screen or its own settings moves it into a season.
    const inLeague = (group: PublicGroup): boolean =>
      batchStep == null &&
      choice.subject.kind === 'league' &&
      group.kind === 'division' &&
      group.leagueId === choice.subject.id
    if (fromSeason && batchStep == null && query.trim() === '') {
      // The league's divisions are the list; any other is searched for.
      setCandidates(held => (held.length === 0 ? held : []))
      setBySlug(undefined)
      setAnswered(query)
      setError('')
      return
    }
    const load =
      query.trim() === ''
        ? client.ownGroups()
        : client.discoverGroups(lookupKind, query)
    load.then(
      groups => {
        if (active) {
          setCandidates(
            groups.filter(
              group =>
                group.kind === lookupKind &&
                (batchStep != null || group.id !== choice.subject.id) &&
                !group.external &&
                !inLeague(group)
            )
          )
          setBySlug(
            slugOf(query) == null ? undefined : groups.find(inLeague)?.id
          )
          setAnswered(query)
          setError('')
        }
      },
      (error: unknown) => {
        if (!active) return
        // The league's divisions are already read: they follow all the same.
        setBySlug(undefined)
        setAnswered(query)
        setError(
          error instanceof Error
            ? error.message
            : 'Candidates could not load. Retry.'
        )
      }
    )
    return () => {
      active = false
    }
  }, [
    client,
    choice.subject.kind,
    choice.subject.id,
    fromSeason,
    lookupKind,
    batchStep,
    query,
    retry
  ])
  const review = async (
    changes: ParentAction[],
    current = begin()
  ): Promise<void> => {
    setPreview(undefined)
    setMayBoth(false)
    setError('')
    const ordered = [
      ...changes.filter(change => change.operation === 'detach'),
      ...changes.filter(change => change.operation === 'attach')
    ]
    const next = await client.parentPreview(ordered)
    const refs = [
      ...new Map(
        [...next.actions, ...next.effects]
          .flatMap(effect => [effect.child, effect.parent])
          .map(ref => [`${ref.kind}:${ref.id}`, ref])
      ).values()
    ]
    const details = await Promise.all(
      refs.map(async ref => await client.group(ref))
    )
    if (!current()) return
    setLabels(previous => ({
      ...previous,
      ...Object.fromEntries(
        details.map(detail => [
          `${detail.group.kind}:${detail.group.id}`,
          detail.group.name
        ])
      )
    }))
    const mayManage = (ref: { kind: string; id: string }): boolean => {
      const index = refs.findIndex(
        asked => asked.kind === ref.kind && asked.id === ref.id
      )
      return index >= 0 && details[index].canManage
    }
    setMayBoth(
      next.actions.every(action =>
        action.operation === 'attach'
          ? mayManage(action.child) && mayManage(action.parent)
          : mayManage(action.child) || mayManage(action.parent)
      )
    )
    setPreview(next)
  }
  const select = async (group: PublicGroup): Promise<void> => {
    const current = begin()
    // The keyboard leaves with its own animation, as the docked field does.
    if (!top) dismissKeyboard()
    setBusy(true)
    setError('')
    setMayBoth(false)
    setSelected(group)
    setLabels(previous => ({
      ...previous,
      [`${group.kind}:${group.id}`]: group.name
    }))
    try {
      const subject = await client.group(choice.subject)
      if (!current()) return
      setLabels(previous => ({
        ...previous,
        [`${choice.subject.kind}:${choice.subject.id}`]: subject.group.name
      }))
      const detail = await client.group({ kind: group.kind, id: group.id })
      if (!current()) return
      setMayBoth(subject.canManage && detail.canManage)
      if (choice.relationship === 'parent') {
        const actions: ParentAction[] = [
          inSeason({
            operation: 'attach',
            child:
              choice.direction === 'children'
                ? { kind: group.kind, id: group.id }
                : choice.subject,
            parent:
              choice.direction === 'children'
                ? choice.subject
                : { kind: group.kind, id: group.id }
          })
        ]
        setActions(actions)
        await review(actions, current)
      }
      if (!current()) return
      setSelected(group)
    } catch (error) {
      if (!current()) return
      setError(
        error instanceof Error
          ? error.message
          : 'These groups could not be linked. Retry.'
      )
    } finally {
      if (current()) setBusy(false)
    }
  }
  const send = async (): Promise<void> => {
    if (
      selected == null ||
      working.current ||
      busy ||
      (choice.relationship === 'parent' && preview == null)
    )
      return
    working.current = true
    const current = begin()
    setBusy(true)
    setError('')
    const terms =
      choice.relationship === 'parent'
        ? {
            kind: 'parent' as const,
            actions: preview!.actions,
            expected: preview!.expected
          }
        : {
            kind: 'participation' as const,
            divisionId:
              choice.subject.kind === 'division'
                ? choice.subject.id
                : selected.id,
            teamId:
              choice.subject.kind === 'team' ? choice.subject.id : selected.id
          }
    const fields = { ...terms, sender: choice.subject, confirmBoth: mayBoth }
    const serialized = JSON.stringify(fields)
    if (attempt.current?.body !== serialized)
      attempt.current = {
        body: serialized,
        key: `link-${Date.now()}-${Math.random().toString(36).slice(2)}`
      }
    try {
      // A batch containing only removals has no invited side; either endpoint
      // may authorize each removal through the existing direct parent API.
      const request =
        terms.kind === 'parent' &&
        terms.actions.every(action => action.operation === 'detach')
          ? await client
              .changeParents(preview!)
              .then(() => ({ id: choice.subject.id, status: 'accepted' }))
          : await client.inviteRelationship({
              ...fields,
              idempotencyKey: attempt.current.key
            })
      if (!current()) return
      const nameOf = (ref: { kind: string; id: string }): string =>
        labels[`${ref.kind}:${ref.id}`] ?? ref.kind
      const message =
        choice.relationship === 'parent'
          ? preview!.effects.length === 0
            ? noticeWithoutEffects(preview!.explanation)
            : preview!.effects
                .map(
                  action =>
                    `${nameOf(action.parent)} ${action.operation === 'attach' ? 'added as' : 'removed as'} parent of ${nameOf(action.child)}`
                )
                .join('; ')
          : `${nameOf({ kind: 'team', id: terms.kind === 'participation' ? terms.teamId : '' })} division participation added in ${nameOf({ kind: 'division', id: terms.kind === 'participation' ? terms.divisionId : '' })}`
      onSent(request.id, { status: request.status, message })
    } catch (error) {
      if (!current()) return
      setError(
        error instanceof Error
          ? error.message
          : 'The invitation could not be sent. Retry.'
      )
    } finally {
      working.current = false
      if (current()) setBusy(false)
    }
  }
  // Cards come and go as the query changes, those that stay moving to their
  // new places.
  // See more grows a screenful in below those already on show.
  const leagueCards = useScreenful(leaguePage, groupKey, {
    size: leagueCount - LEAGUE_PAGE + SCREENFUL
  })
  const explanation = useMemo(
    () =>
      preview == null
        ? NO_LINES
        : reviewLines(
            preview,
            ref => labels[`${ref.kind}:${ref.id}`] ?? ref.kind
          ),
    [preview, labels]
  )
  const explained = useLeaving(
    useMemo(() => previewLines(explanation), [explanation]),
    lineKey
  )
  const changes = useLeaving(actions, actionKey)
  const resultCards = useScreenful(candidates, groupKey)
  const shownError = error !== '' ? error : leagueError
  const moved = useMovedTransition(
    [leagueCards.entries, resultCards.entries]
      .map(list =>
        list
          .filter(entry => entry.shown)
          .map(entry => entry.key)
          .join(' ')
      )
      .join('|')
  )
  // Cards that come with the section come as part of it; only those joining
  // a section already drawn grow in on their own.
  const leagueListed = shownLeagueDivisions.length > 0
  const sectionWas = useRef(leagueListed)
  // Drawn again after the review card, the search's cards stand as they did.
  const searching = batchStep == null && selected == null
  const searchWas = useRef(searching)
  const batchWas = useRef(batchStep != null)
  useEffect(() => {
    sectionWas.current = leagueListed
    searchWas.current = searching
    batchWas.current = batchStep != null
  })
  const hint =
    answered !== ''
      ? 'Choose the group to invite.'
      : fromSeason
        ? 'Search to invite a division from outside the league.'
        : 'Your groups are shown first. Search to invite a group managed by someone else.'
  // The search and an added change each have the field; the review card none.
  const fielded = batchStep != null || selected == null
  // A search started afresh has an empty field, which takes the old one's
  // place through a fade.
  const field = (
    <InPlaceFade id={String(searches)}>
      <QueryField
        placeholder={
          batchStep == null
            ? 'Search by name or city'
            : 'Search additional group'
        }
        query={query}
        search={searches}
        onQuery={typed}
      />
    </InPlaceFade>
  )
  // It stands with the screen's first draw, and fades back in after a review.
  const drawn = useRef(false)
  useEffect(() => {
    drawn.current = true
  }, [])
  const screen = (
    <Screen
      scrollRef={page}
      onScrollBeginDrag={top ? undefined : dismissKeyboard}
    >
      <View style={styles.page}>
        <Text style={styles.title} accessibilityRole="header">
          {words.title}
        </Text>
        {words.about != null && <Text style={styles.hint}>{words.about}</Text>}
        {/* The search, the review card and an added change take each
            other's place through a fade, the page easing to the new one's
            height below them. */}
        <Reveal swaps>
          <InPlaceFade
            id={
              batchStep != null
                ? 'batch'
                : selected == null
                  ? 'search'
                  : 'review'
            }
          >
            {batchStep != null ? (
              <View style={styles.card}>
                <Text style={styles.name}>Add an explicit parent change</Text>
                <SteadyButton
                  label={
                    operation === 'attach'
                      ? 'Attach parent selected'
                      : 'Attach parent'
                  }
                  kind="secondary"
                  onPress={() => {
                    setOperation('attach')
                  }}
                />
                <SteadyButton
                  label={
                    operation === 'detach'
                      ? 'Remove parent selected'
                      : 'Remove parent'
                  }
                  kind="secondary"
                  onPress={() => {
                    setOperation('detach')
                  }}
                />
                {/* The parent's choices take the child's place. */}
                <Reveal swaps>
                  <InPlaceFade id={batchStep}>
                    <View style={styles.card}>
                      {batchStep === 'child' ? (
                        <>
                          <Text style={styles.hint}>
                            Choose the child group.
                          </Text>
                          <Button
                            label="Find a team"
                            kind="secondary"
                            onPress={() => {
                              setChildKind('team')
                              clearSearch()
                            }}
                          />
                          <Button
                            label="Find a division"
                            kind="secondary"
                            onPress={() => {
                              setChildKind('division')
                              clearSearch()
                            }}
                          />
                        </>
                      ) : (
                        <>
                          <Text style={styles.hint}>
                            Choose the parent for {batchChild?.name}.
                          </Text>
                          <Button
                            label="Find a league parent"
                            kind="secondary"
                            onPress={() => {
                              setParentKind('league')
                              clearSearch()
                            }}
                          />
                          {batchChild?.kind === 'team' && (
                            <Button
                              label="Find a division parent"
                              kind="secondary"
                              onPress={() => {
                                setParentKind('division')
                                clearSearch()
                              }}
                            />
                          )}
                        </>
                      )}
                    </View>
                  </InPlaceFade>
                </Reveal>
                {top && field}
                {resultCards.entries.map(
                  ({ key, item: group, shown, fresh, near }) => (
                    <Reveal
                      key={key}
                      shown={shown}
                      appear={fresh && near && batchWas.current}
                      gapBefore={cardGap}
                      layout={moved}
                      onGone={() => {
                        resultCards.gone(key)
                      }}
                    >
                      <GroupSearchCard
                        group={group}
                        accessibilityLabel={`Choose change ${group.name}`}
                        disabled={!shown}
                        onPress={() => {
                          setLabels(previous => ({
                            ...previous,
                            [`${group.kind}:${group.id}`]: group.name
                          }))
                          if (batchStep === 'child') {
                            setBatchChild(group)
                            setParentKind('league')
                            setBatchStep('parent')
                            clearSearch()
                          } else if (batchChild != null) {
                            setActions(previous => [
                              ...previous,
                              inSeason({
                                operation,
                                child: {
                                  kind: batchChild.kind,
                                  id: batchChild.id
                                },
                                parent: { kind: group.kind, id: group.id }
                              })
                            ])
                            setPreview(undefined)
                            setMayBoth(false)
                            setBatchStep(undefined)
                            clearSearch()
                          }
                        }}
                      />
                    </Reveal>
                  )
                )}
                <Button
                  label="Cancel additional change"
                  kind="secondary"
                  onPress={() => {
                    setBatchStep(undefined)
                    clearSearch()
                  }}
                />
              </View>
            ) : selected == null ? (
              <View style={styles.page}>
                {top && field}
                <Reveal
                  shown={leagueListed}
                  gapBefore={gap}
                  style={styles.page}
                >
                  <Text
                    style={styles.name}
                  >{`In ${leagueRead?.name ?? ''}`}</Text>
                  {leagueCards.entries.map(
                    ({ key, item: group, shown, fresh, near }) => (
                      <Reveal
                        key={key}
                        shown={shown}
                        appear={
                          fresh &&
                          near &&
                          sectionWas.current &&
                          searchWas.current
                        }
                        gapBefore={gap}
                        layout={moved}
                        onGone={() => {
                          leagueCards.gone(key)
                        }}
                      >
                        <GroupSearchCard
                          group={group}
                          note={moveNote(group)}
                          // The note, read as the card's description, says the rest.
                          accessibilityLabel={`Add ${group.name}`}
                          disabled={busy}
                          onPress={() => {
                            moveIn(group).catch(() => undefined)
                          }}
                        />
                      </Reveal>
                    )
                  )}
                  <Reveal
                    shown={leagueCount < shownLeagueDivisions.length}
                    gapBefore={gap}
                    layout={moved}
                  >
                    <Button
                      label="See more"
                      accessibilityLabel="See more of the league’s divisions"
                      kind="text"
                      onPress={() => {
                        setLeagueMore({
                          query: answered,
                          count: leagueCount
                        })
                      }}
                    />
                  </Reveal>
                </Reveal>
                <Reveal shown={leagueListed} gapBefore={gap} layout={moved}>
                  <Text style={styles.name}>Other divisions</Text>
                </Reveal>
                {/* A new sentence fades in in the old one's place, the
                    page easing to its height. */}
                <Reveal layout={moved}>
                  <InPlaceFade id={hint}>
                    <Text style={styles.hint}>{hint}</Text>
                  </InPlaceFade>
                </Reveal>
                {resultCards.entries.map(
                  ({ key, item: group, shown, fresh, near }) => (
                    <Reveal
                      key={key}
                      shown={shown}
                      appear={fresh && near && searchWas.current}
                      gapBefore={gap}
                      layout={moved}
                      onGone={() => {
                        resultCards.gone(key)
                      }}
                    >
                      <GroupSearchCard
                        group={group}
                        accessibilityLabel={`Choose ${group.name}${candidates.filter(candidate => candidate.name === group.name).length < 2 || group.locality == null ? '' : ', ' + localityLabel(group.locality)}`}
                        disabled={busy || !shown}
                        onPress={() => {
                          select(group).catch(() => undefined)
                        }}
                      />
                    </Reveal>
                  )
                )}
                <Button
                  label="Retry candidates"
                  kind="secondary"
                  onPress={() => {
                    setRetry(retry + 1)
                  }}
                />
              </View>
            ) : (
              <Card style={styles.card}>
                <Text style={styles.name}>{selected.name}</Text>
                {selected.parentNames.length > 0 && (
                  <Text style={styles.hint}>
                    Current parents: {selected.parentNames.join(', ')}
                  </Text>
                )}
                {/* The preview's lines grow in as it answers. */}
                {explained.entries.map(({ key, item, shown, fresh }) => (
                  <Reveal
                    key={key}
                    shown={shown}
                    appear={fresh}
                    onGone={() => {
                      explained.gone(key)
                    }}
                  >
                    <Text style={styles.hint}>{item.text}</Text>
                  </Reveal>
                ))}
                {choice.relationship === 'parent' && (
                  <>
                    <Text style={styles.hint}>
                      Review every change together. Removals are applied before
                      additions. Each added parent and child must approve this
                      exact batch. Either endpoint may approve a parent removal.
                    </Text>
                    {changes.entries.map(
                      ({ key, item: action, shown, fresh }, index) => (
                        <Reveal
                          key={key}
                          shown={shown}
                          appear={fresh}
                          onGone={() => {
                            changes.gone(key)
                          }}
                        >
                          <View>
                            <Text style={styles.hint}>
                              {action.operation === 'attach' ? 'Add' : 'Remove'}{' '}
                              {labels[
                                `${action.parent.kind}:${action.parent.id}`
                              ] ?? action.parent.kind}{' '}
                              as parent of{' '}
                              {labels[
                                `${action.child.kind}:${action.child.id}`
                              ] ?? action.child.kind}
                            </Text>
                            <Button
                              label={`Remove change ${index + 1}`}
                              kind="secondary"
                              disabled={busy}
                              onPress={() => {
                                setActions(previous =>
                                  previous.filter(other => other !== action)
                                )
                                setPreview(undefined)
                                setMayBoth(false)
                              }}
                            />
                          </View>
                        </Reveal>
                      )
                    )}
                    <Button
                      label="Add another parent change"
                      kind="secondary"
                      disabled={busy}
                      onPress={() => {
                        setBatchStep('child')
                        setBatchChild(undefined)
                        clearSearch()
                      }}
                    />
                    <Button
                      label="Review all parent changes"
                      kind="secondary"
                      disabled={busy || actions.length === 0}
                      onPress={() => {
                        const current = begin()
                        setBusy(true)
                        review(actions, current)
                          .catch((error: unknown) => {
                            if (!current()) return
                            setError(
                              error instanceof Error
                                ? error.message
                                : 'These changes are incompatible. Adjust the batch and review again.'
                            )
                          })
                          .finally(() => {
                            if (current()) setBusy(false)
                          })
                      }}
                    />
                  </>
                )}
                {/* Who approves takes the old sentence's place as a review
                    answers, or a change is taken out. */}
                <Reveal>
                  <InPlaceFade id={mayBoth ? 'save' : 'send'}>
                    <Text style={styles.hint}>
                      {mayBoth
                        ? 'You can approve every affected group. Save applies these connections immediately.'
                        : 'Sending approves for the group you represent. Each other affected group has seven days to answer.'}
                    </Text>
                  </InPlaceFade>
                </Reveal>
                <SteadyButton
                  label={mayBoth ? 'Save' : 'Send invitation'}
                  busy={busy}
                  disabled={choice.relationship === 'parent' && preview == null}
                  onPress={() => {
                    send().catch(() => undefined)
                  }}
                />
                <Button
                  label="Choose another group"
                  kind="secondary"
                  disabled={busy}
                  onPress={() => {
                    begin()
                    setSelected(undefined)
                    setPreview(undefined)
                    setMayBoth(false)
                  }}
                />
              </Card>
            )}
          </InPlaceFade>
        </Reveal>
        <Reveal shown={shownError !== ''} gapBefore={gap}>
          <Text accessibilityRole="alert" style={styles.error}>
            {shownError}
          </Text>
        </Reveal>
        <CancelAction label="Cancel" disabled={busy} onPress={onCancel} />
        {/* The last row clears the floating dock, and the keyboard. */}
        {!top && fielded && (
          <SearchFieldClearance
            dockHeight={dockHeight}
            under={bottom - pageBottom}
          />
        )}
      </View>
    </Screen>
  )
  return (
    <View style={styles.fill}>
      {screen}
      {!top && fielded && (
        <Animated.View
          entering={drawn.current ? FADE_IN : undefined}
          exiting={FADE_OUT}
          pointerEvents="box-none"
          style={StyleSheet.absoluteFill}
        >
          <SearchFieldDock
            bottom={bottom}
            active={sceneShown}
            side={side}
            field={field}
            onHeight={setDockHeight}
          />
        </Animated.View>
      )}
    </View>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  fill: { flex: 1 },
  page: { gap: theme.rem(1) },
  title: {
    fontSize: theme.rem(1.5),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  name: {
    fontSize: theme.rem(1.125),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  hint: {
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.35),
    color: theme.secondaryTextColor
  },
  error: { fontSize: theme.rem(0.875), color: theme.dangerColor },
  card: { gap: theme.rem(CARD_GAP_REM) }
}))
