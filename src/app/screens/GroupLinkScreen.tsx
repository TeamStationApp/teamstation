import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { ParentAction, ParentPreview } from '../../common/groupLinks'
import { localityLabel } from '../../common/locality'
import type { PublicGroup } from '../../common/publicGroups'
import { Button, Card, Screen, TextField } from '../components'
import { CancelAction } from '../components/CancelAction'
import { CrossFade } from '../components/CrossFade'
import { GroupSearchCard } from '../components/GroupSearchCard'
import { useMovedTransition } from '../components/presenceMotion'
import { Reveal, useLeaving } from '../components/Reveal'
import { useScreenful } from '../components/useScreenful'
import { useLatestRequest } from '../hooks/useLatestRequest'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import {
  type ExistingDivision,
  rankExistingDivisions,
  searchExistingDivisions
} from './existingDivisions'
import type { GroupLinkChoice } from './GroupScreen'

const NO_GROUPS: readonly PublicGroup[] = []
const NO_LINES: readonly string[] = []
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
  const [query, setQuery] = useState('')
  /**
   * The search the candidates on show answer: the league's own divisions and
   * the hint follow it too, so each search changes the page once, not once as
   * it is typed and back again as its answer comes.
   */
  const [answered, setAnswered] = useState('')
  const [candidates, setCandidates] = useState<PublicGroup[]>([])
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
      read => {
        if (!active) return
        setLeagueRead({
          name: read.league.name,
          divisions: read.divisions.filter(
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
        ? searchExistingDivisions(ranked, answered).flatMap(
            row => byId.get(row.id) ?? []
          )
        : NO_GROUPS,
    [fromSeason, ranked, byId, answered]
  )
  /** One of the league's own divisions, moved into the season. */
  const moveIn = async (group: PublicGroup): Promise<void> => {
    if (working.current || choice.seasonId == null) return
    working.current = true
    setBusy(true)
    setError('')
    try {
      await client.updateGroup(
        { kind: 'division', id: group.id },
        { seasonId: choice.seasonId }
      )
      onSent(choice.subject.id, {
        status: 'accepted',
        message: `${group.name} added to the season`
      })
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'The division could not be added. Retry.'
      )
    } finally {
      working.current = false
      setBusy(false)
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
    // A division already in the league a season was chosen in: linking it
    // adds nothing, and Add existing division on the Season screen moves it.
    const inSeasonLeague = (group: PublicGroup): boolean =>
      choice.seasonId != null &&
      batchStep == null &&
      choice.subject.kind === 'league' &&
      group.kind === 'division' &&
      group.leagueId === choice.subject.id
    const timer = setTimeout(() => {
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
                  !inSeasonLeague(group)
              )
            )
            setAnswered(query)
            setError('')
          }
        },
        (error: unknown) => {
          if (!active) return
          // The league's divisions are already read: they follow all the same.
          setAnswered(query)
          setError(
            error instanceof Error
              ? error.message
              : 'Candidates could not load. Retry.'
          )
        }
      )
    }, 250)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [
    client,
    choice.subject.kind,
    choice.subject.id,
    choice.seasonId,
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
            ? 'No management connections changed'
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
  const leagueCards = useScreenful(shownLeagueDivisions, groupKey)
  const explanation = preview?.explanation ?? NO_LINES
  const explained = useLeaving(explanation, line => line)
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
  useEffect(() => {
    sectionWas.current = leagueListed
    searchWas.current = searching
  })
  const hint =
    answered === ''
      ? 'Your groups are shown first. Search to invite a group managed by someone else.'
      : 'Choose the group to invite.'
  return (
    <Screen>
      <View style={styles.page}>
        <Text style={styles.title}>
          {choice.relationship === 'parent'
            ? 'Add a management relationship'
            : 'Join a division'}
        </Text>
        <Text style={styles.hint}>
          {choice.relationship === 'parent'
            ? 'Parent relationships share roles and permissions. Competition memberships and games stay unchanged.'
            : 'Division participation lets the division administrators schedule games between its active participants. It does not grant general team-management permissions or change its parents.'}
        </Text>
        {/* The search, the review card and an added change take each
            other's place through a fade, the page easing to the new one's
            height below them. */}
        <Reveal swaps>
          <CrossFade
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
                <Button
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
                <Button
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
                {batchStep === 'child' ? (
                  <>
                    <Text style={styles.hint}>Choose the child group.</Text>
                    <Button
                      label="Find a team"
                      kind="secondary"
                      onPress={() => {
                        setChildKind('team')
                        setQuery('')
                      }}
                    />
                    <Button
                      label="Find a division"
                      kind="secondary"
                      onPress={() => {
                        setChildKind('division')
                        setQuery('')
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
                        setQuery('')
                      }}
                    />
                    {batchChild?.kind === 'team' && (
                      <Button
                        label="Find a division parent"
                        kind="secondary"
                        onPress={() => {
                          setParentKind('division')
                          setQuery('')
                        }}
                      />
                    )}
                  </>
                )}
                <TextField
                  label="Search additional group"
                  value={query}
                  onChangeText={setQuery}
                  placeholder="Name or city"
                />
                {candidates.map(group => (
                  <GroupSearchCard
                    key={group.id}
                    group={group}
                    accessibilityLabel={`Choose change ${group.name}`}
                    onPress={() => {
                      setLabels(previous => ({
                        ...previous,
                        [`${group.kind}:${group.id}`]: group.name
                      }))
                      if (batchStep === 'child') {
                        setBatchChild(group)
                        setParentKind('league')
                        setBatchStep('parent')
                        setQuery('')
                      } else if (batchChild != null) {
                        setActions(previous => [
                          ...previous,
                          inSeason({
                            operation,
                            child: { kind: batchChild.kind, id: batchChild.id },
                            parent: { kind: group.kind, id: group.id }
                          })
                        ])
                        setPreview(undefined)
                        setMayBoth(false)
                        setBatchStep(undefined)
                        setQuery('')
                      }
                    }}
                  />
                ))}
                <Button
                  label="Cancel additional change"
                  kind="secondary"
                  onPress={() => {
                    setBatchStep(undefined)
                    setQuery('')
                  }}
                />
              </View>
            ) : selected == null ? (
              <View style={styles.page}>
                <TextField
                  label="Search by name or city"
                  value={query}
                  onChangeText={setQuery}
                />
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
                          accessibilityLabel={`Add ${group.name}${group.season == null ? '' : `, ${group.season.name}`}`}
                          disabled={busy}
                          onPress={() => {
                            moveIn(group).catch(() => undefined)
                          }}
                        />
                      </Reveal>
                    )
                  )}
                </Reveal>
                <Reveal shown={leagueListed} gapBefore={gap} layout={moved}>
                  <Text style={styles.name}>Other divisions</Text>
                </Reveal>
                {/* A new sentence fades in in the old one's place, the
                    page easing to its height. */}
                <Reveal layout={moved}>
                  <CrossFade id={hint}>
                    <Text style={styles.hint}>{hint}</Text>
                  </CrossFade>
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
                {explained.entries.map(({ key, shown, fresh }) => (
                  <Reveal
                    key={key}
                    shown={shown}
                    appear={fresh}
                    onGone={() => {
                      explained.gone(key)
                    }}
                  >
                    <Text style={styles.hint}>{key}</Text>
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
                        setQuery('')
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
                <Text style={styles.hint}>
                  {mayBoth
                    ? 'You can approve every affected group. Save applies these connections immediately.'
                    : 'Sending approves for the group you represent. Each other affected group has seven days to answer.'}
                </Text>
                <Button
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
          </CrossFade>
        </Reveal>
        <Reveal shown={shownError !== ''} gapBefore={gap}>
          <Text accessibilityRole="alert" style={styles.error}>
            {shownError}
          </Text>
        </Reveal>
        <CancelAction label="Cancel" disabled={busy} onPress={onCancel} />
      </View>
    </Screen>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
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
  card: { gap: theme.rem(0.75) }
}))
