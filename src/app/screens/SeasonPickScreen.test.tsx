import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import type { TeamStationClient } from '../../common/api'
import type { CrossSchedule } from '../../common/divisionScheduling'
import type { SeasonSummary } from '../../common/seasons'
import { propsOf } from '../../test/fiberProps'
import { mount, press, settle, text, unmount } from '../../test/gameFormDom'
import { movedViews, movingEverything } from '../../test/movedViews'
import { CrossFade } from '../components/CrossFade'
import { ListRow } from '../components/ListRow'
import { NameLine } from '../components/NameLine'
import { RadioMark } from '../components/RadioMark'
import { Reveal, type RevealProps } from '../components/Reveal'
import { schedulerRun } from '../scheduling/schedulerRun'
import { SeasonPickScreen } from './SeasonPickScreen'

const season = (
  id: string,
  year: number,
  divisions: number
): SeasonSummary => ({
  id,
  name: `Spring ${year}`,
  startsOn: `${year}-03-01`,
  endsOn: `${year}-05-31`,
  timezone: 'UTC',
  leagueId: 'lea_east',
  divisions: Array.from({ length: divisions }, (_, index) => ({
    id: `${id}_${index}`,
    name: 'Majors',
    logoUrl: null,
    leaguePictureUrl: null,
    teams: 0
  }))
})
const SEASONS = [season('szn_27', 2027, 2), season('szn_26', 2026, 1)]
const RUN: CrossSchedule = {
  leagues: [{ leagueId: 'lea_east', seasonId: 'szn_27' }],
  groups: [],
  countInBoth: true
}

let backs = 0
function fake(
  seasons: () => Promise<SeasonSummary[]>,
  run = RUN
): TeamStationClient {
  return {
    seasons: async () => ({ seasons: await seasons(), more: false }),
    scheduleSetup: async (leagueId: string) => ({
      leagueId,
      divisions: [],
      fields: [],
      crossSchedule: run
    }),
    leagueBrief: async () => ({
      group: { name: 'Eastside', imageUrl: null, locality: null }
    }),
    saveCrossSchedule: async (_id: string, value: CrossSchedule) => value
  } as unknown as TeamStationClient
}
async function show(client: TeamStationClient): Promise<void> {
  await mount(
    <SeasonPickScreen
      client={client}
      leagueId="lea_west"
      seasonLeagueId="lea_east"
      runSeasonId="szn_w"
      onDone={() => {
        backs++
      }}
    />
  )
  await settle(30)
}
const radios = (): Array<[string, string | null]> =>
  [...document.querySelectorAll<HTMLElement>('[role="radio"]')].map(node => [
    node.getAttribute('aria-label')!,
    node.getAttribute('aria-checked')
  ])
/** The spinner's `Reveal`, and the list's. */
const reveals = (): { spinner?: RevealProps; list?: RevealProps } => {
  const all = propsOf<RevealProps>(Reveal)
  return {
    spinner: all.find(({ still }) => still === true),
    list: all.find(({ testID }) => testID === 'run-seasons')
  }
}

describe('the season of an added league', () => {
  afterEach(async () => {
    await unmount()
    backs = 0
  })

  it('lists its seasons newest first, the schedule’s marked, and a tap chooses one and goes back', async () => {
    const client = fake(async () => SEASONS)
    await show(client)
    expect(text()).includes('Eastside')
    expect(radios()).deep.equals([
      ['Spring 2027, Mar 1, 2027 – May 31, 2027 · 2 divisions', 'true'],
      ['Spring 2026, Mar 1, 2026 – May 31, 2026 · 1 division', 'false']
    ])
    // Its dates and its divisions are read whole on a phone.
    expect(
      propsOf<{ subtitleNumberOfLines?: number }>(ListRow).map(
        ({ subtitleNumberOfLines }) => subtitleNumberOfLines
      )
    ).deep.equals([3, 3])
    const marks = (): boolean[] =>
      propsOf<{ on: boolean }>(RadioMark).map(({ on }) => on)
    expect(marks()).deep.equals([true, false])
    await press('Spring 2026, Mar 1, 2026 – May 31, 2026 · 1 division')
    expect(backs).equals(1)
    expect(schedulerRun(client, 'lea_west').leagues[0].seasonId).equals(
      'szn_26'
    )
    // Each mark crosses to the other as it changes.
    expect(propsOf<{ id: string }>(CrossFade).map(({ id }) => id)).deep.equals([
      'Eastside',
      'off',
      'on'
    ])
  })

  it('stands a spinner in the list’s place until it is read', async () => {
    let answer: (seasons: SeasonSummary[]) => void = () => undefined
    const read = new Promise<SeasonSummary[]>(resolve => {
      answer = resolve
    })
    await show(fake(async () => await read))
    expect(reveals().spinner).deep.include({ still: true, shown: true })
    expect(reveals().list?.shown).equals(false)
    // The league's line stands empty until its name fades in.
    const named = (): string[] =>
      propsOf<{ name: string }>(NameLine).map(({ name }) => name)
    expect(named()).deep.equals([''])
    answer(SEASONS)
    await settle(30)
    expect(reveals().spinner?.shown).equals(false)
    expect(reveals().list?.shown).equals(true)
    // Its name is read after the seasons.
    await settle(50)
    expect(named()).deep.equals(['Eastside'])
  })

  it('fades what is under the league’s name to where a long one puts it, with Reduce Motion on', async () => {
    const client = fake(async () => SEASONS)
    let answer: () => void = () => undefined
    client.leagueBrief = (async () => {
      await new Promise<void>(resolve => {
        answer = resolve
      })
      return { group: { name: 'Eastside', imageUrl: null, locality: null } }
    }) as unknown as TeamStationClient['leagueBrief']
    await show(client)
    const back = movingEverything()
    try {
      answer()
      await settle(50)
      expect(text()).includes('Eastside')
      const moved = movedViews()
      expect(moved.some(words => words.includes('one season'))).equals(true)
      expect(moved.some(words => words.includes('Spring 2027'))).equals(true)
    } finally {
      back()
    }
  })

  it('says when the seasons cannot be read, and when the league has none or is no longer in the schedule', async () => {
    await show(
      fake(async () => {
        throw new Error('down')
      })
    )
    expect(text()).includes('The seasons could not load.')
    await press('Back')
    expect(backs).equals(1)
    await unmount()
    await show(fake(async () => []))
    expect(text()).includes('This league is no longer in the schedule.')
    await unmount()
    await show(fake(async () => SEASONS, { ...RUN, leagues: [] }))
    expect(text()).includes('This league is no longer in the schedule.')
    expect(radios()).deep.equals([])
  })
})
