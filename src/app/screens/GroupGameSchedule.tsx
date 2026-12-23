import React, { useCallback, useMemo, useState } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import type { GameScheduleProposal } from '../../common/gameApprovals'
import type { GroupRef } from '../../common/groupCreation'
import { namedTeamIds, sideName } from '../../common/openSides'
import { Button, Card, SectionHeader } from '../components'
import { FadingReveal, FadingText } from '../components/FadingText'
import { Reveal, useLeaving, useSettling } from '../components/Reveal'
import { useBreakpoint } from '../components/useBreakpoint'
import { useNoticedRead } from '../hooks/useNoticedRead'
import { useScreenScope } from '../hooks/useScreenScope'
import { cardGapRem } from '../layout/margins'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'

const proposalKey = (proposal: GameScheduleProposal): string =>
  proposal.requestId

/**
 * A group's game proposals, as cards. One that comes grows in, one that is
 * answered or deleted shrinks away, and one that is declined stays and says
 * so in place.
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
  const [proposals, setProposals] = useState<GameScheduleProposal[]>([])
  const cards = useLeaving(proposals, proposalKey)
  const [names, setNames] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const settling = useSettling(
    useMemo(
      () => JSON.stringify([proposals, names, error]),
      [proposals, names, error]
    )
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
      setProposals(found)
      setNames(Object.fromEntries(teams.map(team => [team.id, team.name])))
      setError('')
    } catch (error) {
      setProposals([])
      setError(
        error instanceof Error
          ? error.message
          : 'Game proposals could not load. Retry.'
      )
    }
  }, [client, kind, id])
  useNoticedRead(useScreenScope(load, client))
  const remove = async (requestId: string): Promise<void> => {
    try {
      await client.deleteDeclinedGame(requestId, { kind, id })
      await load()
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'The declined entry could not be removed. Retry.'
      )
    }
  }
  return (
    <View style={{ gap }}>
      <Reveal
        testID="game-proposals-heading"
        shown={proposals.length > 0}
        gapAfter={gap}
      >
        <SectionHeader title="Game proposals" />
      </Reveal>
      {cards.entries.map(({ key, item: proposal, shown, fresh }) => (
        <Reveal
          key={key}
          testID={`game-proposal-${key}`}
          shown={shown}
          appear={fresh}
          gapBefore={gap}
          style={settling}
          onGone={() => {
            cards.gone(key)
          }}
        >
          <Card style={styles.card}>
            <FadingText resizes style={styles.title}>
              {sideName(names, proposal.game.awayTeamId, 'Away team')} at{' '}
              {sideName(names, proposal.game.homeTeamId, 'Home team')}
            </FadingText>
            <FadingText resizes style={styles.hint}>
              {`${new Date(proposal.game.startAt).toLocaleString()}${proposal.game.venue == null ? '' : ` · ${proposal.game.venue}`}`}
            </FadingText>
            <FadingText
              testID={`game-proposal-status-${key}`}
              resizes
              style={styles.status}
            >
              {`${proposal.status === 'declined' ? 'Declined' : 'Awaiting approval'}${
                proposal.gameId == null
                  ? ''
                  : ' · Proposed change; current approved schedule remains'
              }`}
            </FadingText>
            <Button
              label="Open game proposal"
              disabled={disabled}
              kind="secondary"
              onPress={() => {
                onRequest(proposal.requestId)
              }}
            />
            <Reveal
              testID={`game-proposal-delete-${key}`}
              shown={proposal.canDelete}
              gapBefore={theme.rem(0.5)}
            >
              <Button
                label="Delete declined entry"
                disabled={disabled}
                kind="secondary"
                onPress={() => {
                  remove(proposal.requestId).catch(() => undefined)
                }}
              />
            </Reveal>
          </Card>
        </Reveal>
      ))}
      <FadingReveal
        testID="game-proposals-error"
        id={error}
        shown={error !== ''}
        gapBefore={gap}
        style={[styles.section, settling]}
      >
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
      </FadingReveal>
    </View>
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
