import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'

import type { TeamStationClient } from '../../common/api'
import type { StoredGameRules } from '../../common/gameRules/stored'
import type { RuleLevel } from '../../common/gameRules/types'
import { layOutAll } from '../../test/easedIn'
import {
  buttons,
  find,
  mount,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { preferMotion, restoreMotion } from '../../test/heldSheets'
import { GameRulesScreen } from './GameRulesScreen'

interface Detail {
  canManage: boolean
  gameRules?: StoredGameRules | null
  leagueGameRules?: StoredGameRules | null
}

/** A level's detail and what is saved to it; `fail` refuses the next calls. */
class Server {
  reads: unknown[] = []
  saves: unknown[] = []
  fail: { load?: unknown; save?: unknown } = {}
  /** When set, a save waits for it. */
  hold?: Promise<void>

  constructor(public detail: Detail) {}

  readonly client = {
    group: async (ref: unknown) => {
      this.reads.push(ref)
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- a rejection that is not an Error too
      if (this.fail.load != null) throw this.fail.load
      return this.detail
    },
    updateGroup: async (ref: unknown, fields: unknown) => {
      await this.hold
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- a rejection that is not an Error too
      if (this.fail.save != null) throw this.fail.save
      this.saves.push([ref, fields])
    }
  } as unknown as TeamStationClient
}

const league = (own: StoredGameRules | null): Server =>
  new Server({ canManage: true, gameRules: own, leagueGameRules: null })
const division = (
  own: StoredGameRules | null,
  above: StoredGameRules | null
): Server =>
  new Server({ canManage: true, gameRules: own, leagueGameRules: above })

describe('Game Rules screen', () => {
  afterEach(unmount)

  const events: string[] = []
  async function open(server: Server, level: RuleLevel): Promise<void> {
    events.length = 0
    await mount(
      <GameRulesScreen
        client={server.client}
        level={level}
        id={`${level}1`}
        onNotice={message => events.push(message)}
        onCancel={() => events.push('left')}
      />
    )
    await settle()
  }
  const rule = (key: string): HTMLElement | null =>
    document.querySelector(`[data-testid="game-rule-${key}"]`)
  const says = (key: string): string => rule(key)?.textContent ?? ''
  const radio = (group: string, label: string): HTMLElement => {
    const node = document.querySelector<HTMLElement>(
      `[role="radiogroup"][aria-label="${group}"] [role="radio"][aria-label="${label}"]`
    )
    expect(node, `${group}: ${label}`).not.equals(null)
    return node!
  }
  const checked = (group: string): string | null | undefined =>
    document
      .querySelector(
        `[role="radiogroup"][aria-label="${group}"] [aria-checked="true"]`
      )
      ?.getAttribute('aria-label')
  const tap = async (node: HTMLElement): Promise<void> => {
    await act(async () => {
      node.click()
    })
    await settle()
  }
  const segment = async (row: string, label: string): Promise<void> => {
    const node = document.querySelector<HTMLElement>(
      `[role="tablist"][aria-label="${row}"] [role="tab"][aria-label="${label}"]`
    )
    expect(node, `${row}: ${label}`).not.equals(null)
    await tap(node!)
  }
  const off = (label: string): boolean =>
    find(label)?.closest('[aria-disabled="true"]') != null ||
    (find(label) as HTMLButtonElement | undefined)?.disabled === true

  const SET = 'Rule set'
  const BETWEEN = 'Home run limit between divisions'

  it('offers three sets, and shows softball’s settings and a league’s rule between divisions only in softball', async () => {
    const server = league(null)
    await open(server, 'league')
    expect(server.reads).deep.equals([{ kind: 'league', id: 'league1' }])
    expect(checked(SET)).equals('Baseball')
    expect(rule('homeRunLimit')).equals(null)
    expect(text()).not.includes(BETWEEN)
    expect(off('Save')).equals(true)

    await tap(radio(SET, 'iPride'))
    expect(checked(SET)).equals('iPride')
    expect(says('homeRunLimit')).includes('Unlimited').and.includes('Default')
    expect(checked(BETWEEN)).equals('Each team its own')
    await tap(radio(BETWEEN, 'Chosen at game start'))
    await press('Save')
    await settle()
    expect(server.saves).deep.equals([
      [
        { kind: 'league', id: 'league1' },
        { gameRules: { set: 'ipride', betweenDivisions: 'choose' } }
      ]
    ])
    // Saved, the page stays, and says so.
    expect(events).deep.equals(['Game Rules saved'])
    expect(off('Save')).equals(true)
    expect(find('Done')).not.equals(undefined)

    await tap(radio(SET, 'Baseball'))
    await settle(600)
    expect(rule('homeRunLimit')).equals(null)
    expect(text()).not.includes(BETWEEN)
  })

  for (const reduced of [false, true])
    it(`shrinks softball’s settings away with Reduce Motion ${reduced ? 'on' : 'off'}, what is below moving along`, async () => {
      const putBack = layOutAll()
      preferMotion(reduced)
      try {
        await open(league({ set: 'ipride' }), 'league')
        await act(async () => {
          radio(SET, 'Baseball').click()
        })
        const leaving = rule('homeRunLimit')?.closest<HTMLElement>(
          '[aria-hidden="true"]'
        )
        expect(leaving, 'on its way out').not.equals(null)
        expect(leaving?.style.position, 'in its place').not.equals('absolute')
        expect(parseFloat(leaving?.style.height ?? '')).within(1, 40)
        await settle(600)
        expect(rule('homeRunLimit')).equals(null)
      } finally {
        restoreMotion()
        putBack()
      }
    })

  it('sets a division’s own limit over its league’s, and resets it', async () => {
    const server = division(null, { set: 'ipride', homeRunLimit: 1 })
    await open(server, 'division')
    expect(checked(SET)).equals('iPride')
    expect(says('homeRunLimit')).includes('League')
    expect(says('fielders')).includes('Default')
    // Whose limit applies between divisions is the league's to say.
    expect(text()).not.includes(BETWEEN)
    expect(find('Reset Home run limit')).equals(undefined)

    await press('Increase Home run limit')
    await settle()
    expect(says('homeRunLimit')).includes('2').and.includes('Custom')
    await segment('Foul with two strikes', 'Out')
    await press('Save')
    await settle()
    expect(server.saves.at(-1)).deep.equals([
      { kind: 'division', id: 'division1' },
      { gameRules: { homeRunLimit: 2, twoStrikeFoul: 'out' } }
    ])

    await press('Reset Home run limit')
    await press('Reset Foul with two strikes')
    await settle()
    expect(says('homeRunLimit')).includes('1').and.includes('League')
    await press('Save')
    await settle()
    // Nothing of its own is stored as nothing.
    expect(server.saves.at(-1)).deep.equals([
      { kind: 'division', id: 'division1' },
      { gameRules: null }
    ])
  })

  it('gives up a division’s own set with Reset, following its league again and keeping its settings', async () => {
    const server = division(
      { set: 'usaSoftball', homeRunLimit: 2 },
      { set: 'ipride' }
    )
    await open(server, 'division')
    expect(checked(SET)).equals('USA Softball')
    await press('Reset Rule set')
    await settle()
    expect(checked(SET)).equals('iPride')
    expect(says('homeRunLimit')).includes('2').and.includes('Custom')
    await press('Save')
    await settle()
    expect(server.saves).deep.equals([
      [
        { kind: 'division', id: 'division1' },
        { gameRules: { homeRunLimit: 2 } }
      ]
    ])
  })

  it('goes back to Baseball with Reset where nothing above sets rules, and its settings leave', async () => {
    const server = league({ set: 'ipride' })
    await open(server, 'league')
    await press('Reset Rule set')
    await settle(600)
    expect(checked(SET)).equals('Baseball')
    expect(rule('homeRunLimit')).equals(null)
    await press('Save')
    await settle()
    expect(server.saves).deep.equals([
      [{ kind: 'league', id: 'league1' }, { gameRules: null }]
    ])
  })

  it('stores no limit as null, one step past the highest', async () => {
    const server = new Server({
      canManage: true,
      gameRules: { set: 'usaSoftball', homeRunLimit: 12 }
    })
    await open(server, 'team')
    await press('Increase Home run limit')
    await settle()
    expect(says('homeRunLimit')).includes('Unlimited')
    await press('Save')
    await settle()
    expect(server.saves).deep.equals([
      [
        { kind: 'team', id: 'team1' },
        { gameRules: { set: 'usaSoftball', homeRunLimit: null } }
      ]
    ])
  })

  it('waits for Save only while the draft differs, and offers Cancel then', async () => {
    const server = league({ set: 'ipride', fielders: 9 })
    await open(server, 'league')
    expect(off('Save')).equals(true)
    await segment('Fielders', '10')
    expect(off('Save')).equals(false)
    expect(find('Cancel')).not.equals(undefined)
    await segment('Fielders', '9')
    expect(off('Save')).equals(true)
    await press('Done')
    expect(events).deep.equals(['left'])
    expect(server.saves).deep.equals([])
  })

  it('keeps the draft of a refused save and says why, and an edit made while one is under way', async () => {
    const server = league({ set: 'ipride' })
    await open(server, 'league')
    await segment('Fielders', '9')
    server.fail.save = new Error('Those rules were refused')
    await press('Save')
    await settle()
    expect(text()).includes('Those rules were refused')
    expect(says('fielders')).includes('Custom')
    server.fail.save = 'gone'
    await press('Save')
    await settle()
    expect(text()).includes('Game Rules could not be saved. Retry.')

    server.fail.save = undefined
    let store = (): void => undefined
    server.hold = new Promise(resolve => {
      store = resolve
    })
    await press('Save')
    expect(off('Cancel')).equals(true)
    await segment('Starting count', '0-0')
    await act(async () => {
      store()
    })
    await settle()
    expect(server.saves).deep.equals([
      [
        { kind: 'league', id: 'league1' },
        { gameRules: { set: 'ipride', fielders: 9 } }
      ]
    ])
    expect(text()).not.includes('Retry.')
    expect(says('startCount')).includes('Custom')
    expect(off('Save')).equals(false)
  })

  it('offers Retry when the rules do not load, and reads them again', async () => {
    const server = league({ set: 'ipride' })
    server.fail.load = new Error('No signal')
    await open(server, 'league')
    expect(text()).includes('No signal')
    server.fail.load = 'gone'
    await press('Retry')
    await settle()
    expect(text()).includes('Game Rules could not load. Retry.')
    server.fail.load = undefined
    await press('Retry')
    await settle()
    expect(checked(SET)).equals('iPride')
    expect(server.reads).has.length(3)
  })

  it('has nothing to set for a reader, or for a team that plays by its league’s rules', async () => {
    for (const detail of [
      { canManage: false },
      { canManage: true },
      { canManage: false, gameRules: null }
    ]) {
      await open(new Server(detail), 'team')
      expect(
        document.querySelector('[role="radiogroup"]'),
        JSON.stringify(detail)
      ).equals(null)
      expect(buttons().map(node => node.textContent)).not.include('Save')
      await press('Done')
      expect(events).deep.equals(['left'])
      await unmount()
    }
  })
})
