import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  type FiveFourWords,
  fiveFourWords,
  fromHisTurn,
  upToNextBatter
} from './fiveFourWords'

const TRAIL: FiveFourWords = { trail: 'safe' }
const LEAD: FiveFourWords = { lead: 'safe' }
const BOTH: FiveFourWords = { lead: 'safe', trail: 'safe' }
const ONLY_LEAD: FiveFourWords = { lead: 'out', trail: 'safe' }
const ONLY_TRAIL: FiveFourWords = { lead: 'safe', trail: 'out' }

describe('the words of a 5-4 double play', function () {
  const cases: ReadonlyArray<[string, FiveFourWords, FiveFourWords?]> = [
    ['5-4 double play.', {}],
    ['No 5-4 double play.', {}],
    // The play itself, denied after it.
    ['5-4 double play attempt, they couldn’t turn it.', TRAIL],
    ['They go for the 5-4 double play but didn’t complete it.', TRAIL],
    ['5-4 double play attempt, can’t complete the throw home.', {}],
    ['5-4 double play, they almost turned it.', TRAIL],
    ['5-4 double play, they nearly completed the double play.', TRAIL],
    ['5-4 double play, they couldn’t turn it in time.', TRAIL],
    ['5-4 double play try, they couldn’t turn it into a double play.', TRAIL],
    ['5-4 double play, they couldn’t turn it into a triple play.', {}],
    ['5-4 double play, they couldn’t turn two into three.', {}],
    ['5-4 double play, they couldn’t turn the double play into a triple.', {}],
    ['5-4 double play, they almost turned it into a triple play.', {}],
    ['5-4 double play, they turned it into a triple play.', {}],
    ['5-4 double play, they almost got the batter too.', {}],
    // A try, then only one out.
    ['They try for the 5-4 double play but only get one.', ONLY_LEAD],
    ['They attempt a 5-4 double play, only one out.', ONLY_LEAD],
    ['5 to 4 double play try, get only the lead runner.', ONLY_LEAD],
    ['5-4 double play attempt, only get the force out at second.', ONLY_TRAIL],
    ['5-4 double play attempt, just got the trail runner.', ONLY_TRAIL],
    ['5-4 double play attempt, only get the batter.', { batterOnly: true }],
    [
      '5-4 double play attempt, only get the runner at first.',
      { batterOnly: true }
    ],
    ['They tried a 5-4 double play but only got the lead runner.', ONLY_LEAD],
    ['They try the 5-4 double play but only get one.', ONLY_LEAD],
    ['5-4 double play attempted, they only got the lead runner.', ONLY_LEAD],
    ['5-4 double play tried, only got the runner at second.', ONLY_TRAIL],
    ['He tried a bunt, 5-4 double play, only get the runner at third.', {}],
    ['5-4 double play, they tried for three, only got the lead runner.', {}],
    ['5-4 double play attempt, only get the runner from third.', {}],
    ['5-4 double play attempt, only one run scores.', {}],
    ['5-4 double play, they only get the runner at third.', {}],
    // The relay, or the throw to second.
    ['5-4 double play, the relay is late.', TRAIL],
    ['5-4 double play, the relay’s a step late.', TRAIL],
    ['5-4 double play, late on the relay.', TRAIL],
    ['5-4 double play, the throw to second is just not in time.', TRAIL],
    ['5-4 double play, the throw to second base isn’t in time.', TRAIL],
    ['5-4 double play, the throw to the second baseman was late.', TRAIL],
    ['5-4 double play, the relay throw is late.', TRAIL],
    ['5-4 double play, the relay throw to second isn’t in time.', TRAIL],
    ['5-4 double play, late on the relay throw.', TRAIL],
    ['5-4 double play, the throw is late to second.', TRAIL],
    ['5-4 double play, the throw’s not in time at second base.', TRAIL],
    ['5-4 double play, the relay throw to first is late.', {}],
    ['5-4 double play, late on the relay throw to first.', {}],
    ['5-4 double play, the relay throw is late at first.', {}],
    ['5-4 double play, the throw is late to first.', {}],
    ['5-4 double play, the throw home is late.', {}],
    ['5-4 double play, the throw to second is just in time.', {}],
    ['5-4 double play, the relay is not late.', {}],
    ['5-4 double play, the relay to first is late.', {}],
    ['5-4 double play, the relay is late at first.', {}],
    ['5-4 double play, the throw is late.', {}],
    ['5 to 4 double play attempt, late in the inning.', {}],
    // A runner said safe.
    ['5-4 double play, the runner from first is safe.', TRAIL],
    ['5-4 double play, the runner from second is safe.', LEAD],
    ['5-4 double play, the runner at first is safe at second.', TRAIL],
    ['5-4 double play, the runner at first is safe.', {}],
    ['5-4 double play, the runner at second is safe.', TRAIL],
    ['5-4 double play, the runner at second is safe at third.', LEAD],
    ['5-4 double play, the runner going to second is safe.', TRAIL],
    ['5-4 double play, the runner at third is safe.', LEAD, {}],
    ['5-4 double play, the runner is safe at third.', LEAD],
    ['5-4 double play, the runner from third is safe.', {}],
    ['5-4 double play, the runner is safe at home.', {}],
    ['5-4 double play, the runner is safe.', {}],
    ['5-4 double play, the runner from first is not safe.', {}],
    ['5-4 double play, the runner from first is almost safe.', {}],
    [
      '5-4 double play, the lead runner is safe and so is the trail runner.',
      BOTH
    ],
    ['5-4 double play, the batter is safe and so is the lead runner.', LEAD],
    [
      '5-4 double play, the lead runner is safe, the trail runner is safe.',
      BOTH
    ],
    [
      '5-4 double play, the runner from second and the runner from first are safe.',
      BOTH
    ],
    ['5-4 double play, the batter and the lead runner are both safe.', LEAD],
    ['5-4 double play, the lead runner and the batter are safe.', LEAD],
    [
      '5-4 double play, they get the lead runner and the trail runner is safe.',
      TRAIL
    ],
    [
      '5-4 double play, they get the runner at second and the batter is safe.',
      {}
    ],
    ['5-4 double play, both runners are safe.', BOTH],
    ['5-4 double play, both safe.', BOTH],
    ['5-4 double play, everyone’s safe.', BOTH],
    ['5-4 double play, everyone else is safe.', {}],
    ['5-4 double play, the other runners are safe.', {}],
    // Before the numbers, only a try counts.
    ['The runner is safe at second. Then a 5-4 double play.', {}],
    ['The throw to second is late on the 5-4 double play.', {}],
    // The runner from third.
    ['5-4 double play, the runner on third holds.', { thirdHolds: true }],
    ['5-4 double play, he stays at third.', { thirdHolds: true }],
    ['5-4 double play, nobody scores.', { thirdHolds: true }],
    ['5-4 double play, the runner cannot score.', { thirdHolds: true }],
    ['5-4 double play, the runner holds at third, then scores.', {}],
    ['5-4 double play, the batter holds at first.', {}],
    ['5-4 double play, the runner holds at second.', {}]
  ]
  for (const [words, empty, loaded] of cases)
    it(`reads "${words}"`, function () {
      expect(fiveFourWords(words, false), 'third empty').deep.equals(empty)
      expect(fiveFourWords(words, true), 'third taken').deep.equals(
        loaded ?? empty
      )
    })

  it('ends where a later batter’s words begin', function () {
    for (const [words, own] of [
      ['5-4 double play. Next batter walks.', '5-4 double play. '],
      [
        '5-4 double play. The lead runner is safe. The next batter walks.',
        '5-4 double play. The lead runner is safe. The '
      ],
      ['5-4 double play and Soto singles to left.', '5-4 double play and '],
      [
        '5-4 double play, safe at first. A walk.',
        '5-4 double play, safe at first'
      ],
      [
        'Soto flies out. Next batter hits into a 5-4 double play.',
        'Soto flies out. Next batter hits into a 5-4 double play.'
      ],
      ['Soto walks. Next batter flies out.', 'Soto walks. ']
    ])
      expect(
        upToNextBatter(words, words.startsWith('Soto') ? [] : ['Soto'])
      ).equals(own)
  })
  it('begins where its own batter’s words do', function () {
    for (const [words, own] of [
      ['5-4 double play.', '5-4 double play.'],
      ['He flies out. Then a 5-4 double play.', '. Then a 5-4 double play.'],
      [
        'He flies out and the next batter hits into a 5-4 double play.',
        'next batter hits into a 5-4 double play.'
      ],
      [
        'A pop up, Soto grounds into a 5-4 double play.',
        'Soto grounds into a 5-4 double play.'
      ]
    ])
      expect(fromHisTurn(words, ['Soto'])).equals(own)
  })
})
