import { expect } from 'chai'
import { describe, it } from 'mocha'

import { caughtFoulWords, unplacedCaughtFoul } from './caughtFoul'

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
