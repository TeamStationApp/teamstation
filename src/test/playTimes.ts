import { replayPlays } from '../common/scoring/gumbo'
import { forPlayback } from '../common/scoring/playbackTimes'
import type { SessionContext, StoredGame } from '../common/scoring/session'

/** When each action of a stored game plays beside its video, in log order. */
export function playTimes(
  stored: StoredGame,
  context: SessionContext
): string[] {
  const times: string[] = []
  replayPlays(
    {
      plays: stored.plays.map(forPlayback),
      currentPlay: forPlayback(stored.currentPlay)
    },
    context,
    (_state, _atBatIndex, time) => {
      if (time != null) times.push(time)
    }
  )
  return times
}
