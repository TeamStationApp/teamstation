/**
 * How much the fixture seeds at each scale. Every amount the seed uses is here,
 * so another scale is one more entry of this table and nothing else.
 *
 * `full` is a stress run: what each shape costs at the heaviest case judged
 * realistic, at most doubled. `small` is a tenth of its population, for a local
 * run. Depths and the numbers of rows that make a shape expensive stay as they
 * are, since a person merged twice is not the shape being tested; the sizes are
 * what a local run cannot afford.
 */
export interface Amounts {
  /** Accounts with a session, which the rig connects as viewers. */
  accounts: number
  /** Publishers: each may hold four cameras on the game of their team. */
  videographers: number
  leagues: number
  divisions: number
  /**
   * The most games one division holds. A real division is about 20 teams playing
   * 20 games each, 200 in all, and this is double that: a division that fills
   * goes on in another of its league, so the history is all there however it
   * is spread.
   */
  divisionGames: number
  teams: number
  liveGames: number
  /** Finished games written play by play, which the rest are cloned from. */
  writtenFinishedGames: number
  /** Finished games whose stats the builder writes. */
  finishedGames: number
  /** More finished games, cloned for table size alone. */
  historyGames: number
  /** How long each of those is: enough to fill the tables, within the seed's time. */
  historyInnings: number
  /** The share of accounts with a direct message. */
  dmShare: number
  messagesPerDm: number

  mergedRows: number
  chainDepth: number
  guardianChildren: number
  guardianChildDepth: number
  roleTeams: number
  roleDivisions: number
  roleLeagues: number
  largeLeagueDivisions: number
  largeLeagueTeams: number
  duplicateTeams: number
  teamChainDepth: number
  longTeamGames: number
  longGameInnings: number
  crowdedViewers: number
  crowdedWorstCaseViewers: number
  largeChatMembers: number
  largeChatMessages: number
  manyChats: number
  manySessions: number

  /** Fresh copies of each shape an event uses up. */
  consumableCopies: number
  /** People each large-chat event adds. */
  chatAddPeople: number
}

export const SCALES = {
  full: {
    accounts: 5000,
    videographers: 5,
    leagues: 2,
    divisions: 6,
    divisionGames: 400,
    teams: 100,
    liveGames: 50,
    writtenFinishedGames: 10,
    finishedGames: 500,
    historyGames: 8000,
    historyInnings: 9,
    dmShare: 0.1,
    messagesPerDm: 2,

    mergedRows: 24,
    chainDepth: 10,
    guardianChildren: 8,
    guardianChildDepth: 5,
    roleTeams: 80,
    roleDivisions: 30,
    roleLeagues: 6,
    largeLeagueDivisions: 20,
    largeLeagueTeams: 300,
    duplicateTeams: 24,
    teamChainDepth: 4,
    longTeamGames: 600,
    longGameInnings: 24,
    crowdedViewers: 600,
    crowdedWorstCaseViewers: 20,
    largeChatMembers: 600,
    largeChatMessages: 10000,
    manyChats: 60,
    manySessions: 20,

    // A probe of each before and after, and two of each over a half-hour run.
    consumableCopies: 4,
    chatAddPeople: 50
  },
  small: {
    accounts: 500,
    videographers: 5,
    leagues: 2,
    divisions: 2,
    divisionGames: 400,
    teams: 10,
    liveGames: 5,
    writtenFinishedGames: 3,
    finishedGames: 50,
    historyGames: 800,
    historyInnings: 3,
    dmShare: 0.1,
    messagesPerDm: 2,

    mergedRows: 24,
    chainDepth: 10,
    guardianChildren: 8,
    guardianChildDepth: 5,
    roleTeams: 8,
    roleDivisions: 3,
    roleLeagues: 2,
    largeLeagueDivisions: 2,
    largeLeagueTeams: 30,
    duplicateTeams: 24,
    teamChainDepth: 4,
    longTeamGames: 60,
    longGameInnings: 24,
    crowdedViewers: 60,
    crowdedWorstCaseViewers: 5,
    largeChatMembers: 60,
    largeChatMessages: 1000,
    manyChats: 6,
    manySessions: 20,

    consumableCopies: 3,
    chatAddPeople: 5
  }
} satisfies Record<string, Amounts>

export type Scale = keyof typeof SCALES

export function amountsFor(
  scale: string,
  overrides: Partial<Amounts> = {}
): Amounts {
  if (!Object.hasOwn(SCALES, scale))
    throw new Error(
      `Unknown --scale ${scale}. Scales: ${Object.keys(SCALES).join(', ')}`
    )
  const amounts = { ...SCALES[scale as Scale], ...overrides }
  if (!(amounts.divisionGames >= 1))
    throw new Error(
      `A division holds at least one game, not ${amounts.divisionGames}`
    )
  // A smaller population than the table has in mind still seeds every shape.
  return {
    ...amounts,
    crowdedViewers: Math.min(amounts.crowdedViewers, amounts.accounts),
    largeChatMembers: Math.min(amounts.largeChatMembers, amounts.accounts)
  }
}
