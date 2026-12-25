import React, { memo, useCallback, useEffect, useRef, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'

import { Button, ListRow } from '../components'
import { Card, CardDivider } from '../components/Card'
import { Expanding, useBulkChanges, useKept } from '../components/Expanding'
import { PersonRow } from '../components/PeopleList'
import { RowHeights, type RowRange, useRowsNear } from '../components/rowWindow'
import { StateCrossFade } from '../components/StateCrossFade'
import { useTheme } from '../theme/ThemeContext'
import { UmpireHeading, useUmpireStyles } from '../umpires/shared'
import type { PoolDetail } from './PoolSearch'

/** A player or an assessor of the assessment, as its list names them. */
interface ListedPerson {
  userId: string
  name: string
  number?: number | null
}

/** A row's height in rem, until one like it has been laid out. */
const ROW_REM = 3.75
/**
 * The longest the names wait for their pictures and lines, as the page opens
 * and when somebody joins.
 */
export const NAMES_ALONE_MS = 1000

/**
 * The Players or Assessors page of an assessment: everybody in it as member
 * rows in one card, with `Number unnumbered players` first when it may be
 * done. One person who comes or goes grows or collapses their row; what the
 * rows gain together (pictures and lines, tryout numbers, a list of players
 * added at once) cross-fades them as one view, the card's height easing.
 *
 * Only the rows near the screen are drawn, worked out afresh on every render
 * from the list, the scroll offset and the window's height. The rest are blank, as high as
 * they will be, so no ticker, picture or animation of theirs runs; a
 * `FlatList` would, too, but its cells cannot share one card, whose edge and
 * rows move together.
 */
export const AssessmentPeople = memo(function AssessmentPeople({
  section,
  title,
  addLabel,
  onAdd,
  onAddFromSeason,
  people,
  details,
  numbered,
  busy,
  onNumber,
  onOpen,
  none
}: {
  section: 'player' | 'staff'
  title: string
  addLabel: string
  /** Opens the page that adds people, for who may. */
  onAdd?: () => void
  /** Opens the page that adds players of its season, for who may. */
  onAddFromSeason?: () => void
  people: readonly ListedPerson[]
  /** Their pictures and lines; null until they have been read. */
  details: ReadonlyMap<string, PoolDetail> | null
  /** What the numbering row says it did. */
  numbered: string | null
  busy: boolean
  /** Numbers the unnumbered players, for who may. */
  onNumber?: () => void
  /** Opens a person, for who may; the same function on every render. */
  onOpen?: (userId: string) => void
  /** The line that stands for an empty list. */
  none: string
}): React.ReactElement {
  const s = useUmpireStyles()
  const theme = useTheme()
  // The names come with their pictures and lines, so the rows are drawn
  // once; a read that is slow to answer lets the names go first.
  const [alone, setAlone] = useState(false)
  const waiting = details == null && !alone
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => {
      setAlone(true)
    }, NAMES_ALONE_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [waiting])
  const bulk = useBulkChanges(people.map(p => p.userId))
  const [heights] = useState(() => new RowHeights(theme.rem(ROW_REM)))
  const late = useLateDetails(people, details)
  const offset = useRef(0)
  // What stands above the list is not counted: it is far less than the screen
  // to spare.
  const { near, scrolled } = useRowsNear(
    people.map(p =>
      heights.of(p.userId, hasLine(details?.get(p.userId)?.associations))
    ),
    heights,
    () => offset.current
  )
  /** What the card shows, but for one person who comes or goes. */
  const state = JSON.stringify([waiting, details == null, late, numbered, bulk])
  const card = onNumber != null || people.length > 0
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ gap: theme.rem(0.7) }}
      scrollEventThrottle={16}
      onScroll={event => {
        offset.current = event.nativeEvent.contentOffset.y
        scrolled()
      }}
    >
      <UmpireHeading>{title}</UmpireHeading>
      {onAdd != null && <Button label={addLabel} onPress={onAdd} />}
      {onAddFromSeason != null && (
        <Button
          kind="secondary"
          label="Add players from the season"
          onPress={onAddFromSeason}
        />
      )}
      <Expanding
        testID="assessment-people"
        open={onNumber != null || (people.length > 0 && !waiting)}
        resize
        resizeOn={state}
        gap={theme.rem(0.7)}
      >
        {card && (
          <StateCrossFade id={state}>
            <PeopleCard
              first={
                onNumber != null && (
                  <ListRow
                    title="Number unnumbered players"
                    subtitle={numbered ?? undefined}
                    disabled={busy}
                    onPress={onNumber}
                  />
                )
              }
              section={section}
              people={waiting ? NOBODY : people}
              details={details}
              near={near}
              heights={heights}
              onOpen={onOpen}
            />
          </StateCrossFade>
        )}
      </Expanding>
      <Expanding
        testID="assessment-people-none"
        open={people.length === 0}
        gap={theme.rem(0.7)}
      >
        <Text style={s.hint}>{none}</Text>
      </Expanding>
    </ScrollView>
  )
})

const NOBODY: readonly ListedPerson[] = []

/**
 * Counts the times pictures and lines came for people already listed without
 * them: the list cross-fades on it, as it does to the first ones.
 */
function useLateDetails(
  people: readonly ListedPerson[],
  details: ReadonlyMap<string, PoolDetail> | null
): number {
  const held = useRef({ without: new Set<string>(), times: 0 })
  if (details != null) {
    const { without, times } = held.current
    const came = people.some(
      p => without.has(p.userId) && details.has(p.userId)
    )
    held.current = {
      without: new Set(
        people.filter(p => !details.has(p.userId)).map(p => p.userId)
      ),
      times: came ? times + 1 : times
    }
  }
  return held.current.times
}

const hasLine = (line: string | undefined): boolean =>
  line != null && line !== ''

/** The card: `first`, then a row for each person, divided. */
function PeopleCard({
  first,
  section,
  people,
  details,
  near,
  heights,
  onOpen
}: {
  first: React.ReactNode
  section: 'player' | 'staff'
  people: readonly ListedPerson[]
  details: ReadonlyMap<string, PoolDetail> | null
  near: RowRange
  heights: RowHeights
  onOpen?: (userId: string) => void
}): React.ReactElement {
  const kept = useKept(people, p => p.userId)
  const headed = first !== false && first != null
  /** How many of `people` stand above: one who is leaving is not of them. */
  let above = 0
  return (
    <Card testID="assessment-people-rows" flush>
      {first}
      {kept.map(({ key, item, open, appear }, index) => {
        const detail = details?.get(key)
        const line = detail?.associations
        const drawn = above >= near.from && above < near.to
        if (open) above++
        return (
          <PersonSlot
            key={key}
            userId={key}
            label={
              item.number == null ? item.name : item.name + ' #' + item.number
            }
            section={section}
            avatarUrl={detail?.avatarUrl ?? null}
            line={line}
            divided={headed || index > 0}
            open={open}
            appear={appear}
            blank={drawn ? null : heights.of(key, hasLine(line))}
            heights={heights}
            onOpen={onOpen}
          />
        )
      })}
    </Card>
  )
}

/** One person's row, drawn again only when what it shows changes. */
const PersonSlot = memo(function PersonSlot({
  userId,
  label,
  section,
  avatarUrl,
  line,
  divided,
  open,
  appear,
  blank,
  heights,
  onOpen
}: {
  userId: string
  label: string
  section: 'player' | 'staff'
  avatarUrl: string | null
  line: string | undefined
  divided: boolean
  open: boolean
  /** Joined a list already showing: it grows in, the first time it is drawn. */
  appear: boolean
  /** Far from the screen, the height it leaves blank. */
  blank: number | null
  heights: RowHeights
  onOpen?: (userId: string) => void
}): React.ReactElement | null {
  const grown = useRef(false)
  useEffect(() => {
    grown.current = true
  }, [])
  const press = useCallback((): void => {
    onOpen?.(userId)
  }, [onOpen, userId])
  if (blank != null) return open ? <View style={{ height: blank }} /> : null
  return (
    <Expanding open={open} appear={appear && !grown.current} gentleClose>
      <View
        onLayout={event => {
          heights.set(userId, hasLine(line), event.nativeEvent.layout.height)
        }}
      >
        {divided && <CardDivider />}
        <PersonRow
          person={{
            userId,
            shortName: label,
            section,
            staffRoles: [],
            positions: [],
            avatarUrl,
            inheritedFrom: null,
            jersey: null,
            affiliations: line
          }}
          onPress={onOpen == null ? undefined : press}
        />
      </View>
    </Expanding>
  )
})
