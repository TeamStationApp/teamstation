import { asRosterEntry, type RosterEntry } from '../../common/api'
import type { Position } from '../../common/scoring/state'
import { userIdOfGumbo } from '../../common/userId'
import { lstrings } from '../locales/strings'
import { PRACTICE_ID_BASE, type PracticeTeam } from './practiceGame'
import logos from './practiceLogos.json'

type Hand = 'right' | 'left'

/** Name, jersey, positions, batting side and throwing hand. */
type Player = [
  name: string,
  jersey: string,
  positions: Position[],
  bats: Hand | 'switch',
  throws: Hand
]

const INFIELD: Position[] = ['1B', '2B', '3B', 'SS']
const OUTFIELD: Position[] = ['LF', 'CF', 'RF']

/**
 * Every name below joins one MLB player's first name to another's last name,
 * and no first or last name comes twice across the two teams, so a spoken
 * name can only mean one player.
 */
const HOME: Player[] = [
  ['Shohei Skubal', '17', ['P'], 'left', 'right'],
  ['Mookie Rutschman', '35', ['C'], 'switch', 'right'],
  ['Elly Freeman', '44', ['1B'], 'left', 'left'],
  ['Gunnar Semien', '2', ['2B'], 'right', 'right'],
  ['Bryce Machado', '13', ['3B'], 'right', 'right'],
  ['Yordan Lindor', '12', ['SS'], 'switch', 'right'],
  ['Cal Soto', '22', ['LF'], 'left', 'left'],
  ['Vladimir Judge', '99', ['CF'], 'right', 'right'],
  ['Corbin Betts', '50', ['RF'], 'right', 'right'],
  ['Adley Wheeler', '45', ['P'], 'left', 'left'],
  ['Fernando Raleigh', '29', ['C'], 'switch', 'right'],
  ['Tarik Seager', '5', INFIELD, 'left', 'right'],
  ['Aaron Tatis', '23', OUTFIELD, 'right', 'right']
]

const AWAY: Player[] = [
  ['Bobby Skenes', '30', ['P'], 'right', 'right'],
  ['Salvador Realmuto', '10', ['C'], 'right', 'right'],
  ['Rafael Olson', '28', ['1B'], 'left', 'right'],
  ['Corey Altuve', '27', ['2B'], 'right', 'right'],
  ['Manny Devers', '11', ['3B'], 'left', 'right'],
  ['Freddie Witt', '7', ['SS'], 'right', 'right'],
  ['Gleyber Acuña', '42', ['LF'], 'right', 'right'],
  ['Jazz Buxton', '25', ['CF'], 'right', 'right'],
  ['Julio Harper', '3', ['RF'], 'left', 'right'],
  ['Yoshinobu Sale', '51', ['P'], 'left', 'left'],
  ['Byron Contreras', '24', ['C'], 'right', 'right'],
  ['Trea Henderson', '8', INFIELD, 'left', 'right'],
  ['Ketel Alvarez', '4', OUTFIELD, 'switch', 'right']
]

/** Who Add Existing Player finds in practice, whichever teams are playing. */
const FREE: Player[] = [
  ['Ozzie Springer', '1', OUTFIELD, 'switch', 'right'],
  ['Cedric Bregman', '31', ['3B', 'SS'], 'right', 'right'],
  ['Masyn Arenado', '18', ['3B'], 'right', 'right'],
  ['Dansby Yelich', '20', ['LF'], 'left', 'right'],
  ['Teoscar Bichette', '19', ['SS', '2B'], 'right', 'right'],
  ['Framber Webb', '62', ['P'], 'left', 'left'],
  ['Kodai Strider', '34', ['P'], 'right', 'right'],
  ['Willy Volpe', '9', ['SS'], 'right', 'right']
]

/** Each list's people take the hundred ids from its own place in the block. */
function entries(players: Player[], block: number): RosterEntry[] {
  return players.map(([name, jersey, positions, bats, throws], index) => {
    const gumboId = PRACTICE_ID_BASE + block * 100 + index
    return asRosterEntry({
      userId: userIdOfGumbo(gumboId),
      gumboId,
      shortName: name,
      nameFormat: 'full',
      avatarUrl: null,
      jersey,
      positions: [...positions],
      bats,
      throws,
      isPlayer: true,
      role: 'member',
      section: 'player',
      staffRoles: [],
      inheritedFrom: null
    })
  })
}

export const PLACEHOLDER_HOME: PracticeTeam = {
  id: 'practice-herons',
  name: 'Pine Valley Herons',
  logoUrl: logos.pineValleyHerons,
  affiliations: lstrings.practice_placeholder_team,
  placeholder: true,
  roster: entries(HOME, 0)
}

export const PLACEHOLDER_AWAY: PracticeTeam = {
  id: 'practice-foxes',
  name: 'Copper Hill Foxes',
  logoUrl: logos.copperHillFoxes,
  affiliations: lstrings.practice_placeholder_team,
  placeholder: true,
  roster: entries(AWAY, 1)
}

export const FREE_AGENTS: RosterEntry[] = entries(FREE, 2)
