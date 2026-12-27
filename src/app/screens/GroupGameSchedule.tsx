import React, { useCallback, useMemo, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { GameScheduleProposal } from '../../common/gameApprovals'
import type { GroupRef } from '../../common/groupCreation'
import { namedTeamIds, sideName } from '../../common/openSides'
import { Button, Card, SectionHeader } from '../components'
import { FadingReveal, FadingText } from '../components/FadingText'
import { useRowsOnScreen } from '../components/ListRow'
import {
  Reveal,
  Settling,
  SettlingView,
  useLeaving
} from '../components/Reveal'
import { useBreakpoint } from '../components/useBreakpoint'
import { useNoticedRead } from '../hooks/useNoticedRead'
import { useScreenScope } from '../hooks/useScreenScope'
import { cardGapRem } from '../layout/margins'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

/** What a proposal's card says, worked out once for each reading of them. */
interface ProposalCard {
  id: string
  title: string
  /** When it starts, and where. */
  when: string
  status: string
  canDelete: boolean
}

const cardKey = (card: ProposalCard): string => card.id

/** The cards of the proposals read, whose teams are named by `names`. */
function proposalCards(
  proposals: readonly GameScheduleProposal[],
  names: Record<string, string>
): ProposalCard[] {
  // One formatter for them all, of what `toLocaleString` says: on a phone
  // each call of that makes a formatter of its own.
  const starts = new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric'
  })
  return proposals.map(({ requestId, game, gameId, status, canDelete }) => ({
    id: requestId,
    title: `${sideName(names, game.awayTeamId, 'Away team')} at ${sideName(names, game.homeTeamId, 'Home team')}`,
    when: `${starts.format(new Date(game.startAt))}${game.venue == null ? '' : ` · ${game.venue}`}`,
    status: `${status === 'declined' ? 'Declined' : 'Awaiting approval'}${
      gameId == null
        ? ''
        : ' · Proposed change; current approved schedule remains'
    }`,
    canDelete
  }))
}

const NO_CARDS: ProposalCard[] = []

/**
 * One proposal's card. Memoized, and given its words: a reading that says the
 * same of it draws it no more.
 */
const Proposal = React.memo(function Proposal({
  id,
  title,
  when,
  status,
  canDelete,
  shown,
  appear,
  leavesAtOnce,
  gap,
  disabled,
  onOpen,
  onDelete,
  onGone
}: ProposalCard & {
  shown: boolean
  appear: boolean
  leavesAtOnce: boolean
  gap: number
  disabled: boolean
  onOpen: (id: string) => void
  onDelete: (id: string) => void
  onGone: (id: string) => void
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  return (
    <Reveal
      testID={`game-proposal-${id}`}
      shown={shown}
      appear={appear}
      leavesAtOnce={leavesAtOnce}
      gapBefore={gap}
      onGone={() => {
        onGone(id)
      }}
    >
      <SettlingView>
        <Card style={styles.card}>
          <FadingText resizes style={styles.title}>
            {title}
          </FadingText>
          <FadingText resizes style={styles.hint}>
            {when}
          </FadingText>
          <FadingText
            testID={`game-proposal-status-${id}`}
            resizes
            style={styles.status}
          >
            {status}
          </FadingText>
          <Button
            label="Open game proposal"
            disabled={disabled}
            kind="secondary"
            onPress={() => {
              onOpen(id)
            }}
          />
          <Reveal
            testID={`game-proposal-delete-${id}`}
            shown={canDelete}
            gapBefore={theme.rem(0.5)}
          >
            <Button
              label="Delete declined entry"
              disabled={disabled}
              kind="secondary"
              onPress={() => {
                onDelete(id)
              }}
            />
          </Reveal>
        </Card>
      </SettlingView>
    </Reveal>
  )
})

/**
 * A group's game proposals, as cards. The first reading's come with the page;
 * after it one that comes grows in, one that is answered or deleted shrinks
 * away, and one that is declined stays and says so in place.
 */
export function GroupGameSchedule({
  client,
  groupRef,
  onRequest,
  disabled = false
}: {
  client: TeamStationClient
  groupRef: GroupRef
  onRequest: (id: string) => void
  disabled?: boolean
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  const gap = theme.rem(cardGapRem(theme, useBreakpoint()))
  const { kind, id } = groupRef
  const [cards, setCards] = useState(NO_CARDS)
  const { entries, gone } = useLeaving(cards, cardKey, false, useRowsOnScreen())
  // Many leave together when a reading fails: those too far down to be seen
  // go at once. One alone eases wherever it is, as its reader may be there.
  const manyLeave = entries.filter(entry => !entry.shown).length > 1
  const [error, setError] = useState('')
  const arrangement = useMemo(
    () => JSON.stringify([cards, error]),
    [cards, error]
  )
  const load = useCallback(async (): Promise<void> => {
    try {
      const found = await client.gameProposals({ kind, id })
      const teams = await Promise.all(
        [
          ...new Set(
            found.flatMap(row =>
              namedTeamIds(row.game.homeTeamId, row.game.awayTeamId)
            )
          )
        ].map(
          async teamId =>
            (await client.group({ kind: 'team', id: teamId })).group
        )
      )
      setCards(
        proposalCards(
          found,
          Object.fromEntries(teams.map(team => [team.id, team.name]))
        )
      )
      setError('')
    } catch (error) {
      setCards(NO_CARDS)
      setError(
        error instanceof Error
          ? error.message
          : 'Game proposals could not load. Retry.'
      )
    }
  }, [client, kind, id])
  useNoticedRead(useScreenScope(load, client))
  const remove = useCallback(
    (requestId: string): void => {
      client
        .deleteDeclinedGame(requestId, { kind, id })
        .then(load)
        .catch((error: unknown) => {
          setError(
            error instanceof Error
              ? error.message
              : 'The declined entry could not be removed. Retry.'
          )
        })
    },
    [client, kind, id, load]
  )
  const opens = useRef(onRequest)
  opens.current = onRequest
  const open = useCallback((requestId: string): void => {
    opens.current(requestId)
  }, [])
  return (
    <Settling arrangement={arrangement}>
      <View style={{ gap }}>
        <Reveal
          testID="game-proposals-heading"
          shown={cards.length > 0}
          gapAfter={gap}
        >
          <SectionHeader title="Game proposals" />
        </Reveal>
        {entries.map(({ key, item, shown, joined, unseen }) => (
          <Proposal
            key={key}
            {...item}
            shown={shown}
            appear={joined}
            leavesAtOnce={unseen && manyLeave}
            gap={gap}
            disabled={disabled}
            onOpen={open}
            onDelete={remove}
            onGone={gone}
          />
        ))}
        <FadingReveal
          testID="game-proposals-error"
          id={error}
          shown={error !== ''}
          gapBefore={gap}
        >
          <SettlingView style={styles.section}>
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
            <Button
              label="Retry game proposals"
              disabled={disabled}
              kind="secondary"
              onPress={() => {
                load().catch(() => undefined)
              }}
            />
          </SettlingView>
        </FadingReveal>
      </View>
    </Settling>
  )
}

export function GameSchedulingControls({
  client,
  gameId,
  teamNames,
  onEdit,
  onChanged
}: {
  client: TeamStationClient
  gameId: string
  teamNames: Record<string, string>
  onEdit: () => void
  onChanged: () => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const [canPropose, setCanPropose] = useState(false)
  const [teams, setTeams] = useState<string[]>([])
  const [confirmation, setConfirmation] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const load = useCallback(async (): Promise<void> => {
    try {
      const state = await client.gameScheduling(gameId)
      setCanPropose(state.canPropose)
      setTeams(state.withdrawTeamIds)
    } catch {
      setCanPropose(false)
      setTeams([])
    }
  }, [client, gameId])
  useNoticedRead(useScreenScope(load, client))
  const withdraw = async (): Promise<void> => {
    if (confirmation == null || busy) return
    setBusy(true)
    setError('')
    try {
      await client.withdrawFromGame(gameId, confirmation)
      setConfirmation(undefined)
      await load()
      onChanged()
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'Withdrawal could not be saved. Retry.'
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <View style={styles.section}>
      {canPropose && (
        <Button
          label="Propose game change"
          kind="secondary"
          onPress={() => {
            onEdit()
          }}
        />
      )}
      {teams.map(teamId => (
        <Button
          key={teamId}
          label={`Withdraw ${teamNames[teamId] ?? 'team'} from game`}
          kind="secondary"
          onPress={() => {
            setConfirmation(teamId)
          }}
        />
      ))}
      {confirmation != null && (
        <Card style={styles.card}>
          <Text style={styles.hint}>
            Withdraw {teamNames[confirmation] ?? 'this team'} now? The game
            stays on every schedule as canceled due to withdrawal. Existing
            scores, events and history stay preserved.
          </Text>
          <Button
            label="Confirm withdrawal"
            busy={busy}
            onPress={() => {
              withdraw().catch(() => undefined)
            }}
          />
          <Button
            label="Keep game"
            kind="secondary"
            disabled={busy}
            onPress={() => {
              setConfirmation(undefined)
            }}
          />
        </Card>
      )}
      {error !== '' && (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      )}
    </View>
  )
}
const getStyles = cacheStyles((theme: Theme) => ({
  section: { gap: theme.rem(0.75) },
  card: { gap: theme.rem(0.5) },
  title: {
    fontSize: theme.rem(1.125),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  hint: {
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.35),
    color: theme.secondaryTextColor
  },
  status: {
    fontSize: theme.rem(1),
    color: theme.primaryTextColor,
    fontFamily: theme.semiBoldTextFont
  },
  error: { fontSize: theme.rem(0.875), color: theme.dangerColor }
}))
