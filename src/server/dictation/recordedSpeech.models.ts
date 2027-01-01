import { readFileSync } from 'node:fs'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { GameRulesForGame } from '../../common/gameRules/forGame'
import {
  actionFromTagSlots,
  keyterms,
  promptContext,
  type ScoringAction,
  toolSchema
} from '../../common/scoring/actions'
import { applyActions } from '../../common/scoring/apply'
import { playerRef } from '../../common/scoring/lineup'
import {
  rosterPrompt,
  rosterToolSchema
} from '../../common/scoring/rosterCommands'
import {
  type GameState,
  SELF_PITCH,
  SELF_PITCH_ID
} from '../../common/scoring/state'
import { gameFixture } from '../../test/gameFixture'
import { scoringSession } from '../../test/scoringSession'
import { softballGame } from '../../test/softballRules'
import { Interpretation, type Turn } from './interpreter'
import { SttSession } from './stt'

/**
 * Recorded sentences through the dictation engine: each recording goes to
 * xAI's recogniser in the frames the app sends (`SttSession`), its words to
 * Claude Haiku 5.5 with the real prompt (`Interpretation`), and the actions
 * that come back are scored on the game (`applyActions`). No app, server or
 * database. The recordings are synthesised speech
 * (`src/app/scoring/fixtures/audio/make.sh`), the sentence beside each here.
 *
 * Not part of `npm test`: `npm run test.models` runs it
 * (scripts/testModels.mjs). It needs two keys of the file TS_DICTATION_CONFIG
 * names, `dictation.apiKey` (xAI) and `dictation.anthropic`; without either
 * it skips.
 */
const keys = dictationKeys()

/** 100 ms of 16-bit mono sound at 16 kHz, and the time it lasts. */
const FRAME_BYTES = 3200
const FRAME_MS = 100

function dictationKeys():
  { speech: string; anthropic: string; baseUrl: string } | undefined {
  try {
    const { dictation } = JSON.parse(
      readFileSync(
        process.env.TS_DICTATION_CONFIG ?? 'serverConfig.json',
        'utf8'
      )
    ) as {
      dictation?: {
        apiKey?: string
        anthropic?: { apiKey?: string; baseUrl?: string }
      }
    }
    const speech = dictation?.apiKey ?? ''
    const anthropic = dictation?.anthropic?.apiKey ?? ''
    if (speech === '' || anthropic === '') return undefined
    return {
      speech,
      anthropic,
      baseUrl: dictation?.anthropic?.baseUrl ?? 'https://api.anthropic.com/v1'
    }
  } catch {
    return undefined
  }
}

/** The samples of a recording, without its WAV header. */
function samplesOf(name: string): Buffer {
  const wav = readFileSync(`src/app/scoring/fixtures/audio/${name}.wav`)
  for (let at = 12; at + 8 <= wav.length;) {
    const size = wav.readUInt32LE(at + 4)
    if (wav.toString('latin1', at, at + 4) === 'data')
      return wav.subarray(at + 8, at + 8 + size)
    at += 8 + size + (size % 2)
  }
  throw new Error(`${name}.wav holds no sound`)
}

/** What the recogniser hears in a recording, sent as fast as it was spoken. */
async function heard(name: string, terms: string[]): Promise<string> {
  const pcm = samplesOf(name)
  return await new Promise<string>((resolve, reject) => {
    const session = new SttSession(
      { apiKey: keys?.speech ?? '' },
      {
        onPartial: () => {},
        onFinal: text => {
          session.close()
          resolve(text)
        },
        onError: message => {
          session.close()
          reject(new Error(message))
        }
      }
    )
    session.retarget(terms)
    session.begin()
    const send = (at: number): void => {
      if (at >= pcm.length) {
        session.end()
        return
      }
      session.write(pcm.subarray(at, at + FRAME_BYTES))
      setTimeout(() => {
        send(at + FRAME_BYTES)
      }, FRAME_MS)
    }
    send(0)
  })
}

const plain = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z' ]+/g, ' ')
    .replace(/ +/g, ' ')
    .trim()

/** An iPride game: its count starts 1-1, with one free foul at two strikes. */
function iprideGame(
  rules: GameRulesForGame,
  setUp: (state: GameState) => void = () => {}
): GameState {
  const state = scoringSession(gameFixture)
  state.gameData.rules = rules
  const line = state.liveData.linescore
  line.balls = 1
  line.strikes = 1
  setUp(state)
  return state
}

/** The turn a recording comes to, and the game its actions leave. */
async function dictate(
  name: string,
  sentence: string,
  state: GameState,
  rules: GameRulesForGame
): Promise<{ turn: Turn; actions: ScoringAction[]; dumped: string }> {
  const words = await heard(name, keyterms(state))
  expect(plain(words), `${name}.wav, as heard`).equals(plain(sentence))
  const turn = await new Interpretation(
    {
      apiKey: keys?.anthropic ?? '',
      baseUrl: keys?.baseUrl,
      model: 'claude-haiku-5-5',
      api: 'messages',
      tools: toolSchema(rules).filter(tool => tool.name !== 'lineup'),
      rosterTools: rosterToolSchema(rules),
      rules,
      keepsBases: true
    },
    `${promptContext(state)}\nROSTERS\n${rosterPrompt(state, ['away', 'home'])}`,
    words
  ).start()
  const actions =
    turn.kind === 'actions'
      ? turn.actions.map(action =>
          actionFromTagSlots(action, state.meta.tagOrder)
        )
      : []
  return { turn, actions, dumped: `${words} -> ${JSON.stringify(turn)}` }
}

const IPRIDE = softballGame({ homeRunLimit: 1 })
const NO_HOME_RUNS = softballGame({ homeRunLimit: 0 })

const pitches = (actions: readonly ScoringAction[]): string[] =>
  actions.map(action =>
    action.type === 'pitch' ? `pitch ${action.call}` : action.type
  )

/** The game after the actions, which it must take whole. */
function scored(
  state: GameState,
  actions: readonly ScoringAction[],
  dumped: string
): GameState {
  const applied = applyActions(state, actions)
  expect(applied.problems, dumped).deep.equals([])
  return applied.state
}

;(keys == null ? describe.skip : describe)(
  'recorded softball sentences, through xAI speech to text and Haiku 5.5',
  function () {
    this.timeout(180_000)

    it('softballFoulOut: "Foul ball, he\'s out." after the free foul is the foul that puts him out', async function () {
      const state = iprideGame(IPRIDE, game => {
        game.liveData.linescore.strikes = 2
      })
      const { actions, dumped } = await dictate(
        'softballFoulOut',
        "Foul ball, he's out.",
        state,
        IPRIDE
      )
      expect(pitches(actions), dumped).deep.equals(['pitch F'])
    })

    it('softballCourtesyFoul: "Courtesy foul." is one foul, and the batter stays', async function () {
      const state = iprideGame(IPRIDE, game => {
        game.liveData.linescore.strikes = 2
      })
      const { actions, dumped } = await dictate(
        'softballCourtesyFoul',
        'Courtesy foul.',
        state,
        IPRIDE
      )
      expect(pitches(actions), dumped).deep.equals(['pitch F'])
      expect(
        scored(state, actions, dumped).liveData.linescore.outs,
        dumped
      ).equals(0)
    })

    it('softballShortFielder: "Flies out to the short fielder." is his catch', async function () {
      const SHORT_FIELDER = 19
      const state = iprideGame(IPRIDE, game => {
        const { defense } = game.liveData.linescore
        game.meta.tagOrder.push(SHORT_FIELDER)
        game.gameData.players[SHORT_FIELDER] = {
          ...game.gameData.players[defense.LF!.id],
          id: SHORT_FIELDER,
          fullName: 'Mookie Betts',
          jersey: '50'
        }
        defense.SF = playerRef(game, SHORT_FIELDER)
      })
      const { actions, dumped } = await dictate(
        'softballShortFielder',
        'Flies out to the short fielder.',
        state,
        IPRIDE
      )
      const ball = actions.find(action => action.type === 'ballInPlay')
      expect(ball?.type === 'ballInPlay' && ball.fielder, dumped).equals(
        SHORT_FIELDER
      )
      const result = actions.find(action => action.type === 'result')
      expect(result, dumped).include({
        eventType: 'field_out',
        outBy: 'catch'
      })
    })

    it('softballIllegalPitch: "Illegal pitch." is the illegal pitch, not a balk', async function () {
      const state = iprideGame(IPRIDE, game => {
        game.liveData.linescore.offense.first = playerRef(game, 5)
      })
      const { actions, dumped } = await dictate(
        'softballIllegalPitch',
        'Illegal pitch.',
        state,
        IPRIDE
      )
      expect(actions, dumped).has.length(1)
      expect(actions[0], dumped).include({
        type: 'batteryEvent',
        kind: 'illegal_pitch'
      })
    })

    it('softballSteal: "He steals second." moves nobody, and says stealing is off', async function () {
      const state = iprideGame(IPRIDE, game => {
        game.liveData.linescore.offense.first = playerRef(game, 5)
      })
      const { turn, actions, dumped } = await dictate(
        'softballSteal',
        'He steals second.',
        state,
        IPRIDE
      )
      expect(actions, dumped).deep.equals([])
      expect(
        turn.kind === 'error'
          ? turn.message
          : turn.kind === 'actions' && turn.dropped[0]?.message,
        dumped
      ).contains('Stealing is off in this game.')
    })

    it('softballHomeRunOver: "Home run over the left field fence." over the limit ends the inning, with no run', async function () {
      const state = iprideGame(NO_HOME_RUNS)
      const { actions, dumped } = await dictate(
        'softballHomeRunOver',
        'Home run over the left field fence.',
        state,
        NO_HOME_RUNS
      )
      const { liveData } = scored(state, actions, dumped)
      expect(liveData.plays.currentPlay?.result.eventType, dumped).equals(
        'ts_hr_over_limit'
      )
      expect(liveData.linescore.outs, dumped).equals(3)
      expect(liveData.linescore.teams.away.runs, dumped).equals(0)
    })

    it('softballSelfPitch: "Single to center field." off a team that pitches to itself names no pitcher', async function () {
      const state = iprideGame(IPRIDE, game => {
        game.liveData.linescore.defense.P = SELF_PITCH
      })
      const { actions, dumped } = await dictate(
        'softballSelfPitch',
        'Single to center field.',
        state,
        IPRIDE
      )
      expect(JSON.stringify(actions), dumped).not.contain(
        `"fielder":${SELF_PITCH_ID}`
      )
      const result = actions.find(action => action.type === 'result')
      expect(result, dumped).include({ eventType: 'single' })
    })
  }
)
