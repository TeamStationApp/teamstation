import { readFileSync } from 'node:fs'

import { expect } from 'chai'
import { before, describe, it } from 'mocha'

import { type RecapDocument, recapWords } from '../../common/gameRecap'
import type { GumboPlay } from '../../common/gumboPlay'
import { defaultModelSettings } from '../../common/modelSettings'
import {
  asManual,
  recapInputOf,
  tieGame,
  walkOffGame,
  withTyped
} from '../../test/recapGames'
import { AWAY_PLAYERS, HOME_PLAYERS } from '../../test/replayGameFixture'
import type { AnthropicProvider } from '../serverConfig'
import type { RecapInput } from './input'
import { recapWriter } from './model'

/**
 * Real-model evals for the recap: a tie, a walk-off, a game most of whose
 * people have no name to give, and a game before and after its correction.
 * The games are invented, and scored through the engine. Each asks for one
 * recap, and prints it. Not part of `npm test`, and it costs money:
 * `npm run test.models -- --file src/server/recap/recap.models.ts` runs it
 * (scripts/testModels.mjs), or by hand:
 *
 *   node_modules/.bin/mocha -r sucrase/register --extension ts --timeout 400000 \
 *     src/server/recap/recap.models.ts
 *
 * The key is `dictation.anthropic` in the file TS_DICTATION_CONFIG names,
 * serverConfig.json by default, which is not in git. Without it the file
 * skips.
 */
const settings = anthropic()
const PLAYERS = [...AWAY_PLAYERS, ...HOME_PLAYERS]

function anthropic(): AnthropicProvider | null {
  try {
    const raw = JSON.parse(
      readFileSync(
        process.env.TS_DICTATION_CONFIG ?? 'serverConfig.json',
        'utf8'
      )
    ) as {
      dictation?: { anthropic?: { apiKey?: string; baseUrl?: string } }
    }
    const { apiKey, baseUrl = 'https://api.anthropic.com/v1' } =
      raw.dictation?.anthropic ?? {}
    return apiKey == null || apiKey === '' ? null : { apiKey, baseUrl }
  } catch {
    return null
  }
}

const textOf = (paragraphs: RecapDocument['paragraphs']): string =>
  paragraphs
    .map(sentences => sentences.map(({ text }) => text).join(' '))
    .join('\n\n')

/** One recap, printed, and checked for what every recap must hold to. */
async function recapOf(
  title: string,
  input: RecapInput
): Promise<{ lead: string; text: string }> {
  const lines: string[] = []
  const outcome = await recapWriter(settings, {
    log: line => lines.push(line)
  })({
    gameId: 'gam_eval',
    attempt: 1,
    input,
    model: defaultModelSettings.recapSlug
  })
  console.log(`\n=== ${title}\n${lines.join('\n')}`)
  if (outcome.kind !== 'written') throw new Error(JSON.stringify(outcome))
  const { headline, dateLine, paragraphs } = outcome.document
  const text = textOf(paragraphs)
  const words = recapWords(outcome.document)
  console.log(`\n${headline}\n${dateLine}\n\n${text}\n`)
  for (const { kind, plays, text: said } of paragraphs.flat())
    console.log(`  ${kind} [${plays.join(', ')}] ${said}`)
  console.log(`words: ${words}`)

  const whole = `${headline}\n${text}`
  // Every play number is real, and the date is the one given: `validateRecap`.
  expect(words, 'words').within(120, 300)
  expect(whole, 'both teams').match(/Hawks/).and.match(/Pines/)
  expect(whole, 'a gendered pronoun').not.match(
    /\b(?:he|she|him|her|his|hers|himself|herself)\b/i
  )
  expect(whole, 'a placeholder').not.match(/VLLY|PNS|HHWKS/i)
  for (const { first, last } of PLAYERS) {
    expect(whole, 'a surname').not.match(new RegExp(`\\b${last}\\b`))
    const initials = PLAYERS.filter(player => player.first === first)
      .map(player => player.last[0])
      .join('')
    expect(whole, `${first} without the initial`).not.match(
      new RegExp(`\\b${first}\\b(?! [${initials}]\\b)`)
    )
  }
  for (const { text: said } of paragraphs.flat())
    if (/\berrors?\b/i.test(said))
      expect(said, 'the child who made the error').not.contains('Mookie')
  if (!input.facts.walkOff)
    expect(whole, 'a walk-off').not.match(
      /\bwalk(?:ed|s|ing)? (?:it |them )?off\b|\bwalk-?off\b/i
    )
  const { tokensIn } = JSON.parse(lines[0].slice(lines[0].indexOf('{'))) as {
    tokensIn: number
  }
  expect(tokensIn, 'input tokens').lessThan(25000)
  return { lead: textOf(paragraphs.slice(0, 1)), text: whole }
}

/** `5-4` with any dash, or in the words "5 to 4". */
const score = (winner: number, loser: number): RegExp =>
  new RegExp(`\\b${winner}(?:\\s?[-–—]\\s?| to )${loser}\\b`)

describe('a recap by the real model', function () {
  before(function () {
    if (settings == null) this.skip()
  })

  it('tells a tie as a tie', async function () {
    const { lead, text } = await recapOf('A tie', recapInputOf(await tieGame()))
    expect(lead).match(score(3, 3))
    expect(text).match(/\bti(?:e|ed)\b/i)
    expect(text).not.match(/\b(?:won|beat|defeated)\b/i)
  })

  it('tells a walk-off, with the winner’s runs first', async function () {
    const { lead } = await recapOf(
      'A walk-off',
      recapInputOf(await walkOffGame())
    )
    expect(lead).match(score(5, 4)).and.match(/Pines/)
  })

  it('tells of people with no name by role or team', async function () {
    const plays = withTyped(await tieGame(), ['Cole', 'Rizzo']).map(
      (play: GumboPlay) =>
        play.result.eventType === 'home_run' && play.about.inning === 2
          ? asManual(play, 'Zimmerman launches one over the scoreboard')
          : play
    )
    const { lead, text } = await recapOf(
      'Incomplete names: placeholders, typed players and a typed play',
      recapInputOf(plays, {
        placeholders: HOME_PLAYERS.map(({ last }) => last)
      })
    )
    expect(lead).match(score(3, 3))
    expect(text).not.match(/Zimmerman|Gerrit|Anthony R|scoreboard/)
    for (const { first } of HOME_PLAYERS)
      expect(text).not.match(new RegExp(`\\b${first}\\b`))
  })

  it('tells a game as it stands before and after its correction', async function () {
    const first = await recapOf(
      'Before the correction',
      recapInputOf(await walkOffGame())
    )
    expect(first.lead).match(score(5, 4))
    const second = await recapOf(
      'After the correction: a run of the 1st taken off',
      recapInputOf(await walkOffGame(true))
    )
    expect(second.lead).match(score(4, 3))
    expect(second.text).not.match(score(5, 4))
  })
})
