import React, { useEffect, useRef } from 'react'
import { Switch, Text, View } from 'react-native'

import type { DraftTeam } from '../../common/leagueDrafts'
import { MotionListCard } from '../components/MotionListCard'
import { RemoveBadge } from '../components/RemoveBadge'
import { RosterDrag, RosterDragGroup, RosterGrip } from '../scoring/RosterDrag'
import type { RosterPageScroll } from '../scoring/RosterDragContext'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { moveSeason } from '../umpires/UmpireRequirementsScreen'

/** Whether two orders list the same teams, proxies alike, in the same order. */
function sameOrder(a: DraftTeam[], b: DraftTeam[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (team, i) =>
        team.teamId === b[i].teamId && team.allowProxy === b[i].allowProxy
    )
  )
}

/**
 * Draft setup's Team order. For the league administrator it is the umpire
 * season-priority list's drag: a long press on a row, or a touch on the grip
 * at its left, lifts it (a mouse anywhere on it), while a swipe on a row
 * scrolls the page; and a drop, or a screen reader's or keyboard's move,
 * hands `onChange` the new order to save. While a row is held the page stands
 * still, and scrolls slowly under it at or past its top or bottom edge. A team with no Manager/Head Coach
 * has an "Allow proxy" switch beside its name, and each row a red remove
 * badge at its top right. Anyone else sees the order alone. A team taken
 * out fades and collapses, and the rows below move up into its place.
 */
export function DraftTeamOrder({
  teams,
  editable,
  busy,
  onChange,
  onRemove,
  pageScroll
}: {
  teams: DraftTeam[]
  /** The league administrator, during setup. */
  editable: boolean
  busy: boolean
  /** Saves the teams in this order, with these proxies. */
  onChange: (teams: DraftTeam[]) => void
  /** Asks to take this team out of the draft. */
  onRemove: (team: DraftTeam) => void
  /** The setup page the order scrolls with. */
  pageScroll?: RosterPageScroll
}): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
  // The rows move into place when a team comes or goes. A reorder moves
  // nothing at its drop: the drag has already opened the place it lands in.
  const members = teams
    .map(team => team.teamId)
    .sort()
    .join(' ')
  const lastMembers = useRef(members)
  const moving = lastMembers.current !== members
  useEffect(() => {
    lastMembers.current = members
  }, [members])
  const change = (next: DraftTeam[]): void => {
    if (!sameOrder(next, teams)) onChange(next)
  }
  const teamRow = (team: DraftTeam, index: number): React.ReactElement => {
    const row = (
      <View testID={'draft-team-row-' + team.teamId} style={styles.row}>
        {editable && (
          <View style={styles.grip}>
            <RosterGrip
              label={'Drag ' + team.name}
              color={theme.secondaryTextColor}
            />
          </View>
        )}
        <View style={styles.content}>
          <View style={styles.main}>
            <View style={styles.text}>
              <Text style={styles.title}>{index + 1 + '. ' + team.name}</Text>
              <Text style={styles.subtitle}>
                {team.managerName ??
                  (!editable && team.allowProxy
                    ? 'League admin proxy'
                    : 'Missing Manager/Head Coach')}
              </Text>
            </View>
            {editable && team.managerId == null && (
              <View style={styles.proxy}>
                <Text style={styles.subtitle}>Allow proxy</Text>
                <Switch
                  accessibilityLabel={'Allow proxy for ' + team.name}
                  value={team.allowProxy}
                  disabled={busy}
                  onValueChange={allowProxy => {
                    change(
                      teams.map(t =>
                        t.teamId === team.teamId ? { ...t, allowProxy } : t
                      )
                    )
                  }}
                />
              </View>
            )}
          </View>
          {editable && (
            <View style={styles.badge}>
              <RemoveBadge
                accessibilityLabel={'Remove ' + team.name}
                disabled={busy}
                onPress={() => {
                  onRemove(team)
                }}
              />
            </View>
          )}
        </View>
      </View>
    )
    if (!editable) return row
    return (
      <RosterDrag
        playerId={index + 1}
        targetId={'draft-team-' + index}
        label={'Reorder ' + team.name}
        roleDescription="draggable team row"
        insertionLabel="Team insertion point"
        insertion="row"
        immediateMouseDrag
        onDropPlayer={(id, edge) => {
          change(moveSeason(teams, id - 1, index + (edge === 'after' ? 1 : 0)))
        }}
        onReorder={delta => {
          change(
            moveSeason(
              teams,
              index,
              delta > 0 ? index + delta + 1 : index + delta
            )
          )
        }}
      >
        {row}
      </RosterDrag>
    )
  }
  const list = (
    <MotionListCard
      testID="draft-team-order"
      layout={moving ? undefined : null}
    >
      {teams.map((team, index) => (
        <React.Fragment key={team.teamId}>
          {teamRow(team, index)}
        </React.Fragment>
      ))}
    </MotionListCard>
  )
  return editable ? (
    <RosterDragGroup pageScroll={pageScroll}>{list}</RosterDragGroup>
  ) : (
    list
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  row: {
    flexDirection: 'row',
    backgroundColor: theme.cardBackgroundColor
  },
  // As the umpire season list's grip column.
  grip: {
    alignSelf: 'stretch',
    justifyContent: 'center',
    paddingLeft: 16,
    paddingVertical: 10
  },
  content: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(theme.spaceMdRem),
    padding: theme.rem(theme.cardContentInsetRem)
  },
  // The words and the proxy switch beside them; on a screen too narrow for
  // both on one line, the switch moves under the words.
  main: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: theme.rem(theme.spaceMdRem),
    rowGap: theme.rem(0.25)
  },
  // Only as wide as its words, and never so narrow they break mid-word.
  text: {
    flexShrink: 1,
    minWidth: theme.rem(9),
    gap: theme.rem(0.125)
  },
  title: {
    fontFamily: theme.semiBoldTextFont,
    fontSize: theme.rem(1),
    fontWeight: '600',
    color: theme.primaryTextColor
  },
  subtitle: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.875),
    color: theme.secondaryTextColor
  },
  proxy: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.rem(0.5)
  },
  // The badge's 24-point circle in the content's top right corner, its
  // larger target reaching past the padding without heightening the row.
  badge: {
    marginLeft: 'auto',
    alignSelf: 'flex-start',
    marginTop: -10,
    marginRight: -10,
    marginBottom: -10
  }
}))
