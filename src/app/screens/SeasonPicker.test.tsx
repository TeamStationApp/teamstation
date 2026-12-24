import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Platform } from 'react-native'

import type { SeasonReader, SeasonSummary } from '../../common/seasons'
import { propsOf } from '../../test/fiberProps'
import {
  buttons,
  find,
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { type AppModalProps, Modal } from '../components/Modal'
import {
  seasonDates,
  SeasonPicker,
  type SeasonPickerProps
} from './SeasonPicker'

const season = (n: number): SeasonSummary => ({
  id: `szn_${n}`,
  name: `Season ${n}`,
  startsOn: `${2000 + n}-03-01`,
  endsOn: `${2000 + n}-05-31`,
  timezone: 'UTC',
  leagueId: 'lea_demo',
  divisions: []
})
const seasons = (count: number): SeasonSummary[] =>
  Array.from({ length: count }, (_, index) => season(count - index))

/** Answers each read of the league's seasons when the test says. */
function reader(): {
  client: SeasonReader
  reads: Array<{ answer: (list: SeasonSummary[]) => void; fail: () => void }>
} {
  const reads: ReturnType<typeof reader>['reads'] = []
  return {
    reads,
    client: {
      seasons: async leagueId => {
        expect(leagueId).equals('lea_demo')
        return await new Promise((resolve, reject) => {
          reads.push({
            answer: list => {
              resolve({ seasons: list, more: false })
            },
            fail: () => {
              reject(new Error('offline'))
            }
          })
        })
      }
    }
  }
}

/** The picker in a host that closes it, with a button that opens it again. */
function Host(
  props: Pick<SeasonPickerProps, 'client'> & Partial<SeasonPickerProps>
): React.ReactElement {
  const [visible, setVisible] = React.useState(true)
  return (
    <>
      <div
        role="button"
        aria-label="Open again"
        onClick={() => {
          setVisible(true)
        }}
      />
      <SeasonPicker
        leagueId="lea_demo"
        visible={visible}
        title="Choose a season"
        empty="No seasons in this league yet"
        onChoose={() => undefined}
        onClose={() => {
          setVisible(false)
        }}
        {...props}
      />
    </>
  )
}
const rows = (): Array<string | null> =>
  buttons()
    .map(node => node.getAttribute('aria-label'))
    .filter(label => label != null && /^(No season|Season \d+)$/.test(label))
const shown = (): unknown => propsOf<AppModalProps>(Modal)[0].visible

describe('the season picker', () => {
  afterEach(unmount)

  it('says a season’s dates only where its name does not', async () => {
    const spring = { startsOn: '2027-03-01', endsOn: '2027-05-31' }
    expect(seasonDates({ name: 'Spring 2027', ...spring })).equals(undefined)
    expect(seasonDates({ name: ' spring 2027 ', ...spring })).equals(undefined)
    expect(seasonDates({ name: 'Spring Ball', ...spring })).equals(
      'Spring 2027'
    )
    expect(
      seasonDates({ name: 'Spring 2027', ...spring, startsOn: '2027-03-08' })
    ).equals('Mar 8, 2027 – May 31, 2027')
    const { client, reads } = reader()
    await mount(<Host client={client} />)
    await act(async () => {
      reads[0].answer([season(30), { ...season(29), name: 'Spring 2029' }])
    })
    await settle()
    expect(find('Season 30')!.textContent).includes('Spring 2030')
    // Named by its dates: one line, and no description that repeats it.
    const named = find('Spring 2029')!
    expect(named.textContent!.match(/Spring 2029/g)).length(1)
    expect(named.getAttribute('aria-describedby')).equals(null)
  })

  it('lists every season of a long league, each with its dates, then No season', async () => {
    const { client, reads } = reader()
    const chosen: Array<string | undefined> = []
    await mount(
      <Host
        client={client}
        exceptId="szn_7"
        noSeason="Reports to Demo League directly."
        onChoose={choice => chosen.push(choice?.id)}
      />
    )
    expect(text()).includes('Choose a season')
    expect(text()).includes('Loading seasons…')
    expect(rows()).deep.equals([])
    await act(async () => {
      reads[0].answer(seasons(30))
    })
    await settle()
    expect(text()).not.includes('Loading seasons…')
    // All but the one it is opened from.
    expect(rows()).deep.equals([
      ...seasons(30)
        .map(one => one.name)
        .filter(name => name !== 'Season 7'),
      'No season'
    ])
    // Named alone, its second line read as its description.
    const row = find('Season 30')!
    expect(
      document.getElementById(row.getAttribute('aria-describedby')!)!
        .textContent
    ).equals('Spring 2030')
    expect(find('No season')!.textContent).includes(
      'Reports to Demo League directly.'
    )
    await press('Season 1')
    expect(chosen).deep.equals(['szn_1'])
    expect(shown()).equals(false)
    await press('Open again')
    await act(async () => {
      reads[1].answer(seasons(2))
    })
    await press('No season')
    expect(chosen).deep.equals(['szn_1', undefined])
  })

  it('reads nothing when its host holds the seasons, and says its own second line', async () => {
    const { client, reads } = reader()
    await mount(
      <Host
        client={client}
        seasons={seasons(2)}
        detailOf={one => `Majors takes ${one.name}’s dates`}
      />
    )
    expect(rows()).deep.equals(['Season 2', 'Season 1'])
    expect(text()).includes('Majors takes Season 2’s dates')
    expect(reads).length(0)
  })

  it('says when there is none to choose, and Cancel changes nothing', async () => {
    const { client, reads } = reader()
    const chosen: unknown[] = []
    await mount(
      <Host
        client={client}
        exceptId="szn_1"
        onChoose={choice => chosen.push(choice)}
      />
    )
    await act(async () => {
      reads[0].answer(seasons(1))
    })
    expect(text()).includes('No seasons in this league yet')
    expect(rows()).deep.equals([])
    await press('Cancel')
    expect(shown()).equals(false)
    expect(chosen).deep.equals([])
  })

  it('says when the seasons cannot load, and Retry reads them again', async () => {
    const { client, reads } = reader()
    await mount(<Host client={client} noSeason="Reports to its league." />)
    await act(async () => {
      reads[0].fail()
    })
    await settle()
    expect(document.querySelector('[role="alert"]')!.textContent).equals(
      'The seasons could not load.'
    )
    // Nothing is offered until the seasons are known.
    expect(rows()).deep.equals([])
    await press('Retry')
    expect(reads).length(2)
    await act(async () => {
      reads[1].answer(seasons(1))
    })
    await settle()
    expect(document.querySelector('[role="alert"]')).equals(null)
    expect(rows()).deep.equals(['Season 1', 'No season'])
  })

  it('tells its host of a league with none, but not once closed', async () => {
    const { client, reads } = reader()
    let none = 0
    await mount(<Host client={client} noSeason="" onNone={() => none++} />)
    await press('Cancel')
    await act(async () => {
      reads[0].answer([])
    })
    expect(none).equals(0)
    await press('Open again')
    expect(reads).length(2)
    await act(async () => {
      reads[1].answer([])
    })
    expect(none).equals(1)
    expect(rows()).deep.equals([])
  })

  it('waits on iOS until it is up to tell its host of none, which closes it', async () => {
    const os = Platform.OS
    try {
      Platform.OS = 'ios'
      const { client, reads } = reader()
      let none = 0
      await mount(<Host client={client} noSeason="" onNone={() => none++} />)
      const risen = async (): Promise<void> => {
        await act(async () => {
          await propsOf<AppModalProps>(Modal)[0].onShow?.(undefined as never)
        })
      }
      await act(async () => {
        reads[0].answer([])
      })
      // Still coming up, and still loading to whoever looks.
      expect(none).equals(0)
      expect(text()).includes('Loading seasons…')
      await risen()
      expect(none).equals(1)
      // Closed before it was up: nothing to tell.
      await press('Cancel')
      await press('Open again')
      await act(async () => {
        reads[1].answer([])
      })
      await press('Cancel')
      await risen()
      expect(none).equals(1)
    } finally {
      Platform.OS = os
    }
  })

  it('slides up and back down, and fades with Reduce Motion', async () => {
    for (const [reduced, animation] of [
      [false, 'slide'],
      [true, 'fade']
    ] as const) {
      const restore = preferMotion(reduced)
      try {
        await mount(<Host client={reader().client} />)
        expect(propsOf<AppModalProps>(Modal)[0]).includes({
          visible: true,
          animationType: animation,
          presentationStyle: 'fullScreen'
        })
      } finally {
        restore()
      }
      await unmount()
    }
  })
})
