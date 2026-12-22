/**
 * The fielding positions in scorebook order. A side `scoringGame` seeds
 * fields its n-th player (jersey `n`) at `POSITIONS[n - 1]`. Kept apart from
 * `scoringGame`, which loads the server's configuration, so test rigs can
 * read it without a server.
 */
export const POSITIONS = ['P', 'C', '1B', '2B', 'SS', '3B', 'LF', 'CF', 'RF']
