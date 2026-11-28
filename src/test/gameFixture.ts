import { asGameDetail } from '../common/api'
import { withNamedSides } from '../common/openSides'

// A scheduled game a scorekeeper sees, shared by the scoring tests and the
// real-model evals. It lives outside a test file so that importing it loads
// no tests: mocha registers an imported file's tests under the importer.
export const gameFixture = withNamedSides(
  asGameDetail({
    nonMemberView: false,
    id: 'g1',
    awayTeamId: 'away',
    homeTeamId: 'home',
    awayTeamName: 'Owls',
    homeTeamName: 'Hawks',
    divisionId: null,
    startAt: null,
    venue: null,
    status: 'scheduled',
    homeScore: null,
    awayScore: null,
    ingestStatus: 'pending',
    ingestMessage: null,
    // Seen by a scorekeeper, so the Score Game tab is on offer.
    canScore: true,
    assignedRoles: { away: [], home: ['scorekeeper'] },
    videos: []
  })
)
