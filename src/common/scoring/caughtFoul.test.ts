import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  caughtFoulPhrases,
  caughtFoulPlayers
} from '../../test/dictationCaughtFouls'
import {
  caughtFoulReading,
  caughtFoulWords,
  fieldersSaid,
  unplacedCaughtFoul
} from './caughtFoul'

describe('what the words say of a caught foul', function () {
  it('finds a caught foul its words do not place', function () {
    for (const said of [
      // e2e dictation E21, the sentence the rule was written for.
      'The runner on second tags up to third on the foul popout.',
      'Foul pop up, caught.',
      // "Foul territory" and "the foul line" say only that it was foul.
      'He flies out in foul territory, foul ball caught.',
      'Foul pop up near the foul line, caught.',
      'He fouls out, the runner tags to third.',
      'He fouled out.',
      // A runner's plate, and words that say nothing of the ball.
      'Foul popout, the runner on third tags and crosses the plate.',
      'Foul popout retires the side.',
      'Foul pop up, caught, two left on base.',
      // A runner who stands on a base is no place the ball went.
      'Foul pop up, caught, and the runner stands at first.'
    ])
      expect(unplacedCaughtFoul(said), said).equals(true)
  })

  it('finds none where no foul was caught', function () {
    for (const said of [
      'Ball one.',
      'Foul ball.',
      'Foul ball, strike two.',
      'Flies out to the pitcher',
      // A runner or a third strike caught.
      'Foul ball, strike two, and the runner is caught stealing second.',
      "Foul ball, then he's caught looking.",
      'Foul ball, and the runner is caught napping off first.',
      'Foul ball, the runner is caught off second.',
      'Foul ball, the runner is caught trying to steal second.',
      'Foul ball, and the runner is caught in a rundown between first and second.',
      // A foul pitch, then a fair out in a later clause.
      'Fouled off two pitches, then pops up to second.',
      'Fouled one off, then pops up to second.',
      'He fouls one off, then pops out.',
      'Fouled it off, then flies out.',
      'Foul ball, then he pops out.',
      'Foul ball, then a fly out.',
      'Foul ball, strike one. Then he pops out.',
      'Foul ball. Fly out to second.',
      'Foul ball, strike two. Kai pops out to Remy.',
      'Foul ball, strike one. Then he pops out to first.'
    ])
      expect(unplacedCaughtFoul(said), said).equals(false)
  })

  it('finds a caught foul placed, its fielder named, or a foul tip', function () {
    const cases: Array<[string, Partial<ReturnType<typeof caughtFoulWords>>]> =
      [
        ['Foul pop to the left of third, caught.', { placed: true }],
        ['Foul pop near third, caught by the pitcher.', { placed: true }],
        ['Fouls out to the third baseman on the left side.', { placed: true }],
        ['Foul fly deep into left field, caught.', { placed: true }],
        // The plate as a place: by it, never a runner's.
        ['Foul popup behind the plate, caught.', { placed: true }],
        ['Foul pop back by the backstop, caught.', { placed: true }],
        ['Popped up foul near the screen, caught.', { placed: true }],
        ['Foul pop in front of the plate, caught.', { placed: true }],
        ['Foul pop near home plate, caught.', { placed: true }],
        ['Popped up foul by home, caught.', { placed: true }],
        // The ground at the edge of foul territory: far from the plate.
        ['Foul fly caught at the wall.', { placed: true }],
        ['Foul fly caught against the fence.', { placed: true }],
        ['Foul fly caught in the stands.', { placed: true }],
        ['Foul pop reaching into the seats, caught.', { placed: true }],
        ['Foul pop caught in front of the dugout.', { placed: true }],
        ['Foul pop caught leaning over the railing.', { placed: true }],
        ['Foul pop caught at the rail.', { placed: true }],
        ['Foul fly caught by the bullpen.', { placed: true }],
        ['Foul pop caught on the tarp.', { placed: true }],
        ['Foul pop caught just shy of the line.', { placed: true }],
        // A fielder by position, by his base or name, or as the catch.
        // A fielder's title names him, not a side: no place.
        [
          'Foul ball caught by the first baseman.',
          { placed: false, fielderNamed: true }
        ],
        ['He fouls out to second.', { fielderNamed: true }],
        ['Foul pop caught by Remy.', { fielderNamed: true }],
        ['Foul popout, Remy makes the catch.', { fielderNamed: true }],
        ['Foul tip, caught.', { tip: true }]
      ]
    for (const [said, expected] of cases) {
      expect(caughtFoulWords(said), said).deep.include(expected)
      expect(unplacedCaughtFoul(said), said).equals(false)
    }
  })

  it('reads a runner plate and words with no place in them as no place', function () {
    for (const said of [
      'Foul popout, the runner on third tags and crosses the plate.',
      'Foul popout retires the side.',
      'He flies out in foul territory, foul ball caught.',
      'Foul pop up near the foul line, caught.',
      'The runner on second tags up to third on the foul popout.'
    ])
      expect(caughtFoulWords(said), said).deep.equals({
        placed: false,
        fielderNamed: false,
        tip: false
      })
  })
})

describe('what the words say of a caught foul, read with the players listed', function () {
  for (const { said, unplaced, placed, fielderNamed } of caughtFoulPhrases)
    it(`reads "${said}"`, function () {
      const { tip, ...reading } = caughtFoulReading(said, caughtFoulPlayers)
      expect(reading).deep.equals({ unplaced, placed, fielderNamed })
      expect(tip).equals(/foul tip/i.test(said))
    })

  // Beside the shared list: what each exclusion must not take with it.
  for (const said of [
    'Foul popout, no one out.',
    'Pop fly, caught in foul territory.',
    'Pops out, foul.',
    'Pops foul. Nice catch.',
    "Foul ball, the runner tags, it's caught.",
    'Foul pop with a runner on first, caught.',
    'The lefty fouls out.',
    'Foul popout. The catcher takes the throw.',
    // A player nobody listed.
    'Foul popout, Jordan grabs it.'
  ])
    it(`finds an unplaced caught foul in "${said}"`, function () {
      expect(caughtFoulReading(said, caughtFoulPlayers).unplaced).equals(true)
    })
  for (const said of [
    'Foul ball, not caught.',
    'Foul ball, nobody catches it.',
    'Foul pop. No catch.',
    'Foul ball caught by a fan.',
    'Foul pop. The runner is caught off first.',
    'Fouls the pitch off, then a fly out.',
    'Foul ball, Evan is caught.',
    'Foul ball, strike two. Caught looking.',
    'Pops out after a foul.',
    'Foul tip off the bat, caught.'
  ])
    it(`finds none in "${said}"`, function () {
      expect(caughtFoulReading(said, caughtFoulPlayers).unplaced).equals(false)
    })

  it('takes "over the plate" for a place where the ball is said to be', function () {
    const placed = (said: string): boolean =>
      caughtFoulReading(said, caughtFoulPlayers).placed
    expect(placed('Foul pop over the plate, caught.')).equals(true)
    expect(placed('The pitch is over the plate and he fouls out.')).equals(
      false
    )
  })

  it('names nobody by name when no player is listed', function () {
    expect(caughtFoulReading('Foul pop caught by Remy.', [])).deep.equals({
      unplaced: true,
      placed: false,
      fielderNamed: false,
      tip: false
    })
  })
})

describe('the fielders the words give a ball', function () {
  const given = (said: string): string[] =>
    fieldersSaid(said, caughtFoulPlayers).map(fielder =>
      'position' in fielder ? fielder.position : fielder.player.name
    )

  const cases: Array<[said: string, fielders: string[]]> = [
    // By name, by number, and a name nobody has.
    ['Foul popout, Remy grabs it.', ['Remy C.']],
    ['Foul pop up, Remy Cho hauls it in.', ['Remy C.']],
    ['Foul pop caught by number 20.', ['Remy C.']],
    ['Fly ball to #9.', ['Sam R.']],
    ['Foul pop caught by Leo.', ['Leo De La C.']],
    ['Foul pop caught by Leo De La Cruz.', ['Leo De La C.']],
    ['Foul pop caught by Mary Ann.', ['Mary Ann S.']],
    ['Foul pop caught by Mary.', ['Mary Ann S.', 'Mary A.']],
    ['Foul pop caught by Jordan.', []],
    // Each way a catch is said.
    ['Foul popout, short grabs it.', ['SS']],
    ['Pop up, the first baseman reels in the ball.', ['1B']],
    ['Fly ball, the center fielder made a great running catch.', ['CF']],
    ['Foul pop, the catcher squeezes the foul pop.', ['C']],
    ['Foul pop, the catcher’s got it.', ['C']],
    ['Foul popout, catcher.', ['C']],
    ['Foul pop caught near the line by the first baseman.', ['1B']],
    ['Fly ball caught by the diving left fielder.', ['LF']],
    ['Pop up, second takes it.', ['2B']],
    // Two fielders.
    ['Pop up, short grabs it, no, third grabs it.', ['SS', '3B']],
    ['Fly ball, Sam has it, caught by Sam.', ['Sam R.']],
    // Not a catch, or not his.
    ['The catcher throws to second.', []],
    ["Foul pop, the catcher can't catch it.", []],
    ['Pop up, the runner on first takes it.', []],
    ["Pop up by the catcher's box.", []],
    ['Foul popout, nobody makes the catch look easy.', []],
    ['The catcher drifts back and back and then he finally catches it.', []],
    // Who it was hit to, when nobody is said to have caught it.
    ['Pops up to second.', ['2B']],
    ['Fouled off two pitches, then pops up to second.', ['2B']],
    ['Line drive to short, caught.', ['SS']],
    ['Lines out to third base.', ['3B']],
    ['Grounds out to short.', ['SS']],
    ['Flies out right to Remy at second.', ['Remy C.']],
    ['Kai pops out to Remy.', ['Remy C.']],
    ['Pop up to third. The runner tags and is thrown out at second.', ['3B']],
    ['Fouls out to end the inning.', []],
    ['Pop up to the third base side.', []],
    ['Fly ball to short left.', []],
    ['Fly out, runner is out to third.', []],
    // Who caught it over who it was hit to.
    ['Pop up to second, the shortstop makes the catch.', ['SS']],
    ['Pop up to third, caught by the pitcher.', ['P']],
    // A runner sent to a base.
    ['Fly out to center sends Evan to third.', []],
    ['Fly out to center moving Evan to third.', []],
    ['Fly out to center sends him to third.', []],
    ['Fly out moves Evan to third.', []],
    // A catch of a throw.
    [
      'Fly ball to left. The runner tags, the throw home is caught by the catcher, and he is out at the plate.',
      []
    ],
    [
      'Pop fly to left. The runner tags, the catcher has the ball and tags him out at home.',
      []
    ],
    [
      'Pop fly to left. The runner tags, the catcher catches it and tags him out at home.',
      []
    ],
    ['Fly ball, the left fielder fires home, the catcher grabs it.', []],
    ['Fly ball to deep left. The relay is caught by the shortstop.', []],
    [
      'Pop up to third. The runner tags, the second baseman catches it and tags him.',
      ['3B']
    ],
    [
      'Pop up to third. The runner tags, the second baseman catches it and throws him out at first.',
      ['3B']
    ],
    [
      'Popped a foul fly to third. The runner tags, the second baseman catches it and throws him out at first.',
      ['3B']
    ],
    ['Foul popout. The runner tags, the throw is caught by the catcher.', []],
    [
      'Foul pop. The runner tags, the catcher has the ball and tags him out at home.',
      []
    ],
    [
      'Fly ball to left. The runner tags, the shortstop catches it and throws him out at home.',
      []
    ],
    // The ball's own catch, a runner or a throw said or not.
    ['Foul pop with a runner on first, the catcher has it.', ['C']],
    ['Foul pop with a runner on first and one out, Cam has it.', ['Cam O.']],
    ['Foul pop up, runners on first and third, the catcher takes it.', ['C']],
    [
      'Foul pop. The runner on first tags, the catcher catches it and throws him out at second.',
      ['C']
    ],
    [
      'Pop fly to left, the runner tags and scores, and the left fielder makes the catch for the third out.',
      ['LF']
    ],
    [
      'Line drive caught by the shortstop, he steps on second to double off the runner, then throws it away at first.',
      ['SS']
    ],
    ['Fly ball caught by the left fielder, who throws home.', ['LF']],
    ['Pickoff throw to first. Pop up, the catcher has it.', ['C']]
  ]
  for (const [said, fielders] of cases)
    it(`gives ${fielders.length === 0 ? 'nobody' : fielders.join(' and ')} in "${said}"`, function () {
      expect(given(said)).deep.equals(fielders)
    })
})
