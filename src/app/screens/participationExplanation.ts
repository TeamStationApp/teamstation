/** Leaving a division, or ending a team's place in one, that manages nothing. */
export const participationExplanation =
  'Ending participation leaves all scheduled games and management parents unchanged.'

/** Beside a team's divisions while one of them manages it. */
export const managedParticipationHint =
  'Leaving a division that manages the team also ends its management. Scheduled games stay as they are.'

/** What ending a team's participation does where the division manages it. */
export function managementEnds(division: string, team: string): string {
  return `${division} also stops managing ${team}, and its administrators lose their access to the team. Scheduled games stay as they are.`
}
