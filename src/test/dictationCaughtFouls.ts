import type { ListedPlayer } from '../common/scoring/rosterNames'

/**
 * Sentences of a caught foul, of what is not one, and of who caught a ball,
 * each with what its words say. The tests of the shared reading, of the
 * server's rules and of the app's completion all read them with one roster,
 * `caughtFoulRoster`, so the two sides are held to the same answers.
 */
export interface CaughtFoulPhrase {
  said: string
  /** A caught foul with no place, no fielder and no tip. */
  unplaced: boolean
  /** The words place the ball. */
  placed: boolean
  /** The words name who caught it, or who may have. */
  fielderNamed: boolean
}

/**
 * The invented players the sentences are read with, as `rosterPrompt` lists
 * them. Each side's first nine play P, C, 1B, 2B, 3B, SS, LF, CF and RF, and
 * the rest are on its bench. The home side is in the field.
 */
export const caughtFoulRoster: Record<'away' | 'home', ListedPlayer[]> = {
  away: [
    { name: 'Nico V.', jersey: '3' },
    { name: 'Blake K.', jersey: '61' },
    { name: 'Casey N.', jersey: '96' },
    { name: 'Alex L.', jersey: '11' },
    { name: 'Evan C.', jersey: '32' },
    { name: 'Indigo S.', jersey: '8' },
    { name: 'Fran D.', jersey: '46' },
    { name: 'Glen I.', jersey: '67' },
    { name: 'Kai Q.', jersey: '62' }
  ],
  home: [
    { name: 'Rio P.', jersey: '28' },
    { name: 'Cam O.', jersey: '52' },
    { name: 'Noa S.', jersey: '10' },
    { name: 'Remy C.', jersey: '20' },
    { name: 'Matt C.', jersey: '50' },
    { name: 'Sol P.', jersey: '90' },
    { name: 'Ren L.', jersey: '65' },
    { name: 'Sam R.', jersey: '9' },
    { name: 'Will C.', jersey: '2' },
    { name: 'Leo De La C.', jersey: '33' },
    { name: 'Mary Ann S.', jersey: '14' },
    { name: 'Mary A.', jersey: '' }
  ]
}

/** Both sides' players, as `rosterNames` reads them from a context. */
export const caughtFoulPlayers: ListedPlayer[] = [
  ...caughtFoulRoster.away,
  ...caughtFoulRoster.home
]

/** A caught foul the words neither place nor give a fielder. */
const unplaced = (said: string): CaughtFoulPhrase => ({
  said,
  unplaced: true,
  placed: false,
  fielderNamed: false
})
/** No unplaced caught foul, and what the words do say. */
const other = (
  said: string,
  says: { placed?: boolean; fielderNamed?: boolean } = {}
): CaughtFoulPhrase => ({
  said,
  unplaced: false,
  placed: says.placed ?? false,
  fielderNamed: says.fielderNamed ?? false
})
const named = (said: string): CaughtFoulPhrase =>
  other(said, { fielderNamed: true })
const placed = (said: string): CaughtFoulPhrase => other(said, { placed: true })
const both = (said: string): CaughtFoulPhrase =>
  other(said, { placed: true, fielderNamed: true })

export const caughtFoulPhrases: CaughtFoulPhrase[] = [
  // What follows "to" is no fielder.
  unplaced('Fouls out to end the inning.'),
  unplaced('Foul popout to end the inning.'),
  unplaced('Pops out foul to end the inning.'),
  // A fielder by name, or "short", with any verb of a catch.
  named('Foul popout, Remy grabs it.'),
  named('Foul pop up, Remy hauls it in.'),
  named('Foul popout, short grabs it.'),
  named('Foul pop caught by number 20.'),
  named('Foul pop caught by number twenty.'),
  named('Foul pop caught by Leo.'),
  named('Foul pop caught by Leo De La Cruz.'),
  named('Foul pop caught by Mary Ann.'),
  named('Foul popout, catcher.'),
  // A name nobody listed has.
  unplaced('Foul pop caught by Jordan.'),
  // A foul pitch, then a fair out.
  other('Two fouls and he pops out.'),
  other('Foul ball, he pops out.'),
  // A runner caught.
  other('Foul ball, runner caught leaning off first.'),
  other('Foul ball, the runner is caught between first and second.'),
  other('Foul ball, the runner is caught in a pickle.'),
  // A fielder who did something else.
  unplaced('Foul popout, the catcher throws to second and the runner is out.'),
  // Where the pitch crossed the plate.
  unplaced('Fastball over the plate, he fouls out.'),
  // The catch in the next clause; with none, it was not caught.
  unplaced('Foul pop. Caught.'),
  unplaced("Foul pop. It's caught."),
  other('Foul pop.'),
  // Nobody, said where a fielder would be.
  unplaced('Foul pop caught by surprise.'),
  unplaced('Foul popout, nobody makes the catch look easy.'),
  // Off the bat is no pitch fouled off.
  unplaced('Foul pop off the end of the bat, caught.'),
  // A right-hander is no side.
  unplaced('The right-hander gets a foul popout.'),

  // A runner only on a base says nothing of the catch.
  named('Foul pop with a runner on first, the catcher has it.'),
  named('Foul pop up, runners on first and third, the catcher takes it.'),
  named(
    'Foul pop. The runner on first tags, the catcher catches it and throws him out at second.'
  ),
  // A catch that may be the ball's or a throw's names nobody to credit, yet
  // is not nobody's.
  named(
    'Foul pop. The runner tags, the catcher has the ball and tags him out at home.'
  ),
  // The catch of a throw.
  unplaced('Foul popout. The runner tags, the throw is caught by the catcher.'),
  placed(
    'Fly ball to left. The runner tags, the throw home is caught by the catcher, and he is out at the plate.'
  ),
  both(
    'Pop fly to left. The runner tags, the catcher has the ball and tags him out at home.'
  ),
  both(
    'Pop fly to left. The runner tags, the catcher catches it and tags him out at home.'
  ),
  both(
    'Fly ball to left. The runner tags, the shortstop catches it and throws him out at home.'
  ),
  named(
    'Pop up to third. The runner tags, the second baseman catches it and tags him.'
  ),
  both(
    'Pop fly to left, the runner tags and scores, and the left fielder makes the catch for the third out.'
  ),
  named(
    'Line drive caught by the shortstop, he steps on second to double off the runner, then throws it away at first.'
  ),
  // A runner sent to a base is not the fielder there.
  placed('Fly out to center sends Evan to third.'),
  placed('Fly out to center moving Evan to third.'),
  placed('Fly out to center sends him to third.'),

  // A caught foul its words do not place.
  unplaced('The runner on second tags up to third on the foul popout.'),
  unplaced('Foul pop up, caught.'),
  // "Foul territory" and "the foul line" say only that it was foul.
  unplaced('He flies out in foul territory, foul ball caught.'),
  unplaced('Foul pop up near the foul line, caught.'),
  unplaced('He fouls out, the runner tags to third.'),
  unplaced('He fouled out.'),
  unplaced('Foul ball caught.'),
  // A runner's plate, and words that say nothing of the ball.
  unplaced('Foul popout, the runner on third tags and crosses the plate.'),
  unplaced('Foul popout retires the side.'),
  unplaced('Foul pop up, caught, two left on base.'),
  unplaced('Foul pop up, caught, and the runner stands at first.'),

  // No foul was caught.
  other('Ball one.'),
  other('Foul ball.'),
  other('Foul ball, strike two.'),
  named('Flies out to the pitcher'),
  other('Foul ball, strike two, and the runner is caught stealing second.'),
  other("Foul ball, then he's caught looking."),
  other('Foul ball, and the runner is caught napping off first.'),
  other('Foul ball, the runner is caught off second.'),
  other('Foul ball, the runner is caught trying to steal second.'),
  other(
    'Foul ball, and the runner is caught in a rundown between first and second.'
  ),
  // A foul pitch, then a fair out in a later clause.
  named('Fouled off two pitches, then pops up to second.'),
  named('Fouled one off, then pops up to second.'),
  other('He fouls one off, then pops out.'),
  other('Fouled it off, then flies out.'),
  other('Foul ball, then he pops out.'),
  other('Foul ball, then a fly out.'),
  other('Foul ball, strike one. Then he pops out.'),
  named('Foul ball. Fly out to second.'),
  named('Foul ball, strike two. Kai pops out to Remy.'),
  named('Foul ball, strike one. Then he pops out to first.'),

  // A caught foul placed: a side, the plate, the edge of foul ground.
  placed('Foul pop to the left of third, caught.'),
  both('Foul pop near third, caught by the pitcher.'),
  both('Fouls out to the third baseman on the left side.'),
  placed('Foul fly deep into left field, caught.'),
  placed('Foul popup behind the plate, caught.'),
  placed('Foul pop back by the backstop, caught.'),
  placed('Popped up foul near the screen, caught.'),
  placed('Foul pop in front of the plate, caught.'),
  placed('Foul pop near home plate, caught.'),
  placed('Popped up foul by home, caught.'),
  placed('Foul fly caught at the wall.'),
  placed('Foul fly caught against the fence.'),
  placed('Foul fly caught in the stands.'),
  placed('Foul pop reaching into the seats, caught.'),
  placed('Foul pop caught in front of the dugout.'),
  placed('Foul pop caught leaning over the railing.'),
  placed('Foul pop caught at the rail.'),
  placed('Foul fly caught by the bullpen.'),
  placed('Foul pop caught on the tarp.'),
  placed('Foul pop caught just shy of the line.'),
  // Its fielder named: his title is no side.
  named('Foul ball caught by the first baseman.'),
  named('He fouls out to second.'),
  named('Foul pop caught by Remy.'),
  named('Foul popout, Remy makes the catch.'),
  // A foul tip is the catcher's.
  other('Foul tip, caught.')
]
