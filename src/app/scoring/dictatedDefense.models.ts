import { readFileSync } from 'node:fs'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  actionFromTagSlots,
  promptContext,
  toolSchema
} from '../../common/scoring/actions'
import { BASEBALL_GAME_RULES } from '../../common/scoring/gameRules'
import {
  rosterPrompt,
  rosterToolSchema
} from '../../common/scoring/rosterCommands'
import { SELF_PITCH, SELF_PITCH_ID } from '../../common/scoring/state'
import { Interpretation } from '../../server/dictation/interpreter'
import { gameFixture } from '../../test/gameFixture'
import { scoringSession } from '../../test/scoringSession'
import { softballGame } from '../../test/softballRules'
import { atRest, initialScoringState, scoringReducer } from './scoringMachine'
import { playerRef } from './scoringSelectors'

/** Real interpreter through canonical scoring, Gumbo credits and every throw.
 * A real-model eval: `npm run test.models` runs it (scripts/testModels.mjs),
 * or by hand `mocha -r sucrase/register --timeout 180000` with
 * TS_DICTATION_CONFIG naming a config that holds the key.
 */
interface Example {
  said: string
  runner: boolean
  /** A softball team pitches to itself: nobody is credited at P. */
  selfPitch?: boolean
  /** Every throw drawn, where the case is about them. */
  throws?: string[]
  /** Runner, fielder (his position where nobody plays it) and credit. */
  credits: Array<[number, number | string, string]>
  outs: number
}

const IPRIDE = softballGame({ homeRunLimit: 1 })

describe('dictated defensive routes through the real interpreter', function () {
  this.timeout(180000)
  const examples: Example[] = [
    {
      said: '6-4-3 double play',
      runner: true,
      throws: ['14>13', '13>12'],
      credits: [
        [5, 14, 'f_assist'],
        [5, 13, 'f_putout'],
        [1, 13, 'f_assist'],
        [1, 12, 'f_putout']
      ],
      outs: 2
    },
    {
      said: 'Grounder fielded by the first baseman and thrown to the pitcher for the out',
      runner: false,
      throws: ['12>10'],
      credits: [
        [1, 12, 'f_assist'],
        [1, 10, 'f_putout']
      ],
      outs: 1
    },
    {
      said: 'One six three double play',
      runner: true,
      selfPitch: true,
      credits: [
        [5, 14, 'f_putout'],
        [1, 14, 'f_assist'],
        [1, 12, 'f_putout']
      ],
      outs: 2
    },
    {
      said: 'Grounds out to the pitcher',
      runner: false,
      selfPitch: true,
      credits: [[1, 12, 'f_putout']],
      outs: 1
    },
    {
      said: 'Grounder to the first baseman, flips to the pitcher covering first for the out',
      runner: false,
      selfPitch: true,
      credits: [
        [1, 12, 'f_assist'],
        [1, 'P', 'f_putout']
      ],
      outs: 1
    },
    {
      said: 'Pops out to the pitcher',
      runner: false,
      selfPitch: true,
      credits: [[1, 'P', 'f_putout']],
      outs: 1
    },
    {
      said: 'Grounder to the pitcher, error on the pitcher',
      runner: false,
      selfPitch: true,
      credits: [
        [1, 'P', 'f_fielded_ball'],
        [1, 'P', 'f_fielding_error']
      ],
      outs: 0
    }
  ]
  for (const example of examples) {
    const rules = example.selfPitch === true ? IPRIDE : BASEBALL_GAME_RULES
    it(`${example.said}${example.selfPitch === true ? ', off a team that pitches to itself' : ''}`, async function () {
      const config = JSON.parse(
        readFileSync(
          process.env.TS_DICTATION_CONFIG ?? 'serverConfig.json',
          'utf8'
        )
      ).dictation?.anthropic
      if (typeof config?.apiKey !== 'string' || config.apiKey === '')
        throw new Error(
          'Configure dictation.anthropic before running interpreter integration tests'
        )
      const before = initialScoringState(scoringSession(gameFixture), true)
      if (example.selfPitch === true) {
        before.session.gameData.rules = IPRIDE
        before.session.liveData.boxscore.teams.home.defense.P = SELF_PITCH_ID
        before.session.liveData.linescore.defense.P = SELF_PITCH
      }
      if (example.runner)
        before.session.liveData.linescore.offense.first = playerRef(
          before.session,
          5
        )
      const turn = await new Interpretation(
        {
          apiKey: config.apiKey,
          baseUrl: config.baseUrl ?? 'https://api.anthropic.com/v1',
          model: 'claude-haiku-5-5',
          api: 'messages',
          tools: toolSchema(rules).filter(t => t.name !== 'lineup'),
          rosterTools: rosterToolSchema(rules),
          ...(example.selfPitch === true ? { rules } : {}),
          keepsBases: true
        },
        `${promptContext(before.session)}\nROSTERS\n${rosterPrompt(before.session, ['away', 'home'])}`,
        example.said
      ).start()
      expect(turn.kind, JSON.stringify(turn)).equals('actions')
      if (turn.kind !== 'actions') return
      let state = scoringReducer(before, {
        type: 'DICTATED',
        transcript: example.said,
        // The model names players by tag slot, as the server's route maps them.
        actions: turn.actions.map(action =>
          actionFromTagSlots(action, before.session.meta.tagOrder)
        )
      })
      expect(state.dictationQuestion, JSON.stringify(turn)).equals(undefined)
      const throws: string[] = []
      for (let i = 0; i < 60 && !atRest(state); i++) {
        const p = state.presentation
        if (p != null) {
          if (p.kind === 'throw') throws.push(`${p.thrower}>${p.receiver}`)
          if (p.kind === 'hit' && p.stage === 'swing')
            state = scoringReducer(state, {
              type: 'PRESENTATION_CONTACT',
              id: p.id,
              generation: p.generation
            })
          const now = state.presentation!
          state = scoringReducer(state, {
            type: 'PRESENTATION_DONE',
            id: now.id,
            generation: now.generation,
            stage: now.stage
          })
        } else {
          const motion = state.motions.find(m => !m.complete && m.held !== true)
          if (motion == null) break
          state = scoringReducer(state, {
            type: 'MOTION_DONE',
            id: motion.id,
            generation: motion.generation
          })
        }
      }
      if (example.throws != null) expect(throws).deep.equals(example.throws)
      expect(state.session.liveData.linescore.outs).equals(example.outs)
      const { allPlays, currentPlay } = state.session.liveData.plays
      const play = allPlays.at(-1) ?? currentPlay!
      expect(
        play.runners.flatMap(r =>
          (r.credits ?? []).map(c => [
            r.details.runner.id,
            c.player?.id ?? c.position,
            c.credit
          ])
        ),
        JSON.stringify(turn)
      ).deep.equals(example.credits)
      console.log(
        JSON.stringify({
          said: example.said,
          actions: turn.actions,
          throws,
          credits: example.credits
        })
      )
      expect(
        scoringReducer(state, { type: 'UNDO' }).session.liveData.linescore.outs
      ).equals(0)
    })
  }
})
