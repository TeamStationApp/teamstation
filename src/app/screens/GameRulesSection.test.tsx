import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React from 'react'

import type { TeamStationClient } from '../../common/api'
import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame
} from '../../common/gameRules/forGame'
import {
  layOutAll,
  mount,
  preferMotion,
  redraw,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { ipride, softballGame } from '../../test/softballRules'
import { GameRulesSection } from './GameRulesSection'

describe('Game Rules in Game Settings', () => {
  afterEach(unmount)

  const reads: string[] = []
  const section = (
    rules: GameRulesForGame | undefined,
    revision = '1'
  ): React.ReactElement => (
    <GameRulesSection
      client={
        {
          gameRules: async (id: string) => {
            reads.push(id)
            if (rules == null) throw new Error('No signal')
            return { locked: false, rules, summary: '' }
          }
        } as unknown as TeamStationClient
      }
      gameId="gam_1"
      revision={revision}
      gap={1}
    />
  )

  it('shows a softball game’s set and six settings, with nothing to change', async () => {
    reads.length = 0
    await mount(section(softballGame({ homeRunLimit: 3 })))
    await settle()
    expect(reads).deep.equals(['gam_1'])
    for (const [label, value] of [
      ['Rule set', 'iPride'],
      ['Home run limit', '3'],
      ['Home run over the limit', 'Ends inning'],
      ['Foul with two strikes', 'One free foul'],
      ['Starting count', '1-1'],
      ['Fielders', '10'],
      ['Missing batter', 'Out']
    ])
      expect(text()).includes(label + value)
    expect(
      document.querySelectorAll('[role="radio"], [role="tab"], [role="button"]')
    ).has.length(0)
  })

  it('names each team’s own limit where they differ, and one still to be chosen', async () => {
    const rules = ipride({ homeRunLimit: 5 })
    const game: GameRulesForGame = {
      rules,
      homeRunLimit: { home: 5, away: null },
      pending: [],
      answer: null
    }
    await mount(section(game))
    await settle()
    expect(text()).includes('Home run limit5 home, Unlimited away')
    await redraw(section({ ...game, pending: ['homeRuns'] }, '2'))
    await settle()
    expect(text()).includes('Home run limitChosen at game start')
  })

  it('cross-fades a changed value, and leaves drawn as it was when the game turns to Baseball', async () => {
    const drawn = (): string => document.body.textContent ?? ''
    const restore = preferMotion(false)
    await mount(section(softballGame({ homeRunLimit: 3 })))
    await settle()
    await layOutAll()
    expect(drawn()).includes('Home run limit3')
    await redraw(section(softballGame({ homeRunLimit: 7 }), '2'))
    await settle(40)
    expect(drawn()).includes('Home run limit7')
    expect(drawn(), 'the old value fades out over it').includes(
      'Home run limit3'
    )
    await settle(600)
    expect(drawn()).includes('Home run limit7')
    expect(drawn()).not.includes('Home run limit3')
    await redraw(section(BASEBALL_GAME_RULES, '3'))
    await settle(40)
    expect(drawn(), 'on its way out').includes('Rule setiPride')
    await settle(600)
    expect(drawn()).equals('')
    restore()
  })

  it('shows nothing for a Baseball game, or when the rules cannot be read', async () => {
    for (const rules of [BASEBALL_GAME_RULES, undefined]) {
      await mount(section(rules))
      await settle()
      expect(text()).equals('')
      await unmount()
    }
  })
})
