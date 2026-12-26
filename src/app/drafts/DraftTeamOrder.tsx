import React from 'react'
import {
  type NativeSyntheticEvent,
  Platform,
  Pressable,
  Switch,
  Text,
  View
} from 'react-native'

import type { DraftTeam } from '../../common/leagueDrafts'
import { MotionListCard } from '../components/MotionListCard'
import { RemoveBadge } from '../components/RemoveBadge'
import { useStableCallback } from '../hooks/useStableCallback'
import { RosterDrag, RosterDragGroup, RosterGrip } from '../scoring/RosterDrag'
import type { RosterPageScroll } from '../scoring/RosterDragContext'
import { cacheStyles, type Theme, useTheme } from '../theme/ThemeContext'
import { moveDivision } from '../umpires/UmpireRequirementsScreen'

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

interface DraftTeamOrderProps {
  teams: DraftTeam[]
  /** The league administrator, during setup. */
  editable: boolean
  busy: boolean
  /** Saves the teams in this order, with these proxies. */
  onChange: (teams: DraftTeam[]) => void
  /** Asks to take this team out of the draft. */
  onRemove: (team: DraftTeam) => void
  /** Opens this team's own page. */
  onOpenTeam?: (teamId: string, name: string) => void
  /** The setup page the order scrolls with. */
  pageScroll?: RosterPageScroll
}

/**
 * Draft setup's Team order. For the league administrator it is the umpire
 * division-priority list's drag: a long press on a row, or a touch on the grip
 * at its left, lifts it (a mouse anywhere on it), while a swipe on a row
 * scrolls the page; and a drop, or a screen reader's or keyboard's move,
 * hands `onChange` the new order to save. While a row is held the page stands
 * still, and scrolls slowly under it at or past its top or bottom edge. A team with no Manager/Head Coach
 * has a switch in the "Allow proxy" column, and every row a red remove
 * badge, centred, in the "Remove" column; the headings sit over the list as
 * a table's, so the name has the row's width. While a row is dragged the
 * rows it passes move apart to open its place. Anyone else sees the order
 * alone. A team's name opens its page. A team taken out fades and collapses, and the
 * rows below move up into its place.
 */
export function DraftTeamOrder(props: DraftTeamOrderProps): React.ReactElement {
  // Its page makes these anew for each letter of a search, which changes no
  // team: the rows are drawn again only when a team or a state of theirs does.
  const change = useStableCallback(props.onChange)
  const remove = useStableCallback(props.onRemove)
  const open = useStableCallback((teamId: string, name: string): void => {
    props.onOpenTeam?.(teamId, name)
  })
  return (
    <TeamOrder
      {...props}
      onChange={change}
      onRemove={remove}
      onOpenTeam={props.onOpenTeam == null ? undefined : open}
    />
  )
}

const TeamOrder = React.memo(function TeamOrder({
  teams,
  editable,
  busy,
  onChange,
  onRemove,
  onOpenTeam,
  pageScroll
}: DraftTeamOrderProps): React.ReactElement {
  const theme = useTheme()
  const styles = getStyles(theme)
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
          <View style={styles.text}>
            <Pressable
              accessibilityRole="link"
              accessibilityLabel={'Open ' + team.name}
              disabled={onOpenTeam == null}
              hitSlop={6}
              // A held name lifts the row; its release must not open the team.
              onLongPress={() => undefined}
              onPress={() => {
                onOpenTeam?.(team.teamId, team.name)
              }}
              // The browser follows Enter on an anchor alone.
              {...(Platform.OS === 'web'
                ? {
                    onKeyDown: (event: NativeSyntheticEvent<unknown>) => {
                      const { key } = event as unknown as { key: string }
                      if (key === 'Enter') onOpenTeam?.(team.teamId, team.name)
                    }
                  }
                : {})}
              // No wider than the column, so the web ellipsizes the name.
              style={({ pressed }) => [
                styles.nameLink,
                pressed && styles.pressed
              ]}
            >
              <Text style={styles.title} numberOfLines={1}>
                {index + 1 + '. ' + team.name}
              </Text>
            </Pressable>
            <Text style={styles.subtitle} numberOfLines={1}>
              {team.managerName ??
                (!editable && team.allowProxy
                  ? 'League admin proxy'
                  : 'Missing Manager/Head Coach')}
            </Text>
          </View>
          {editable && (
            <View style={styles.proxyColumn}>
              {team.managerId == null && (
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
              )}
            </View>
          )}
          {editable && (
            <View style={styles.removeColumn}>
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
          change(
            moveDivision(teams, id - 1, index + (edge === 'after' ? 1 : 0))
          )
        }}
        onReorder={delta => {
          change(
            moveDivision(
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
  // Column headings over the switches and the remove badges, as a table's.
  // "Team order" heads the list at the left, on the same line as them.
  const header = (
    <View style={styles.header}>
      <Text style={[styles.heading, styles.orderHeading]}>Team order</Text>
      {editable && (
        <>
          <Text style={[styles.heading, styles.proxyColumn]}>
            {'Allow\nproxy'}
          </Text>
          <Text style={[styles.heading, styles.removeColumn]}>Remove</Text>
        </>
      )}
    </View>
  )
  const list = (
    // A team that comes or goes grows or collapses, and the rows below and
    // the card's edge move with it; a reorder moves nothing at its drop, as
    // the drag has already opened the place it lands in, and a keyboard
    // drop slides the rows it passes from where they were drawn.
    <MotionListCard testID="draft-team-order" gentleClose>
      {teams.map((team, index) => (
        <React.Fragment key={team.teamId}>
          {teamRow(team, index)}
        </React.Fragment>
      ))}
    </MotionListCard>
  )
  return editable ? (
    <RosterDragGroup pageScroll={pageScroll}>
      {header}
      {list}
    </RosterDragGroup>
  ) : (
    <View>
      {header}
      {list}
    </View>
  )
})

const getStyles = cacheStyles((theme: Theme) => ({
  row: {
    flexDirection: 'row',
    backgroundColor: theme.cardBackgroundColor
  },
  // As the umpire division list's grip column, but laid out as a row, so the
  // grip stretches over the row's whole height and takes a touch anywhere
  // in it.
  grip: {
    alignSelf: 'stretch',
    flexDirection: 'row',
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
  // The name and manager, taking the room the proxy group and badge leave,
  // and ellipsizing before they reach the divider.
  text: {
    flex: 1,
    minWidth: 0,
    alignItems: 'flex-start',
    gap: theme.rem(0.125)
  },
  nameLink: {
    maxWidth: '100%'
  },
  pressed: {
    opacity: 0.6
  },
  // The headings line up over the rows' columns: the same right inset and
  // gap as a row's content.
  header: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'flex-end',
    gap: theme.rem(theme.spaceMdRem),
    paddingHorizontal: theme.rem(theme.cardContentInsetRem),
    paddingBottom: theme.rem(0.25)
  },
  heading: {
    fontFamily: theme.regularTextFont,
    fontSize: theme.rem(0.75),
    lineHeight: theme.rem(0.9),
    color: theme.secondaryTextColor,
    textAlign: 'center'
  },
  orderHeading: {
    flex: 1,
    textAlign: 'left'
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
  // A fixed column, so every switch sits under its heading.
  proxyColumn: {
    width: theme.rem(3.5),
    flexShrink: 0,
    alignItems: 'center'
  },
  // The badge centred in its column, at the row's middle.
  removeColumn: {
    width: theme.rem(3.25),
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center'
  }
}))
