import React, { useRef } from 'react'
import { Text, View } from 'react-native'

import type { TeamStationClient } from '../../common/api'
import {
  allowsForfeit,
  type ForfeitAnswer,
  type GameForfeit
} from '../../common/officialResult'
import type { PublicGroup } from '../../common/publicGroups'
import { DangerText, SectionHeader } from '../components'
import { ActionList, ActionRow } from '../components/ActionRow'
import { EasedHolds } from '../components/EasedHolds'
import { Emblem } from '../components/Emblem'
import { GroupEmblem } from '../components/GroupEmblem'
import { InPlaceFade } from '../components/InPlaceFade'
import { Reveal } from '../components/Reveal'
import { useConfirmedAction } from '../components/useConfirmedAction'
import { lstrings, sprintf } from '../locales/strings'
import { OFFLINE_CREATE_MESSAGE } from '../sync/cachingClient'
import { offlineCreateFailure, usePhoneOffline } from '../sync/useOffline'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { GroupRelationshipRow } from './GroupRelationshipRow'

/** One of the game's teams, as the section names and draws it. */
export type ForfeitTeam = Pick<PublicGroup, 'id' | 'name' | 'imageUrl'>

/** `7–0`, the winner's runs first. */
const scoreText = (winner: number, loser: number): string =>
  `${winner}–${loser}`

/**
 * How long after an answer the section starts to its new height: its rows
 * fade out, and those that take their place fade in. What a form under it
 * then shows or takes away waits that long, or what is below both would go
 * one way and back.
 */
export const FORFEIT_SWAP_MS = 240

/**
 * What may be done once a forfeit was entered or undone, by its answer alone:
 * who may enter one may undo it. The page then reads what the server says.
 */
export const afterForfeit = (
  read: GameForfeit,
  { officialResult }: ForfeitAnswer
): GameForfeit => ({
  ...read,
  result: officialResult,
  undo: officialResult != null
})

/** What a forfeit does besides its score. */
function consequences(startAt: string | null | undefined): string {
  const ahead = startAt != null && Date.parse(startAt) > Date.now()
  return [
    lstrings.forfeit_kept,
    ...(ahead ? [lstrings.forfeit_ahead] : []),
    lstrings.forfeit_undo_here
  ].join(' ')
}

/**
 * Game Settings' Forfeit section: one team's forfeit or both teams', and the
 * one held with its Undo. Drawn while the caller may do any of it; what is
 * allowed, and the score it records, are the server's (`gameForfeit`).
 */
export const GameForfeitCard = React.memo(function GameForfeitCard({
  client,
  gameId,
  read,
  home,
  away,
  startAt,
  disabled = false,
  gapBefore,
  onChanged
}: {
  client: TeamStationClient
  gameId: string
  /** None while it has not loaded, or could not. */
  read: GameForfeit | undefined
  home: ForfeitTeam
  away: ForfeitTeam
  startAt: string | null | undefined
  /** What holds it is saving, moving or asking something. */
  disabled?: boolean
  /** The `gap` its parent leaves above it, which comes and goes with it. */
  gapBefore: number
  /** A forfeit was entered or undone: the answer, for the page to refresh by. */
  onChanged: (answer: ForfeitAnswer) => void
}): React.ReactElement {
  const styles = getStyles(useTheme())
  const offline = usePhoneOffline(client)
  const confirmation = useConfirmedAction(client, gameId)
  const held = disabled || offline || confirmation.busy
  // Going, the section is drawn as it last was.
  const last = useRef(read)
  if (read != null) last.current = read
  const shown = last.current

  const send = async (
    current: () => boolean,
    request: () => Promise<ForfeitAnswer>
  ): Promise<void> => {
    let answer: ForfeitAnswer
    try {
      answer = await request()
    } catch (caught) {
      const unsent = offlineCreateFailure(client, caught)
      throw unsent == null ? caught : new Error(unsent)
    }
    if (current()) onChanged(answer)
  }
  const forfeitTeam = (team: ForfeitTeam): void => {
    if (shown?.score == null) return
    const other = team.id === home.id ? away : home
    const { winner, loser } = shown.score
    confirmation.open({
      title: sprintf(lstrings.forfeit_team_question, team.name),
      detail: `${sprintf(lstrings.forfeit_team_detail, other.name, scoreText(winner, loser))} ${consequences(startAt)}`,
      sheetLabel: lstrings.forfeit_title,
      dismissLabel: lstrings.forfeit_team_dismiss,
      fallback: lstrings.forfeit_failed,
      testID: 'confirm-forfeit',
      label: lstrings.forfeit_action,
      accessibilityLabel: sprintf(lstrings.forfeit_team_confirm, team.name),
      run: async current => {
        await send(
          current,
          async () =>
            await client.forfeitGame(gameId, { forfeitingTeamId: team.id })
        )
      }
    })
  }
  const forfeitBoth = (): void => {
    confirmation.open({
      title: lstrings.forfeit_both_question,
      detail: `${sprintf(lstrings.forfeit_both_detail, away.name, home.name)} ${consequences(startAt)}`,
      sheetLabel: lstrings.forfeit_both_sheet,
      dismissLabel: lstrings.forfeit_both_dismiss,
      fallback: lstrings.forfeit_failed,
      testID: 'confirm-forfeit',
      label: lstrings.forfeit_both_action,
      accessibilityLabel: lstrings.forfeit_both_confirm,
      run: async current => {
        await send(
          current,
          async () => await client.forfeitGame(gameId, { both: true })
        )
      }
    })
  }
  const undo = (): void => {
    confirmation.open({
      title: lstrings.forfeit_undo_question,
      detail: sprintf(lstrings.forfeit_undo_detail, away.name, home.name),
      sheetLabel: lstrings.forfeit_undo_label,
      dismissLabel: lstrings.forfeit_undo_dismiss,
      fallback: lstrings.forfeit_undo_failed,
      testID: 'confirm-forfeit-undo',
      label: lstrings.forfeit_undo_label,
      run: async current => {
        await send(current, async () => await client.undoForfeit(gameId))
      }
    })
  }

  const bothIcon = <Emblem fallback="" icon="groups" />
  const result = shown?.result
  const forfeiter =
    result?.kind === 'forfeit'
      ? [home, away].find(team => team.id === result.forfeitingTeamId)
      : undefined
  const list =
    shown == null ? null : result != null ? (
      <ActionList bounded testID="forfeit-held">
        <ActionRow
          title={
            result.kind === 'doubleForfeit'
              ? lstrings.forfeit_both_held
              : sprintf(
                  lstrings.forfeit_team_held,
                  forfeiter?.name ?? lstrings.forfeit_a_team
                )
          }
          detail={scoreText(
            Math.max(result.homeScore, result.awayScore),
            Math.min(result.homeScore, result.awayScore)
          )}
          leading={
            forfeiter == null ? (
              bothIcon
            ) : (
              <GroupEmblem
                kind="team"
                id={forfeiter.id}
                name={forfeiter.name}
                uri={forfeiter.imageUrl}
              />
            )
          }
          end={
            shown.undo && (
              <DangerText
                label={lstrings.forfeit_undo}
                accessibilityLabel={lstrings.forfeit_undo_label}
                disabled={held}
                onPress={undo}
                style={styles.action}
              />
            )
          }
        />
      </ActionList>
    ) : (
      <ActionList bounded testID="forfeit-choices">
        {[home, away]
          .filter(team => shown.teamIds.includes(team.id))
          .map(team => (
            <GroupRelationshipRow
              key={team.id}
              group={{ ...team, kind: 'team' }}
              action={lstrings.forfeit_action}
              label={sprintf(lstrings.forfeit_team_label, team.name)}
              disabled={held}
              onLeave={() => {
                forfeitTeam(team)
              }}
            />
          ))}
        {shown.both && (
          <ActionRow
            key="both"
            title={lstrings.forfeit_both}
            leading={bothIcon}
            end={
              <DangerText
                label={lstrings.forfeit_action}
                accessibilityLabel={lstrings.forfeit_both_label}
                disabled={held}
                onPress={forfeitBoth}
                style={styles.action}
              />
            }
          />
        )}
      </ActionList>
    )
  return (
    <>
      <Reveal
        eases
        shown={read != null && allowsForfeit(read)}
        gapBefore={gapBefore}
        testID="forfeit-section"
      >
        <EasedHolds>
          <View style={styles.section}>
            <SectionHeader title={lstrings.forfeit_title} />
            <View>
              <Reveal eases resizes swaps>
                <InPlaceFade
                  id={
                    result == null
                      ? 'choices'
                      : `${result.kind}:${result.forfeitingTeamId ?? ''}`
                  }
                >
                  {list}
                </InPlaceFade>
              </Reveal>
              <Reveal eases shown={offline} style={styles.offline}>
                <Text style={styles.hint}>{OFFLINE_CREATE_MESSAGE}</Text>
              </Reveal>
            </View>
          </View>
        </EasedHolds>
      </Reveal>
      {confirmation.sheet}
    </>
  )
})

const getStyles = cacheStyles((theme: Theme) => ({
  section: { gap: theme.rem(0.75) },
  action: { minWidth: 48, alignItems: 'center' as const },
  // The section's own gap, inside the line so that it comes and goes with it.
  offline: { paddingTop: theme.rem(0.75) },
  hint: {
    fontSize: theme.rem(0.875),
    lineHeight: theme.rem(1.35),
    color: theme.secondaryTextColor
  }
}))
