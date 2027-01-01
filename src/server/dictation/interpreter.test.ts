import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame
} from '../../common/gameRules/forGame'
import {
  ACTION_TYPES,
  NOBODY_AT_P,
  toolSchema,
  toolsWithoutKeptBases
} from '../../common/scoring/actions'
import { unplacedCaughtFoul } from '../../common/scoring/caughtFoul'
import { PITCH_TYPE_NAMES } from '../../common/scoring/pitchType'
import { tagOf, writtenTag } from '../../common/scoring/playerTags'
import {
  ROSTER_COMMAND_TYPES,
  rosterToolSchema,
  type SaidRosterCommand
} from '../../common/scoring/rosterCommands'
import { DICTATION_VOCABULARY } from '../../common/scoring/vocabulary'
import { placePhrases } from '../../test/dictationPlacePhrases'
import { softballGame } from '../../test/softballRules'
import {
  ASK_SCORER,
  asOpenAiTools,
  callsWrittenAsText,
  type DictationExchange,
  dictationExchangeLines,
  followUp,
  gamePrompt,
  Interpretation,
  type InterpreterConfig,
  MAX_FOLLOW_UPS,
  offPlay,
  RESULT_MISSING,
  ROSTER_NOT_ASKED,
  sentenceRules,
  systemPrompt,
  type Turn,
  UNDO,
  UNDO_NOT_ASKED,
  withTags
} from './interpreter'
import {
  BALL_PLACE_INSTRUCTIONS,
  PITCH_INSTRUCTIONS,
  PLACE_INSTRUCTIONS,
  PLACE_KEYWORDS,
  placeSections
} from './placeInstructions'

interface Sent {
  url: string
  body: {
    model: string
    temperature: number
    parallel_tool_calls: boolean
    tool_choice: string
    prompt_cache_key?: string
    tools: Array<{ function: { name: string } }>
    messages: Array<{
      role: string
      content?: string | null
      tool_call_id?: string
    }>
  }
  headers: Record<string, string>
}

function call(id: string, name: string, args: unknown): object {
  return {
    id,
    type: 'function',
    function: {
      name,
      arguments: typeof args === 'string' ? args : JSON.stringify(args)
    }
  }
}

/** A provider that answers each request with the next canned reply. */
function provider(
  ...replies: Array<object | { status: number; text: string } | Error>
): { fetch: typeof fetch; sent: Sent[] } {
  const sent: Sent[] = []
  const fake = async (url: unknown, init?: RequestInit): Promise<Response> => {
    sent.push({
      url: String(url),
      body: JSON.parse(init?.body as string),
      headers: init?.headers as Record<string, string>
    })
    const next = replies.shift()
    if (next instanceof Error) throw next
    if (next != null && 'status' in next)
      return new Response(next.text, { status: next.status })
    return new Response(
      JSON.stringify({ choices: [{ message: { tool_calls: next ?? [] } }] }),
      { status: 200 }
    )
  }
  return { fetch: fake, sent }
}

function config(
  fetchImpl: typeof fetch,
  more: Partial<InterpreterConfig> = {}
): InterpreterConfig {
  return { apiKey: 'key', model: 'grok-4.7', fetch: fetchImpl, ...more }
}

describe('rules given only to the sentences that call for them', function () {
  const given = (transcript: string): string[] =>
    [...sentenceRules(transcript).matchAll(/\n\n([A-Z' ]+)\n/g)].map(
      match => match[1]
    )
  it('gives each rule to its own sentences and to no other', function () {
    expect(
      given('Double to left center, and the runner on second holds at third')
    ).deep.equals(['A RUNNER WHO HOLDS'])
    expect(
      given("Wild pitch, he steals third, but the batter's swinging")
    ).deep.equals(['A SWING ON A WILD PITCH'])
    expect(given('Flies out to the pitcher')).deep.equals([
      'A FIELDER AND NO PLACE'
    ])
    expect(given('Flies out to the short fielder')).deep.equals([
      'A FIELDER AND NO PLACE'
    ])
    expect(given('Pop fly caught by the catcher')).deep.equals([
      'A FIELDER AND NO PLACE'
    ])
    expect(given("Fielder's choice, runner out at second")).deep.equals([
      "A FIELDER'S CHOICE AND NO KIND OF BALL"
    ])
    for (const said of [
      '5-4 double play.',
      'Five four double play, batter safe at first.',
      '5 to 4 double play',
      '54 DP'
    ])
      expect(given(said), said).deep.equals(['A FIVE FOUR DOUBLE PLAY'])
    for (const said of [
      '1-2-3 double play.',
      'One two three double play',
      '1 to 2 to 3 double play',
      '123 double play'
    ])
      expect(given(said), said).deep.equals(['A ONE TWO THREE DOUBLE PLAY'])
    expect(sentenceRules('5-4 double play')).match(
      /"On second" runner to 3B, out,[^.]*"On first" runner to 2B, out\. The batter is safe at\s+first/
    )
    expect(sentenceRules('1-2-3 double play')).match(
      /"On third" runner to home, out,\s+and\s+runnerMovement of the batter to 1B, out/
    )
    for (const caught of [
      'The runner on second tags up to third on the foul popout.',
      'Foul pop up, caught.',
      'He flies out in foul territory, foul ball caught.',
      'He fouls out, the runner tags to third.',
      'He fouled out.',
      // The foul line says only that it was foul.
      'Foul pop up near the foul line, caught.'
    ])
      expect(given(caught), caught).deep.equals(['A CAUGHT FOUL AND NO PLACE'])
    for (const plain of [
      'Ball one.',
      'Wild pitch, he steals third',
      // Other double plays, and the same numbers said of something else.
      '5-4-3 double play.',
      '6-5-4 double play',
      'Six five four double play',
      '4-1-2-3 double play',
      'Double play.',
      'He grounds out 5-4',
      'A 1-2-3 inning.',
      'The 5-4 pitch',
      'Fly out to left center',
      'Single to deep right center',
      "Ground ball to the third baseman for a fielder's choice. The batter is safe at first.",
      'Sky high pop fly, center field, but the center fielder drops it, and it is an error.',
      'Routine fly ball, caught by the center fielder.',
      'Foul ball.',
      'Foul ball, strike two.',
      'Foul pop to the left of third, caught.',
      // A runner or a third strike caught is not a foul caught.
      'Foul ball, strike two, and the runner is caught stealing second.',
      "Foul ball, then he's caught looking.",
      'Foul ball, and the runner is caught napping off first.',
      'Foul ball, the runner is caught off second.',
      'Foul ball, the runner is caught trying to steal second.',
      'Foul ball, and the runner is caught in a rundown between first and second.',
      // A foul tipped off is a pitch; the pop up is fair.
      'Fouled off two pitches, then pops up to second.',
      // Behind the plate is a place: the catcher's.
      'Foul popup behind the plate, caught.',
      // So is the edge of foul ground: a wall, a fence, the stands.
      'Foul fly caught at the wall.',
      'Foul fly caught against the fence.',
      'Foul pop caught in front of the dugout.',
      // A foul pitch, then a fair ball out to a fielder or a base.
      'Foul ball, strike two. Kai pops out to Remy.',
      'Fouled one off, then pops up to second.',
      'Foul ball. Fly out to second.',
      'Foul ball, strike one. Then he pops out to first.'
    ])
      expect(given(plain), plain).deep.equals([])
  })

  it('gives the caught-foul rule exactly where the shared reading finds an unplaced caught foul', function () {
    for (const said of [
      'Foul pop up, caught.',
      'Foul popout retires the side.',
      'Foul ball, then he pops out.',
      'Foul pop caught by Remy.',
      'Foul tip, caught.',
      'Foul popout, the runner on third tags and crosses the plate.'
    ])
      expect(given(said).includes('A CAUGHT FOUL AND NO PLACE'), said).equals(
        unplacedCaughtFoul(said)
      )
  })

  it('corrects the outs only for a sentence with an out count that asks for a change, and only for an app that keeps the runners', function () {
    const corrected = 'A CORRECTED OUT COUNT'
    const rules = (transcript: string, keepsBases?: boolean): string[] =>
      [
        ...sentenceRules(transcript, keepsBases).matchAll(/\n\n([A-Z' ]+)\n/g)
      ].map(match => match[1])
    for (const said of [
      "That's two outs, fix it.",
      "That's 2 outs, fix it.",
      'There should be one out.',
      'Should be 0 outs.',
      'No outs, that was wrong.',
      'Actually nobody out.',
      'It is supposed to be 1 out.',
      'Correct that to zero outs.',
      'There should only be one out.',
      "There should've been two outs.",
      'It was supposed to still be one out.',
      'Correct the outs to two.',
      'The out count is wrong, it should be 1.',
      'Set the outs to two.',
      'No, two outs.'
    ]) {
      expect(rules(said, true), said).includes(corrected)
      expect(rules(said, false), said).not.includes(corrected)
      expect(rules(said), said).not.includes(corrected)
    }
    for (const said of [
      'Two outs.',
      'Ground out to short, two outs',
      'Fix the batter',
      'He should be out at two',
      'Fix the outs.',
      'Correct the count to two.',
      'The number of outs is two.',
      'Set the count to two.',
      'He struck out, make it two outs.',
      'Actually a called strike.'
    ])
      expect(rules(said, true), said).not.includes(corrected)
  })

  it('tells a play that states its outs from a correction of them', function () {
    const rule = sentenceRules("That's two outs, fix it.", true)
    expect(rule).match(
      /A sentence that also says what happened \([^)]*\) is that play: report the play, never the out count, and\s+send no override/
    )
    expect(rule).match(
      /"Ground out to short, that should be two outs" is the\s+ground out/
    )
    expect(rule).match(
      /This is the one exception to never reporting an out count: call gameFlow\s+with kind override and outs/
    )
    expect(rule).match(/Leave out bases, which keeps the runners/)
    expect(rule).match(
      /"That's two outs, fix it\." is gameFlow\s+with kind override and outs 2/
    )
  })

  const corrections = [
    "That's two outs, fix it.",
    'There should be one out.',
    'Actually nobody out.',
    "Actually there's only one out.",
    'There should be nobody out.',
    'There should be no outs.',
    "That's wrong, it's two outs.",
    "That's wrong, nobody's out.",
    'I got that wrong, it should be two outs.',
    "Hold on, that's wrong, two outs.",
    'Change that to two outs, it was wrong.',
    "The out count is wrong, it's two outs.",
    'The out count should be two outs.',
    'The number of outs is wrong, should be two outs.',
    'There should be two outs, not one.',
    'There are two outs, not one, fix it.',
    "We're at two outs, not one out, fix it.",
    'It should be two outs for the away team.',
    'I missed one, it should be two outs.',
    "That's wrong, there are two outs and he's still up.",
    'Actually there are two outs and the count is one and one.',
    "That's wrong, one out, count is 3-2.",
    // A word inside "should be".
    'There should only be one out.',
    'It should still be one out.',
    'There should just be one out.',
    'That should have been two outs.',
    "There should've been two outs.",
    'There was supposed to only be one out.',
    'Wait, there should only be one out.',
    // The number said apart from the outs.
    'Correct the outs to two.',
    'Correct the out count to 2.',
    'Fix the outs, there should be two.',
    'The outs are wrong, it should be two.',
    'The outs are wrong, it should only be one, not two.',
    'We have the wrong number of outs, there are two.',
    "The number of outs is wrong, it's one.",
    // A change asked for in a sentence that says only the count.
    'Set the outs to two.',
    'Change the outs to two.',
    'Change the outs from one to two.',
    'Change the out count to one.',
    'Make it two outs.',
    'Make the outs two.',
    'Update the number of outs to 2.',
    "It's two outs, not one.",
    "It isn't one out, it's two.",
    "There aren't two outs, there's only one.",
    'There should already be two outs.',
    'There already should be two outs.',
    "There shouldn't be two outs, only one.",
    'No, there are two outs.',
    'No, no outs.',
    'Sorry, two outs.',
    "Hold on, that's two outs.",
    // The outs with the runners.
    'Fix it, two outs and nobody on.',
    "Fix it, nobody's out, runners on first and second.",
    'Fix it, two outs, runner on second only.',
    'It should be one, not two outs.',
    'Two outs is wrong, it should be one.',
    'No one out, fix it.'
  ]
  // Each is offered the correction too, and is always asked about.
  const basesCorrections = [
    'Correct the bases.',
    'Fix the bases, only Casey is on, at second.',
    'Fix the bases, Casey is on third and Evan is on second.',
    'Fix the bases, nobody is on.',
    'Fix the bases, nobody on first, Casey on second.',
    'Fix the bases, take the runner off second.',
    'Fix the bases, take Casey off first.',
    'Fix the bases, move Casey to third and leave first empty.',
    'Fix the bases, the away team has a runner on second only.',
    'Fix the bases, runners on the corners.',
    'The bases are wrong, Casey is on second.',
    'The runners are wrong, Casey is on second.',
    'The bases are wrong. Casey is on second.',
    "Fix the runners. Casey's on second, not first.",
    'Fix the bases, put number 12 on third.',
    'Fix the bases: Casey is on second.',
    'Fix the bases - Casey is on second, Evan on third.',
    'Fix the bases, only Isiah Kiner-Falefa is on, at second.',
    'Fix the bases, Walker is on first, Wallace on second and Chase on third.',
    'Fix the bases, only Homer is on, at second.'
  ]
  const ordinary = [
    "Pop fly to right center field, it's caught.",
    'Ball.',
    // The count alone asks for no change.
    'Two outs.',
    'There are two outs.',
    "That's two outs.",
    'That makes two outs.',
    'No outs.',
    'No one out.',
    'Two outs, no runners on second.',
    "There's only one out.",
    // Nor does a play, whatever else is said, without a word of correction.
    'Ground out to short, two outs',
    'He struck out, make it two outs.',
    'Set down on strikes, two outs.',
    '6 to 3, not one out, two outs.',
    'One out at second, not two outs.',
    // These widen "should be" only for a number of outs.
    'He should have been out at first, but Noa dropped it.',
    'Evan should still be on second.',
    'Double to left, clears the bases.',
    'Bases loaded, nobody out.',
    'Ground ball to second, he steps on second for the force.',
    'Runner on first steals second.',
    // A correction of something else.
    'Fix the batter',
    'That should only be a ball.',
    'Correct the count to two.',
    'Fix the outs.',
    'The number of outs is two.',
    'Actually a called strike.'
  ]
  // Each has a word of correction, a count of outs or a base or runner, and
  // something more than a correction says.
  const correctedPlays = [
    // Pitches, strikeouts and walks.
    'Strike three, that should be two outs.',
    'Strikeout, that should be two outs.',
    'Strike out, that should be two outs.',
    'He struck out looking, should be two outs.',
    'Strike three swinging, that should be two outs.',
    'He whiffed, that should be two outs.',
    'He whiffs, that should be two outs.',
    'He chases, that should be two outs.',
    'Caught looking, should be two outs.',
    'Rung up, that should be two outs.',
    "That's a K, should be two outs.",
    'Dropped third strike, that should be two outs.',
    'Actually ball four, runners on first and second.',
    'Walked him, he should be on first.',
    'Actually he fouled it off, still one out.',
    'Fowl ball, that should be one out.',
    'Slider low, actually still one out.',
    'Actually he got plunked, runner on first.',
    // Batted balls.
    'Ground out to short, that should be two outs.',
    'Groundout to short, that should be two outs.',
    'Grounder to third, should be two outs.',
    "Fly out to right, that's two outs, correct.",
    'He flied out, should be two outs.',
    'Pop out to second, that should be two outs.',
    'Lined to third, that should be two outs.',
    'Sac bunt, that should be two outs.',
    'He sacrificed, the runner should be on second.',
    'Roller to Remy, that should be two outs.',
    'He bloops one, runner on first, correct.',
    'Actually it was a double, runner on second.',
    'Correct, single to left, runners on first and second advance one base.',
    'He homered, nobody on, one out, correct.',
    'Actually six four three, two outs.',
    'Actually 6-4-3, two outs.',
    'Actually he was safe at first on an error by the shortstop.',
    // Said without a word that names a play.
    '6 to 3, that should be two outs.',
    '4 to 3, should be two outs.',
    '5 to 3, actually two outs.',
    '5 3, that should be two outs.',
    '6 4 3, that should be two outs.',
    'Six to three, that should be two outs.',
    'One two three, that should be two outs.',
    'Nice play by Sol, that should be two outs.',
    'Sol made the play, that should be two outs.',
    'Sol to Noa, that should be two outs.',
    'Comebacker, that should be two outs.',
    'Robbed him, that should be two outs.',
    'Dead at the plate, that should be two outs.',
    "He's gone, that should be two outs.",
    'Squeeze play, should be two outs.',
    "He's out, that should be two outs.",
    "That's another out, it should be two outs.",
    'He missed one, that should be two outs.',
    'One away, that should be one out.',
    'Strike three, there should only be two outs.',
    'He struck out, that should have been two outs.',
    '6 to 3, correct the outs to two.',
    '6 to 1, correct the outs.',
    "It's 2 to 1, fix the outs.",
    'Ground out to short, the outs are wrong, it should be two.',
    'Nice play by Sol, fix the outs, there should be two.',
    // Outs made on someone.
    'Casey is out at second, that should be two outs.',
    'Actually the runner is out, two outs.',
    'One out at second, that should be two outs.',
    'Fix the outs, there should be one at second.',
    'No outs, at second, that should be one out.',
    'The runner on second is out stealing third, that should be two outs.',
    'Actually the runner on second got picked off, two outs.',
    'The shortstop got him at second, should be two outs.',
    'Tagged him, that should be two outs.',
    'Casey got nabbed, that should be two outs.',
    'Actually he threw to second for the force, two outs.',
    'Turned two, that should be two outs.',
    // Runners' moves.
    'Actually the runner on first steals second.',
    'Actually the runner on first stole second.',
    'Actually the runner on first steels second.',
    'Actually Casey moves up to second.',
    'Actually the runner went to third.',
    'Actually the runner scored, one out.',
    'Actually the runner on second holds at third.',
    'Wild pitch, both runners move up, that is correct.',
    'Balk, the runner should be on second.',
    // A play before the request about the bases.
    'Strike three, fix the bases.',
    'Single to left, fix the bases, Casey is on third.',
    // A play after it.
    'Fix the bases, Casey stole second.',
    'Fix the bases, single to left, Casey goes to third.',
    'Fix the bases, ground out to short.',
    'Fix the bases, ball four.',
    'Fix the bases. Strike three.',
    'Fix the bases. Single.',
    'Fix the bases: Strike.',
    'Fix the bases; Single.',
    'Fix the bases, Casey on second - Single.',
    'Fix the bases, Casey on second -Single.',
    'Fix the bases, Casey on second- Single.',
    'Fix the bases, Casey on second – Single.',
    'Fix the bases, Casey on second—Single.',
    'Fix the bases. Error at third.',
    'Fix the bases, 6 to 3, two outs.',
    'Fix the bases, Sol to Noa.',
    'Fix the bases, Casey is out at second.',
    'Fix the bases, one out at second.',
    'Fix the bases, Casey got picked off.',
    'The bases are wrong, Evan scored on the wild pitch.',
    // Runners said without the request, or without saying who they are.
    'The runner should be at third.',
    'He is supposed to be on first.',
    'The bases should be loaded.',
    'Actually two outs, bases loaded.',
    "That's the second out, fix it."
  ]

  interface Stub {
    fetch: typeof fetch
    sent: Array<{ url: string; body: Record<string, any> }>
  }
  /** A model that makes these calls, in either provider's reply. */
  const replying = (
    api: 'chat' | 'messages',
    ...replies: Array<Array<[string, unknown]>>
  ): Stub =>
    api === 'messages'
      ? anthropic(
          ...replies.map(calls =>
            calls.map(([name, input], index) => ({
              type: 'tool_use',
              id: `t${index}`,
              name,
              input
            }))
          )
        )
      : provider(
          ...replies.map(calls =>
            calls.map(([name, args], index) => call(`c${index}`, name, args))
          )
        )
  const interpreting = (
    api: 'chat' | 'messages',
    stub: Stub,
    said: string,
    more: Partial<InterpreterConfig> = { keepsBases: true },
    game = `On first: ${writtenTag(3)}`
  ): Interpretation =>
    new Interpretation(
      config(stub.fetch, {
        ...(api === 'messages'
          ? { api, baseUrl: 'https://api.anthropic.com/v1' }
          : {}),
        ...more
      }),
      game,
      said
    )
  const apis = ['chat', 'messages'] as const
  const older = toolsWithoutKeptBases(toolSchema(BASEBALL_GAME_RULES))
  const twoOuts: [string, unknown] = ['gameFlow', { kind: 'override', outs: 2 }]
  const setsTwo = {
    type: 'gameFlow',
    kind: 'override',
    outs: 2,
    keepBases: true
  }
  const told = (message: string): object => ({ code: 'notNow', message })
  const strike: [string, unknown] = ['pitch', { call: 'S' }]
  const aStrike = { type: 'pitch', call: 'S' }
  const playLeft = told('the play, which was not recorded')
  const undoLeft = told('the undo, so the last play still stands')
  const rosterLeft = told('the roster change, which has to be said by itself')

  it('sends an ordinary sentence exactly as for an app that cannot keep the runners, and one with a word of correction with the outs and the bases', async function () {
    const sentFor = async (
      said: string,
      api: 'chat' | 'messages',
      more: Partial<InterpreterConfig>
    ): Promise<{ url: string; body: Record<string, any> }> => {
      const stub = replying(api, [['pitch', { call: 'B' }]])
      await interpreting(api, stub, said, more).start()
      return stub.sent[0]
    }
    for (const api of apis) {
      for (const said of ordinary) {
        const plain = await sentFor(said, api, { tools: older })
        expect(
          await sentFor(said, api, { keepsBases: true }),
          `${api}: ${said}`
        ).deep.equals(plain)
        // An app that says nothing of itself is the older app.
        expect(await sentFor(said, api, {}), said).deep.equals(plain)
      }
      for (const said of [
        ...corrections,
        ...basesCorrections,
        ...correctedPlays
      ]) {
        const flow = async (
          more: Partial<InterpreterConfig>
        ): Promise<Record<string, any>> => {
          const { body } = await sentFor(said, api, more)
          return (body.tools as Array<Record<string, any>>)
            .map(tool => tool.function ?? tool)
            .find(tool => tool.name === 'gameFlow')!
        }
        const schema = (tool: Record<string, any>): string[] =>
          Object.keys((tool.input_schema ?? tool.parameters).properties)
        const offered = await flow({ keepsBases: true })
        expect(schema(offered), said).deep.equals([
          'kind',
          'runner',
          'base',
          'outs',
          'bases'
        ])
        expect(offered.description).match(/the runners stay unless/)
        const plain = await flow({})
        expect(schema(plain), said).deep.equals(['kind', 'runner', 'base'])
        expect(plain.description).not.match(/the runners stay unless/)
        expect(await sentFor(said, api, {}), said).deep.equals(
          await sentFor(said, api, { tools: older })
        )
      }
    }
  })

  it('applies a correction at once when the sentence says nothing else, and asks when it does', async function () {
    // The number each asks for, where "two" is not it.
    const asksFor = (said: string): number =>
      /\b(?:not two|two outs is wrong|aren't two|shouldn't be two)\b/i.test(
        said
      )
        ? 1
        : /\b(?:two|2)\b/i.test(said)
          ? 2
          : /(?<!\bno )\b(?:one|1)\b/i.test(said)
            ? 1
            : 0
    for (const api of apis) {
      for (const said of corrections) {
        const reads = async (outs: number): Promise<Turn> =>
          await interpreting(
            api,
            replying(api, [['gameFlow', { kind: 'override', outs }]]),
            said
          ).start()
        const asked = asksFor(said.replace(/count is \d.*/, ''))
        expect(await reads(asked), `${api}: ${said}`).deep.equals({
          kind: 'actions',
          actions: [{ ...setsTwo, outs: asked }],
          // What he says with the outs that the reply does not set is told.
          dropped: [
            ...(/\bnobody on\b|\brunners? on\b/i.test(said)
              ? [told('who is on base, which did not change')]
              : []),
            ...(/\bcount is (?:one|\d)/i.test(said)
              ? [told('the balls and strikes, which did not change')]
              : [])
          ]
        })
        // Any other number is asked about, though the sentence may have it.
        for (const outs of [0, 1, 2].filter(number => number !== asked))
          expect(await reads(outs), `${api}: ${said} ${outs}`).deep.include({
            kind: 'ask',
            question: `Set the outs to ${['zero', 'one', 'two'][outs]}, or record a play?`
          })
      }
      for (const said of correctedPlays)
        expect(
          await interpreting(api, replying(api, [twoOuts]), said).start(),
          `${api}: ${said}`
        ).deep.equals({
          kind: 'ask',
          question: 'Set the outs to two, or record a play?',
          options: [
            { label: 'Set the outs to two', actions: [setsTwo] },
            { label: 'Record the play' }
          ]
        })
    }
  })

  it('asks which one when a reply holds a play and a correction, and says what the correction changes', async function () {
    const bases = [null, writtenTag(3), null]
    const setsBases = {
      type: 'gameFlow',
      kind: 'override',
      bases: [null, 3, null]
    }
    for (const api of apis) {
      const both = interpreting(
        api,
        replying(api, [strike, twoOuts]),
        'Strike three, that should be two outs.'
      )
      expect(await both.start()).deep.equals({
        kind: 'ask',
        question: 'Set the outs to two, or record a play?',
        options: [
          { label: 'Set the outs to two', actions: [setsTwo] },
          { label: 'Record the play', actions: [aStrike] }
        ]
      })
      expect(both.asking).equals(true)
      // The play alone, with no other call to the model.
      expect(await both.answer(1)).deep.equals({
        kind: 'actions',
        actions: [aStrike],
        dropped: []
      })
      expect(both.asking).equals(false)

      const said = 'Strike three, fix the bases, Casey is on second.'
      const moved = await interpreting(
        api,
        replying(api, [['gameFlow', { kind: 'override', bases }]]),
        said
      ).start()
      expect(moved).deep.equals({
        kind: 'ask',
        question:
          'A runner on second and nobody else on base, or record a play?',
        options: [
          {
            label: 'A runner on second and nobody else on base',
            actions: [setsBases]
          },
          { label: 'Record the play' }
        ]
      })
      const all = await interpreting(
        api,
        replying(api, [['gameFlow', { kind: 'override', outs: 0, bases }]]),
        said
      ).start()
      expect(all.kind === 'ask' && all.question).equals(
        'No outs, a runner on second and nobody else on base, or record a play?'
      )
      // A play alone, whatever is said with it, is the play.
      expect(
        await interpreting(api, replying(api, [strike]), said).start()
      ).deep.equals({ kind: 'actions', actions: [aStrike], dropped: [] })
    }
  })

  it('sets the outs, or reads the sentence again for its play, by the answer', async function () {
    const said = '6 to 3, that should be two outs.'
    const play: Array<[string, unknown]> = [
      ['ballInPlay', { contact: 'swing', trajectory: 'ground_ball' }],
      ['result', { eventType: 'field_out', outBy: 'throw' }]
    ]
    for (const api of apis) {
      const set = replying(api, [twoOuts])
      const setting = interpreting(api, set, said)
      await setting.start()
      expect(await setting.answer(0)).deep.equals({
        kind: 'actions',
        actions: [setsTwo],
        dropped: []
      })
      expect(set.sent).has.length(1)
      expect(await setting.answer(0)).deep.equals({
        kind: 'error',
        message: 'No question is open'
      })

      const again = replying(api, [twoOuts], play)
      const playing = interpreting(api, again, said)
      await playing.start()
      const scored = await playing.answer(1)
      expect(
        scored.kind === 'actions' && scored.actions.map(action => action.type)
      ).deep.equals(['ballInPlay', 'result'])
      // The older app's request, byte for byte.
      const plain = replying(api, play)
      await interpreting(api, plain, said, { tools: older }).start()
      expect(again.sent[1]).deep.equals(plain.sent[0])
    }
  })

  it('never asks the same question twice, and never corrects the game after the scorer said it is a play', async function () {
    const said = 'Squeeze play, should be two outs.'
    for (const api of apis) {
      const stubborn = interpreting(
        api,
        replying(api, [twoOuts], [twoOuts]),
        said
      )
      await stubborn.start()
      expect(await stubborn.answer(1)).deep.equals({
        kind: 'error',
        message: `No play was found in "${said}"`
      })
      expect(stubborn.asking).equals(false)

      const beside = interpreting(
        api,
        replying(api, [twoOuts], [strike, twoOuts]),
        said
      )
      await beside.start()
      expect(await beside.answer(1)).deep.equals({
        kind: 'actions',
        actions: [aStrike],
        dropped: []
      })

      // Nor does an override of anything else come with the play.
      const count = interpreting(
        api,
        replying(
          api,
          [twoOuts],
          [strike, ['gameFlow', { kind: 'override', balls: 1 }]]
        ),
        said
      )
      await count.start()
      expect(await count.answer(1)).deep.equals({
        kind: 'actions',
        actions: [aStrike],
        dropped: []
      })

      // Its own question about the play is asked, and its answer settles it.
      const question = {
        about: 'play',
        question: 'Was it a strike?',
        options: [
          { label: 'Strike', actions: [{ type: 'pitch', call: 'S' }] },
          { label: 'Bunt' }
        ]
      }
      const asks = interpreting(
        api,
        replying(api, [twoOuts], [['askScorer', question]]),
        said
      )
      await asks.start()
      expect(await asks.answer(1)).deep.include({
        kind: 'ask',
        question: 'Was it a strike?'
      })
      expect(asks.asking).equals(true)
      expect(await asks.answer(0)).deep.equals({
        kind: 'actions',
        actions: [aStrike],
        dropped: []
      })
    }
  })

  const undo: [string, unknown] = ['undo', {}]
  const asked = (options: unknown[]): [string, unknown] => [
    'askScorer',
    { about: 'play', question: 'Which was it?', options }
  ]
  const setTwo = { type: 'gameFlow', kind: 'override', outs: 2 }

  it('asks about a correction the model put in an option of its own question, the only one or the one the scorer picks', async function () {
    const said = 'Strike three, that should be two outs.'
    const ours = (play?: object[]): object => ({
      kind: 'ask',
      question: 'Set the outs to two, or record a play?',
      options: [
        { label: 'Set the outs to two', actions: [setsTwo] },
        {
          label: 'Record the play',
          ...(play == null ? {} : { actions: play })
        }
      ]
    })
    const alone = { label: 'Yes', actions: [setTwo] }
    const both = { label: 'A strikeout', actions: [aStrike, setTwo] }
    const plain = { label: 'A strike', actions: [aStrike] }
    for (const api of apis) {
      expect(
        await interpreting(api, replying(api, [asked([alone])]), said).start()
      ).deep.equals(ours())

      const stub = replying(api, [asked([alone, both, plain])], [strike])
      const picks = async (index: number): Promise<Interpretation> => {
        const it = interpreting(
          api,
          replying(api, [asked([alone, both, plain])], [strike]),
          said
        )
        expect(await it.start()).deep.include({ question: 'Which was it?' })
        expect(await it.answer(index)).deep.equals(
          ours(index === 0 ? undefined : [aStrike])
        )
        return it
      }
      const played = { kind: 'actions', actions: [aStrike], dropped: [] }
      const corrected = { kind: 'actions', actions: [setsTwo], dropped: [] }
      // The answer to the question asked in its place settles it.
      expect(await (await picks(0)).answer(0)).deep.equals(corrected)
      expect(await (await picks(1)).answer(0)).deep.equals({
        ...corrected,
        dropped: [playLeft]
      })
      expect(await (await picks(1)).answer(1)).deep.equals(played)
      const read = await picks(0)
      expect(await read.answer(1)).deep.equals(played)
      expect(read.asking).equals(false)

      // An option without a correction is applied, as is one with a
      // correction when the sentence says nothing else.
      const third = interpreting(api, stub, said)
      await third.start()
      expect(await third.answer(2)).deep.equals(played)
      const only = interpreting(
        api,
        replying(api, [asked([alone, plain])]),
        "That's two outs, fix it."
      )
      await only.start()
      expect(await only.answer(0)).deep.equals(corrected)

      // An older app gets what the option holds.
      const older = interpreting(
        api,
        replying(api, [asked([alone, plain])]),
        said,
        {}
      )
      await older.start()
      expect(await older.answer(0)).deep.equals(corrected)
    }
  })

  const setsBases = (bases: unknown, outs?: number): [string, unknown] => [
    'gameFlow',
    { kind: 'override', bases, ...(outs == null ? {} : { outs }) }
  ]
  const nothingSet =
    'Nothing usable came back: An override that sets nothing was ignored'

  const unsaidRunners = told(
    'a change of who is on base that the words did not ask for'
  )

  it('keeps the runners when the sentence says nothing of them, whatever bases the model sent', async function () {
    const lists = [
      [null, null, null],
      [],
      ['', '', ''],
      [null, writtenTag(3), null],
      ['', writtenTag(3), null],
      ''
    ]
    const silent = [
      "That's two outs, fix it.",
      "Hold on, that's wrong, two outs.",
      'No, there are two outs.',
      'It should be two outs for the home team.'
    ]
    for (const api of apis)
      for (const bases of lists) {
        // He is told when the list held a player.
        const dropped = JSON.stringify(bases).includes(writtenTag(3))
          ? [unsaidRunners]
          : []
        for (const said of silent)
          expect(
            await interpreting(
              api,
              replying(api, [setsBases(bases, 2)]),
              said
            ).start(),
            `${said} ${JSON.stringify(bases)}`
          ).deep.equals({ kind: 'actions', actions: [setsTwo], dropped })
        // Asked about, the option holds and names the outs alone.
        for (const said of [
          'The scoreboard is wrong, two outs.',
          'Strike three, that should be two outs.'
        ]) {
          const it = interpreting(
            api,
            replying(api, [setsBases(bases, 2)]),
            said
          )
          expect(
            await it.start(),
            `${said} ${JSON.stringify(bases)}`
          ).deep.equals({
            kind: 'ask',
            question: 'Set the outs to two, or record a play?',
            options: [
              { label: 'Set the outs to two', actions: [setsTwo] },
              { label: 'Record the play' }
            ]
          })
          expect(await it.answer(0)).deep.equals({
            kind: 'actions',
            actions: [setsTwo],
            dropped
          })
        }
        // With the bases left out it sets nothing.
        expect(
          await interpreting(
            api,
            replying(api, [setsBases(bases)]),
            silent[0]
          ).start()
        ).deep.equals({
          kind: 'error',
          message:
            dropped.length === 0
              ? nothingSet
              : 'Nothing usable came back: a change of who is on base that the words did not ask for'
        })
      }
  })

  it('asks before it changes the bases on any hint of a base or a runner', async function () {
    const hinted = [
      'Fix it, Casey is at 2nd, two outs.',
      'Fix it, Casey is on 3rd, two outs.',
      'Casey should be on instead of Evan, two outs.',
      'Casey should be on not Evan, two outs.',
      "That's wrong, Casey is on for Evan, two outs.",
      'Only Casey should be on right now, two outs.',
      'Fix it, Casey is still on there, two outs.',
      'Fix it, two outs, first bag is empty.',
      'Fix it, two outs, no runners.',
      "On second thought, that's wrong, two outs on the board.",
      "That's the second out, wait a second, two outs, fix it.",
      'Wait a second, that should be two outs.'
    ]
    const { keepBases: _keep, ...sets } = setsTwo
    for (const api of apis)
      for (const said of hinted)
        for (const [bases, read, label] of [
          [
            [null, writtenTag(3), null],
            [null, 3, null],
            'Two outs, a runner on second and nobody else on base'
          ],
          [[null, null, null], [null, null, null], 'Two outs and bases empty']
        ] as const)
          expect(
            await interpreting(
              api,
              replying(api, [setsBases(bases, 2)]),
              said
            ).start(),
            said
          ).deep.equals({
            kind: 'ask',
            question: `${label}, or record a play?`,
            options: [
              { label, actions: [{ ...sets, bases: read }] },
              { label: 'Record the play' }
            ]
          })
    // With the bases alone too, and only an out count said.
    for (const said of [
      'Casey should be on instead of Evan.',
      'Fix it, that was the second out.'
    ])
      expect(
        await interpreting(
          'chat',
          replying('chat', [setsBases([null, null, null])]),
          said
        ).start(),
        said
      ).deep.include({ question: 'Bases empty, or record a play?' })
  })

  const half: [string, unknown] = ['gameFlow', { kind: 'endHalf' }]
  const placed: [string, unknown] = [
    'gameFlow',
    { kind: 'placeRunner', runner: writtenTag(3), base: '2B' }
  ]

  it('asks when a correction comes with anything more, naming all of it, and tells him what his answer left', async function () {
    const said = "That's two outs, fix it."
    const out: [string, unknown] = ['result', { eventType: 'field_out' }]
    const runs: [string, unknown] = ['addPlayer', { name: 'Babe Ruth' }]
    const more = {
      keepsBases: true,
      rosterTools: rosterToolSchema(BASEBALL_GAME_RULES)
    }
    const anOut = { type: 'result', eventType: 'field_out' }
    const theHalf = told('the end of the half')
    const set = 'Set the outs to two'
    const record = 'Record the play'
    for (const api of apis) {
      const asks = async (
        calls: Array<[string, unknown]>
      ): Promise<{
        it: Interpretation
        labels: string[]
        question: string
      }> => {
        const it = interpreting(api, replying(api, calls), said, more)
        const turn = await it.start()
        if (turn.kind !== 'ask') throw new Error(JSON.stringify(turn))
        const labels = turn.options.map(option => option.label)
        return { it, labels, question: turn.question }
      }
      const answers = async (
        calls: Array<[string, unknown]>,
        index: number
      ): Promise<Turn> => await (await asks(calls)).it.answer(index)
      for (const [calls, label, first, played] of [
        [[strike], set, [playLeft], [aStrike]],
        [[out], set, [playLeft], [anOut]],
        [[strike, out], set, [playLeft], [aStrike, anOut]],
        [[half], `${set} and end the half`, [], undefined],
        [[placed], `${set} and put a runner on second`, [], undefined],
        [[strike, half], `${set} and end the half`, [playLeft], [aStrike]]
      ] as Array<
        [Array<[string, unknown]>, string, object[], object[] | undefined]
      >)
        for (const sent of [
          [...calls, twoOuts],
          [twoOuts, ...calls]
        ]) {
          const name = JSON.stringify(sent)
          const { it, labels, question } = await asks(sent)
          expect(question, name).equals(`${label}, or record a play?`)
          expect(labels, name).deep.equals([label, record])
          expect(await it.answer(0), name).deep.include({ dropped: first })
          if (played != null)
            expect(await answers(sent, 1), name).deep.include({
              actions: played,
              dropped: calls.includes(half) ? [theHalf] : []
            })
        }
      // A roster change is an answer of its own: the app takes one by itself.
      const change = await asks([twoOuts, strike, runs])
      expect(change.question).equals(
        'Set the outs to two, record a play, or change the roster?'
      )
      const changed = await change.it.answer(2)
      expect(changed).deep.include({ actions: [], dropped: [playLeft] })
      expect(changed.kind === 'actions' && changed.roster).has.length(1)

      // Without the correction, it is asked whether he meant it at all.
      const stays = 'Leave the game as it is'
      for (const [calls, label, left] of [
        [[strike], record, [playLeft]],
        [[half], 'End the half', [theHalf]],
        [
          [placed],
          'Put a runner on second',
          [told('the runner placed on base')]
        ],
        [[strike, half], `${record} and end the half`, [playLeft, theHalf]],
        [[strike, runs], record, [playLeft, rosterLeft]]
      ] as Array<[Array<[string, unknown]>, string, object[]]>) {
        const { it, labels } = await asks(calls)
        expect(labels[0]).equals(label)
        expect(labels.at(-1)).equals(stays)
        expect(await it.answer(labels.length - 1)).deep.equals({
          kind: 'actions',
          actions: [],
          dropped: left
        })
      }
      const alone = await asks([strike])
      expect(alone.question).equals(
        'Record a play, or leave the game as it is?'
      )
      expect(await alone.it.answer(2)).deep.equals({
        kind: 'error',
        message: 'There is no option 2'
      })
      expect(await alone.it.answer(0)).deep.equals({
        kind: 'actions',
        actions: [aStrike],
        dropped: []
      })
      // The roster screen asks about a roster change by itself.
      expect(
        await interpreting(api, replying(api, [runs]), said, more).start()
      ).deep.include({ kind: 'actions', actions: [], dropped: [] })
      // A sentence that is not offered a correction is read as it was.
      expect(
        await interpreting(api, replying(api, [strike]), 'Two outs.').start()
      ).deep.include({ actions: [aStrike] })
    }
  })

  it('asks about a play said after the bases, and records it when it came alone', async function () {
    const said = 'Fix the bases, Casey on second, Single.'
    const single: [string, unknown] = ['result', { eventType: 'single' }]
    const aSingle = { type: 'result', eventType: 'single' }
    const bases = [null, writtenTag(3), null]
    for (const api of apis) {
      const it = interpreting(
        api,
        replying(api, [setsBases(bases), single]),
        said
      )
      expect(await it.start()).deep.include({
        question:
          'A runner on second and nobody else on base, or record a play?'
      })
      expect(await it.answer(1)).deep.include({
        actions: [aSingle],
        dropped: []
      })
      const alone = interpreting(api, replying(api, [single]), said)
      expect(await alone.start()).deep.include({
        actions: [aSingle],
        dropped: []
      })
    }
  })

  it('asks before it sets what a plain correction does not say', async function () {
    const bases = [null, writtenTag(3), null]
    for (const api of apis)
      for (const [said, fields, label] of [
        [
          'Fix the bases, Casey on second.',
          { bases, outs: 1 },
          'One out, a runner on second and nobody else on base'
        ],
        ["That's two outs, fix it.", { outs: 1 }, 'Set the outs to one'],
        [
          "That's two outs, fix it.",
          { outs: 2, inning: 4 },
          'Set the outs to two and change the inning'
        ]
      ] as const)
        expect(
          await interpreting(
            api,
            replying(api, [['gameFlow', { kind: 'override', ...fields }]]),
            said
          ).start(),
          label
        ).deep.include({ question: `${label}, or record a play?` })
  })

  // Who is on base in a game with names: Casey, Evan or Alex.
  const CASEY = 3
  const EVAN = 5
  const ALEX = 1
  const named: Record<number, string> = {
    [ALEX]: 'Alex Rodriguez #13',
    [CASEY]: 'Casey Stengel #37',
    [EVAN]: 'Evan Longoria #3'
  }
  const gameOn = (...ids: Array<number | null>): string => {
    const on = [0, 1, 2].map(base => {
      const id = ids[base]
      return id == null ? 'nobody' : `${named[id]} ${writtenTag(id)}`
    })
    return [
      `On first: ${on[0]}. On second: ${on[1]}. On third: ${on[2]}.`,
      'ROSTERS',
      ...Object.entries(named).map(
        ([id, name]) => `  ${name} ${writtenTag(Number(id))} — bench`
      )
    ].join('\n')
  }
  const tags = (...ids: Array<number | null>): Array<string | null> =>
    ids.map(id => (id == null ? null : writtenTag(id)))

  it('always asks about a change of who is on base, and shows who will be on each base', async function () {
    // Said, who is on now, the list sent, the outs sent, and what is asked.
    const cases: Array<
      [
        string,
        Array<number | null>,
        Array<number | null>,
        number | undefined,
        string
      ]
    > = [
      // Evan, on first, would come off: the question shows it.
      [
        'Fix the bases, Casey on second.',
        [EVAN, null, null],
        [null, CASEY, null],
        undefined,
        'Casey Stengel on second and nobody else on base'
      ],
      [
        'Fix the bases, take the runner off first.',
        [CASEY, null, EVAN],
        [null, null, null],
        undefined,
        'Bases empty'
      ],
      [
        'Fix the bases, clear the bases, move Casey to third.',
        [CASEY, EVAN, null],
        [],
        undefined,
        'Bases empty'
      ],
      [
        'Fix the bases, nobody on but Casey at second.',
        [CASEY, EVAN, null],
        [null, null, null],
        undefined,
        'Bases empty'
      ],
      [
        'Fix the bases, Evan on third, first is empty.',
        [CASEY, EVAN, null],
        [CASEY, null, EVAN],
        undefined,
        'Casey Stengel on first, Evan Longoria on third and nobody else on base'
      ],
      // The bases alone in the reply to a sentence with a play.
      ...[
        'Fix the bases, Casey on second, Single.',
        'Fix the bases, Casey on second, Error at third.',
        'Fix the bases, Casey Out at second.'
      ].map((said): (typeof cases)[number] => [
        said,
        [null, EVAN, CASEY],
        [null, CASEY, null],
        undefined,
        'Casey Stengel on second and nobody else on base'
      ]),
      // However plain the sentence.
      [
        'Nobody on, two outs, fix it.',
        [CASEY, EVAN, null],
        [null, null, null],
        2,
        'Two outs and bases empty'
      ],
      [
        'Fix it, one out, runner on second only.',
        [CASEY, EVAN, null],
        [null, EVAN, null],
        1,
        'One out, Evan Longoria on second and nobody else on base'
      ],
      [
        "Fix it, nobody's out, bases loaded.",
        [CASEY, EVAN, null],
        [ALEX, CASEY, EVAN],
        0,
        'No outs, Alex Rodriguez on first, Casey Stengel on second and Evan Longoria on third'
      ],
      // The same player twice is shown so, not refused unseen.
      [
        'Fix the bases, Casey on second.',
        [CASEY, null, null],
        [CASEY, CASEY, null],
        undefined,
        'Casey Stengel on first, Casey Stengel on second and nobody else on base'
      ]
    ]
    for (const api of apis) {
      for (const [said, now, list, outs, label] of cases) {
        const it = interpreting(
          api,
          replying(api, [setsBases(tags(...list), outs)]),
          said,
          undefined,
          gameOn(...now)
        )
        const sets = {
          type: 'gameFlow',
          kind: 'override',
          ...(outs == null ? {} : { outs }),
          bases: list
        }
        expect(await it.start(), said).deep.equals({
          kind: 'ask',
          question: `${label}, or record a play?`,
          options: [{ label, actions: [sets] }, { label: 'Record the play' }]
        })
        expect(await it.answer(0), said).deep.equals({
          kind: 'actions',
          actions: [sets],
          dropped: []
        })
      }
      for (const said of basesCorrections) {
        const list = said.includes('off first')
          ? [null, EVAN, null]
          : [null, null, EVAN]
        expect(
          await interpreting(
            api,
            replying(api, [setsBases(tags(...list))]),
            said,
            undefined,
            gameOn(CASEY, EVAN)
          ).start(),
          said
        ).deep.include({ kind: 'ask' })
      }
    }
  })

  it('does not ask about a list that is who is on base now, and leaves the runners', async function () {
    const on = tags(CASEY, EVAN, null)
    const single: [string, unknown] = ['result', { eventType: 'single' }]
    const already = told('a change of who is on base, which is already so')
    const outsAlone = {
      kind: 'actions',
      actions: [setsTwo],
      dropped: [told('who is on base, which did not change')]
    }
    for (const api of apis) {
      const reads = async (
        said: string,
        calls: Array<[string, unknown]>,
        game = gameOn(CASEY, EVAN)
      ): Promise<Turn> =>
        await interpreting(
          api,
          replying(api, calls),
          said,
          undefined,
          game
        ).start()
      // The outs beside it are applied, and he is told of the bases.
      expect(
        await reads('Fix it, two outs, runners on first and second.', [
          setsBases(on, 2)
        ])
      ).deep.equals(outsAlone)
      // Also when it is not who he said is on.
      for (const said of [
        "That's two outs, runner on second only, fix it.",
        "That's two outs, nobody on, fix it."
      ])
        expect(await reads(said, [setsBases(on, 2)]), said).deep.equals(
          outsAlone
        )
      expect(
        await reads(
          'Fix it, two outs and nobody on.',
          [setsBases([], 2)],
          gameOn()
        )
      ).deep.equals(outsAlone)
      // Asked about for another reason, it is not in the question.
      expect(
        await reads('Fix the bases, Casey on first, strike three, two outs.', [
          setsBases(on, 2)
        ])
      ).deep.include({ question: 'Set the outs to two, or record a play?' })
      // Alone it does nothing, and he is told why.
      expect(
        await reads('Fix the bases, Casey on first, Evan on second.', [
          setsBases(on)
        ])
      ).deep.equals({ kind: 'actions', actions: [], dropped: [already] })
      // Beside a play or the end of the half it may be a change, so he is
      // asked: the play may have moved them.
      const steal: [string, unknown] = [
        'baseRunning',
        { kind: 'steal', runner: writtenTag(CASEY), to: '2B' }
      ]
      const first = 'Casey Stengel on first and nobody else on base'
      for (const calls of [
        [steal, setsBases(tags(CASEY, null, null))],
        [setsBases(tags(CASEY, null, null)), steal]
      ])
        expect(
          await reads(
            'Casey steals second, fix the bases, Casey should be on first.',
            calls,
            gameOn(CASEY)
          )
        ).deep.include({ question: `${first}, or record a play?` })
      expect(
        await reads('Fix the bases, Casey on first, Single.', [
          setsBases(on),
          single
        ])
      ).deep.include({ kind: 'ask' })
      expect(
        await reads('Fix the bases, Casey on first, Evan on second.', [
          setsBases(on),
          half
        ])
      ).deep.include({
        question:
          'Casey Stengel on first, Evan Longoria on second, nobody else on base and end the half, or record a play?'
      })
      // The same players on each other's bases is a change.
      expect(
        await reads('Fix the bases, Evan on first, Casey on second.', [
          setsBases(tags(EVAN, CASEY, null))
        ])
      ).deep.include({
        question:
          'Evan Longoria on first, Casey Stengel on second and nobody else on base, or record a play?'
      })
      // After an undo it may be one.
      expect(
        await reads('Undo that, fix the bases, Casey on first.', [
          undo,
          setsBases(on)
        ])
      ).deep.include({
        question:
          'Undo the last play, Casey Stengel on first, Evan Longoria on second and nobody else on base, or undo it and record a play?'
      })
    }
  })

  it('asks about a runner placed for a sentence that may correct the game, by itself', async function () {
    const said = 'Fix the bases, Casey on second.'
    const casey: [string, unknown] = [
      'gameFlow',
      { kind: 'placeRunner', runner: writtenTag(CASEY), base: '2B' }
    ]
    for (const api of apis) {
      const placing = interpreting(
        api,
        replying(api, [casey]),
        said,
        undefined,
        gameOn(EVAN)
      )
      expect(await placing.start()).deep.include({
        question: 'Put Casey Stengel on second, or leave the game as it is?'
      })
      expect(await placing.answer(1)).deep.equals({
        kind: 'actions',
        actions: [],
        dropped: [told('the runner placed on base')]
      })
      // With no word of correction it is placed, as it was.
      expect(
        await interpreting(
          api,
          replying(api, [casey]),
          'Casey starts on second.',
          undefined,
          gameOn(EVAN)
        ).start()
      ).deep.include({ kind: 'actions', dropped: [] })
    }
  })

  it('sets the outs at once only to the number the sentence asks for', async function () {
    // The number each asks for; with none, any reply is asked about.
    const cases: Array<[string, number | undefined]> = [
      ['The outs are wrong, it should only be one, not two.', 1],
      ['It should only be one out, not two.', 1],
      ['Change the outs from one to two.', 2],
      ['Change the outs from two to one.', 1],
      ['Fix it, not two outs, only one.', 1],
      ['That is wrong, it is not supposed to be two outs, it is one.', 1],
      ["That's wrong, one out, count is two and two.", 1],
      ['Fix it, one out, two runners on first and second.', 1],
      ['I missed one, it should be two outs.', 2],
      ["That's not two outs, fix it.", undefined],
      ['Two outs is wrong.', undefined],
      ['Fix it, one out, two outs.', undefined]
    ]
    for (const api of apis)
      for (const [said, wanted] of cases)
        for (const outs of [0, 1, 2])
          expect(
            (
              await interpreting(
                api,
                replying(api, [['gameFlow', { kind: 'override', outs }]]),
                said
              ).start()
            ).kind,
            `${said} ${outs}`
          ).equals(outs === wanted ? 'actions' : 'ask')
  })

  it('tells him of what he said that the correction does not set', async function () {
    const bases = [null, writtenTag(3), null]
    for (const api of apis)
      for (const [fields, message] of [
        [{ bases }, 'the outs, which did not change'],
        [{ outs: 2 }, 'who is on base, which did not change']
      ] as const) {
        const it = interpreting(
          api,
          replying(api, [['gameFlow', { kind: 'override', ...fields }]]),
          'Fix the bases, Casey on second, two outs.'
        )
        expect(await it.start()).deep.include({ kind: 'ask' })
        expect(await it.answer(0)).deep.include({
          kind: 'actions',
          dropped: [told(message)]
        })
      }
  })

  it('takes a play the scorer picked himself as said', async function () {
    const options = [
      { label: 'A strikeout', actions: [aStrike, setTwo] },
      { label: 'A strike', actions: [aStrike] }
    ]
    const said = "That's two outs, fix it."
    for (const api of apis) {
      const picks = async (index: number): Promise<Turn> => {
        const it = interpreting(api, replying(api, [asked(options)]), said)
        await it.start()
        return await it.answer(index)
      }
      expect(await picks(0)).deep.include({
        question: 'Set the outs to two, or record a play?'
      })
      expect(await picks(1)).deep.include({ actions: [aStrike] })
      // An only option is not picked by anyone.
      expect(
        await interpreting(
          api,
          replying(api, [asked([options[0]])]),
          said
        ).start()
      ).deep.include({
        question: 'Set the outs to two, or record a play?'
      })
    }
  })

  it('sets or clears the bases when the sentence speaks of them, and reads a list of blanks as left out', async function () {
    const blanks = ['', ' ', '']
    for (const api of apis) {
      const read = async (said: string, bases: unknown): Promise<unknown> => {
        const turn = await interpreting(
          api,
          replying(api, [setsBases(bases, 2)]),
          said
        ).start()
        const actions =
          turn.kind === 'actions'
            ? turn.actions
            : turn.kind === 'ask'
              ? turn.options[0].actions
              : undefined
        return actions?.[0]
      }
      const { keepBases: _keep, ...sets } = setsTwo
      for (const said of [
        'Nobody on, two outs, fix it.',
        'Fix it, clear the bases, two outs.',
        'Fix the bases, two outs.',
        'Fix it, Casey is at second, two outs.',
        'Fix it, first and third are wrong, two outs.',
        'Casey should be on, two outs.'
      ]) {
        for (const bases of [[null, null, null], []])
          expect(await read(said, bases), said).deep.equals({ ...sets, bases })
        expect(await read(said, blanks), said).deep.equals(setsTwo)
        // A blank beside a runner is an empty base, in its place.
        expect(await read(said, ['', writtenTag(3), ' ']), said).deep.equals({
          ...sets,
          bases: [null, 3, null]
        })
      }
    }
  })

  it('leaves unsaid bases out of an option of the model’s own question too', async function () {
    const inOption = (more: object): object => ({
      label: 'Yes',
      actions: [{ type: 'gameFlow', kind: 'override', ...more }]
    })
    const other = { label: 'A strike', actions: [aStrike] }
    const said = "That's two outs, fix it."
    for (const api of apis)
      for (const bases of [[null, null, null], ['', '', ''], []]) {
        const it = interpreting(
          api,
          replying(api, [asked([inOption({ outs: 2, bases }), other])]),
          said
        )
        expect(await it.start()).deep.include({
          options: [{ label: 'Yes', actions: [setsTwo] }, other]
        })
        expect(await it.answer(0)).deep.equals({
          kind: 'actions',
          actions: [setsTwo],
          dropped: []
        })
        // One that then sets nothing keeps its label alone.
        expect(
          await interpreting(
            api,
            replying(api, [asked([inOption({ bases }), other])]),
            said
          ).start()
        ).deep.include({ options: [{ label: 'Yes' }, other] })
      }
    // A player left out of an option is told when it is picked.
    const bases = [writtenTag(3), null, null]
    for (const api of apis) {
      const it = interpreting(
        api,
        replying(api, [asked([inOption({ outs: 2, bases }), other])]),
        said
      )
      await it.start()
      expect(await it.answer(0)).deep.equals({
        kind: 'actions',
        actions: [setsTwo],
        dropped: [unsaidRunners]
      })
    }
  })

  it('leaves an older app the bases as the model sent them', async function () {
    const said = "That's two outs, fix it."
    const { keepBases: _keep, ...sets } = setsTwo
    for (const api of apis) {
      const older = async (bases: unknown): Promise<unknown> =>
        await interpreting(
          api,
          replying(api, [setsBases(bases, 2)]),
          said,
          {}
        ).start()
      for (const bases of [[null, null, null], []])
        expect(await older(bases)).deep.equals({
          kind: 'actions',
          actions: [{ ...sets, bases }],
          dropped: []
        })
      expect(await older(['', '', ''])).deep.include({ kind: 'error' })
    }
  })

  it('tells the scorer what the play leaves out, sent with it or read again', async function () {
    const said = 'Strike three, that should be two outs.'
    const flow = (fields: object): [string, unknown] => ['gameFlow', fields]
    const half = flow({ kind: 'endHalf' })
    const placed = flow({
      kind: 'placeRunner',
      runner: writtenTag(3),
      base: '2B'
    })
    const theHalf = told('the end of the half')
    const theRunner = told('the runner placed on base')
    const over = told('the end of the game')
    for (const api of apis) {
      const answered = async (
        index: number,
        ...replies: Array<Array<[string, unknown]>>
      ): Promise<unknown> => {
        const it = interpreting(api, replying(api, ...replies), said)
        expect((await it.start()).kind).equals('ask')
        return await it.answer(index)
      }
      const played = (...dropped: object[]): object => ({
        kind: 'actions',
        actions: [aStrike],
        dropped
      })
      // The play came with the correction.
      expect(await answered(1, [strike, twoOuts, half])).deep.equals(
        played(theHalf)
      )
      expect(
        await answered(1, [strike, twoOuts, placed, flow({ kind: 'endGame' })])
      ).deep.equals(played(theRunner, over))
      // It was read again, with the same call, another or none.
      expect(await answered(1, [twoOuts, half], [strike, half])).deep.equals(
        played(theHalf)
      )
      expect(await answered(1, [twoOuts, half], [strike, placed])).deep.equals(
        played(theHalf, theRunner)
      )
      expect(await answered(1, [twoOuts, half], [strike])).deep.equals(
        played(theHalf)
      )
      // The correction picked holds them, and not the play.
      expect(await answered(0, [strike, twoOuts, half])).deep.include({
        dropped: [playLeft]
      })
    }
  })

  it('keeps an undo beside a correction only when the sentence asks for one, and names it in the question', async function () {
    for (const api of apis) {
      // "Wrong" is said of the outs, so the undo is an answer of its own.
      const wrong = 'The scoreboard is wrong, two outs.'
      const both = { kind: 'actions', dropped: [], undo: true }
      for (const said of [
        "That's wrong, it's two outs.",
        'The outs are wrong, it should be two.',
        wrong
      ]) {
        const picks = async (
          index: number,
          question: string,
          ...calls: Array<[string, unknown]>
        ): Promise<Turn> => {
          const it = interpreting(api, replying(api, calls), said)
          expect(await it.start(), said).deep.include({ question })
          return await it.answer(index)
        }
        const either =
          'Set the outs to two, record a play, or undo the last play?'
        expect(await picks(0, either, undo, twoOuts)).deep.equals({
          kind: 'actions',
          actions: [setsTwo],
          dropped: [undoLeft]
        })
        expect(await picks(2, either, undo, twoOuts)).deep.equals({
          ...both,
          actions: []
        })
        // With a play in its place, it can be taken with it or without.
        const three =
          'Set the outs to two, record a play, or undo the last play and record the play?'
        expect(await picks(0, three, undo, strike, twoOuts)).deep.equals({
          kind: 'actions',
          actions: [setsTwo],
          dropped: [undoLeft, playLeft]
        })
        expect(await picks(1, three, undo, strike, twoOuts)).deep.equals({
          kind: 'actions',
          actions: [aStrike],
          dropped: [undoLeft]
        })
        expect(await picks(2, three, undo, strike, twoOuts)).deep.equals({
          ...both,
          actions: [aStrike]
        })
      }

      // Without a correction, the undo and what replaces the play it takes
      // back are one answer, whether or not a word of the sentence undoes.
      for (const said of [
        "That's wrong, it's two outs.",
        "That's two outs, fix it."
      ]) {
        const calls = [undo, strike]
        const it = interpreting(api, replying(api, calls), said)
        expect(await it.start(), said).deep.include({
          question:
            'Undo the last play and record a play, or leave the game as it is?'
        })
        expect(await it.answer(0), said).deep.equals({
          ...both,
          actions: [aStrike]
        })
        const leaves = interpreting(api, replying(api, calls), said)
        await leaves.start()
        expect(await leaves.answer(1), said).deep.equals({
          kind: 'actions',
          actions: [],
          dropped: [undoLeft, playLeft]
        })
      }
      expect(
        await interpreting(
          api,
          replying(api, [undo]),
          "That's wrong, nobody's out."
        ).start()
      ).deep.include({
        question: 'Undo the last play, or leave the game as it is?'
      })

      const opens = interpreting(
        api,
        replying(api, [undo, strike, twoOuts]),
        'Undo that, strike three, there should be two outs.'
      )
      expect(await opens.start()).deep.equals({
        kind: 'ask',
        question:
          'Undo the last play and set the outs to two, or undo it and record a play?',
        options: [
          {
            label: 'Undo the last play and set the outs to two',
            actions: [setsTwo]
          },
          { label: 'Undo it and record the play', actions: [aStrike] }
        ]
      })
      expect(await opens.answer(1)).deep.equals({
        kind: 'actions',
        actions: [aStrike],
        dropped: [],
        undo: true
      })

      // Anywhere in the sentence, in words that can mean nothing else.
      for (const said of [
        'No, undo that, there should be two outs.',
        'Wait, scratch that, should be two outs.',
        'That should be two outs, take that back.',
        'No, strike that, there should be two outs.',
        'Fix the bases, take that back, two outs.'
      ]) {
        const it = interpreting(api, replying(api, [undo, twoOuts]), said)
        expect(await it.start(), said).deep.include({
          question:
            'Undo the last play and set the outs to two, or undo it and record a play?'
        })
        expect(await it.answer(0), said).deep.equals({
          kind: 'actions',
          actions: [setsTwo],
          // The undo may change who is on base, so only that it is not set.
          dropped: said.includes('bases')
            ? [told('who is on base, not set')]
            : [],
          undo: true
        })
      }
      // Asked for and not called, he is told that nothing was taken back.
      const missed = interpreting(
        api,
        replying(api, [twoOuts]),
        'No, undo that, there should be two outs.'
      )
      expect(await missed.start()).deep.include({
        question: 'Set the outs to two, or record a play?'
      })
      expect(await missed.answer(0)).deep.equals({
        kind: 'actions',
        actions: [setsTwo],
        dropped: [undoLeft]
      })
      // A scratch hit is a play, and a strike is one too.
      for (const said of [
        'Scratch hit, that should be two outs.',
        'Scratch single, correction, should be two outs.',
        'Strike that should be two outs.'
      ]) {
        const it = interpreting(api, replying(api, [undo, twoOuts]), said)
        expect((await it.start()).kind, said).equals('ask')
        expect(await it.answer(0), said).deep.equals({
          kind: 'actions',
          actions: [setsTwo],
          dropped: [undoLeft]
        })
      }

      // An undo with no correction is asked about, unless he said it.
      expect(
        await interpreting(api, replying(api, [undo]), wrong).start()
      ).deep.include({
        question: 'Undo the last play, or leave the game as it is?'
      })
      expect(
        await interpreting(
          api,
          replying(api, [undo]),
          'No, undo that, there should be two outs.'
        ).start()
      ).deep.equals({ kind: 'actions', actions: [], dropped: [], undo: true })
      // So is an older app's.
      expect(
        await interpreting(
          api,
          replying(api, [undo, twoOuts]),
          wrong,
          {}
        ).start()
      ).deep.equals({
        kind: 'actions',
        actions: [setsTwo],
        dropped: [],
        undo: true
      })
    }
  })

  it('never takes back the last play for "Record the play", unless the sentence asks for it', async function () {
    const recorded = async (
      api: 'chat' | 'messages',
      said: string,
      second: Array<[string, unknown]>
    ): Promise<unknown> => {
      const it = interpreting(api, replying(api, [twoOuts], second), said)
      expect((await it.start()).kind, said).equals('ask')
      return await it.answer(1)
    }
    const wrong = 'The scoreboard is wrong, two outs.'
    for (const api of apis) {
      expect(await recorded(api, wrong, [undo])).deep.equals({
        kind: 'error',
        message: `No play was found in "${wrong}"`
      })
      expect(await recorded(api, wrong, [undo, strike])).deep.equals({
        kind: 'actions',
        actions: [aStrike],
        dropped: [undoLeft]
      })
      for (const said of [
        'Scratch that, he is out, should be two outs.',
        'No, undo that, strike three, should be two outs.'
      ])
        expect(await recorded(api, said, [undo, strike]), said).deep.equals({
          kind: 'actions',
          actions: [aStrike],
          dropped: [],
          undo: true
        })

      // The undo the question named is taken, whatever the second reading has.
      const said = 'No, undo that, strike three, should be two outs.'
      const named = async (second: Array<[string, unknown]>): Promise<Turn> => {
        const it = interpreting(
          api,
          replying(api, [undo, twoOuts], second),
          said
        )
        expect((await it.start()).kind).equals('ask')
        return await it.answer(1)
      }
      expect(await named([strike])).deep.equals({
        kind: 'actions',
        actions: [aStrike],
        dropped: [],
        undo: true
      })
      expect(await named([undo])).deep.equals({
        kind: 'actions',
        actions: [],
        dropped: [told('the play, not found')],
        undo: true
      })
      // One the second reading does not call either is told.
      expect(await recorded(api, said, [strike])).deep.equals({
        kind: 'actions',
        actions: [aStrike],
        dropped: [undoLeft]
      })
    }
  })

  it('puts all that says how the game stands in the correction, names it, and reads the sentence again when no play is left', async function () {
    const said = 'Strike three, that should be two outs.'
    const flow = (fields: object): [string, unknown] => ['gameFlow', fields]
    const labelled = async (
      api: 'chat' | 'messages',
      ...more: Array<[string, unknown]>
    ): Promise<{ label: string; count: number; play: unknown }> => {
      const turn = await interpreting(
        api,
        replying(api, [twoOuts, ...more]),
        said
      ).start()
      if (turn.kind !== 'ask') throw new Error(turn.kind)
      const [correction, play] = turn.options
      return {
        label: correction.label,
        count: correction.actions?.length ?? 0,
        play: play.actions
      }
    }
    for (const api of apis) {
      for (const [fields, label] of [
        [{ kind: 'override', balls: 1 }, 'change the count'],
        [{ kind: 'override', homeScore: 1 }, 'change the score'],
        [{ kind: 'override', top: false }, 'change the inning'],
        [{ kind: 'override', batter: writtenTag(3) }, 'change the batter'],
        [{ kind: 'override', clearPitcher: true }, 'change the pitcher'],
        [
          { kind: 'placeRunner', runner: writtenTag(3), base: '2B' },
          'put a runner on second'
        ],
        [{ kind: 'endHalf' }, 'end the half'],
        [{ kind: 'endGame' }, 'end the game']
      ] as const) {
        expect(await labelled(api, flow(fields)), label).deep.equals({
          label: `Set the outs to two and ${label}`,
          count: 2,
          play: undefined
        })
        expect(await labelled(api, flow(fields), strike)).deep.include({
          play: [aStrike]
        })
      }
      expect(
        await labelled(
          api,
          flow({ kind: 'override', strikes: 1 }),
          flow({ kind: 'endHalf' })
        )
      ).deep.include({
        label: 'Set the outs to two, change the count and end the half',
        count: 3
      })

      // The half ends after its outs are set, however they were sent.
      const ended = await interpreting(
        api,
        replying(api, [half, twoOuts]),
        said
      ).start()
      expect(
        ended.kind === 'ask' &&
          ended.options[0].actions?.map(
            action => action.type === 'gameFlow' && action.kind
          )
      ).deep.equals(['override', 'endHalf'])

      // An override of anything else is asked about too.
      const count = interpreting(
        api,
        replying(api, [flow({ kind: 'override', balls: 1 })], [strike]),
        said
      )
      expect(await count.start()).deep.include({
        question: 'Change the count, or record a play?'
      })
      expect(await count.answer(1)).deep.equals({
        kind: 'actions',
        actions: [aStrike],
        dropped: []
      })

      // The second reading's play alone, the scorer told what is not in it.
      const again = interpreting(
        api,
        replying(api, [twoOuts], [strike, flow({ kind: 'endHalf' }), twoOuts]),
        said
      )
      await again.start()
      expect(await again.answer(1)).deep.equals({
        kind: 'actions',
        actions: [aStrike],
        dropped: [{ code: 'notNow', message: 'the end of the half' }]
      })

      // A runner placed or a half ended beside a play is asked about too.
      for (const [call, does] of [
        [
          flow({ kind: 'placeRunner', runner: writtenTag(3), base: '2B' }),
          'put a runner on second'
        ],
        [half, 'end the half']
      ] as const)
        expect(
          await interpreting(api, replying(api, [strike, call]), said).start()
        ).deep.include({
          question: `Record a play and ${does}, or leave the game as it is?`
        })
    }
  })

  it('leaves an override that sets nothing out of an option, as out of a reply', async function () {
    const nothing = { type: 'gameFlow', kind: 'override', outs: null }
    const options = [
      { label: 'Yes, two outs', actions: [nothing] },
      { label: 'Both', actions: [aStrike, nothing] },
      { label: 'A strike', actions: [aStrike] }
    ]
    const said = 'The scoreboard is wrong, two outs.'
    for (const api of apis) {
      const stub = replying(api, [asked(options)], [twoOuts])
      const it = interpreting(api, stub, said)
      expect(await it.start()).deep.equals({
        kind: 'ask',
        question: 'Which was it?',
        options: [
          { label: 'Yes, two outs' },
          { label: 'Both' },
          { label: 'A strike', actions: [aStrike] }
        ]
      })
      // The label is the scorer's answer, and the model's next reply his.
      expect(await it.answer(0)).deep.include({
        question: 'Set the outs to two, or record a play?'
      })
      expect(stub.sent).has.length(2)

      const older = await interpreting(
        api,
        replying(api, [asked(options)]),
        said,
        {}
      ).start()
      expect(
        older.kind === 'ask' && older.options.map(o => o.actions?.length)
      ).deep.equals([1, 2, 1])
    }
  })

  it('makes a roster change an answer of its own, since the app takes one by itself', async function () {
    const said = 'Fix it, two outs, and Casey runs for Sol.'
    const rosterTools = rosterToolSchema(BASEBALL_GAME_RULES)
    const runs: [string, unknown] = ['addPlayer', { name: 'Babe Ruth' }]
    const more = { keepsBases: true, rosterTools }
    for (const api of apis) {
      const picks = async (
        index: number,
        first: Array<[string, unknown]>,
        second: Array<[string, unknown]> = []
      ): Promise<Turn> => {
        const it = interpreting(api, replying(api, first, second), said, more)
        const turn = await it.start()
        if (turn.kind !== 'ask') throw new Error(turn.kind)
        expect(turn.options.map(option => option.roster?.length)).deep.equals([
          undefined,
          undefined,
          1
        ])
        return await it.answer(index)
      }
      // "Runs" may be of the bases, so he is told that they stayed too.
      expect(await picks(0, [twoOuts, runs])).deep.equals({
        kind: 'actions',
        actions: [setsTwo],
        dropped: [rosterLeft, told('who is on base, which did not change')]
      })
      expect(await picks(1, [twoOuts, strike, runs])).deep.equals({
        kind: 'actions',
        actions: [aStrike],
        dropped: [rosterLeft]
      })
      // Read again: the substitution alone is taken, and beside a play it is
      // left out of it.
      const alone = await picks(1, [twoOuts, runs], [runs])
      expect(alone).deep.include({ actions: [], dropped: [] })
      expect(alone.kind === 'actions' && alone.roster).has.length(1)
      for (const second of [[strike, runs], [strike]])
        expect(await picks(1, [twoOuts, runs], second)).deep.equals({
          kind: 'actions',
          actions: [aStrike],
          dropped: [rosterLeft]
        })
    }
  })

  it('leaves an older app its reply, and a reply with no correction as it is', async function () {
    const said = 'Strike three, that should be two outs.'
    for (const api of apis) {
      expect(
        await interpreting(api, replying(api, [twoOuts]), said, {}).start()
      ).deep.equals({ kind: 'actions', actions: [setsTwo], dropped: [] })
      expect(
        await interpreting(api, replying(api, [['undo', {}]]), said).start()
      ).deep.include({ kind: 'error' })
    }
  })

  it('shows the model the correction only when the app keeps the runners', async function () {
    for (const keepsBases of [true, false, undefined]) {
      const stub = provider([
        call('c1', 'gameFlow', { kind: 'override', outs: 2 })
      ])
      const turn = await new Interpretation(
        config(stub.fetch, { keepsBases }),
        'ctx',
        "That's two outs, fix it."
      ).start()
      expect(turn).deep.equals({
        kind: 'actions',
        actions: [
          { type: 'gameFlow', kind: 'override', outs: 2, keepBases: true }
        ],
        dropped: []
      })
      const game = stub.sent[0].body.messages[1].content ?? ''
      expect(game.includes('A CORRECTED OUT COUNT'), String(keepsBases)).equals(
        keepsBases === true
      )
    }
  })

  it('works each rule as the issue reads it', function () {
    expect(sentenceRules('the runner holds at third')).match(
      /"Double to left center, and the runner on second holds at third" is\s+the double and runnerMovement of the "On second" runner to 3B, not out/
    )
    expect(sentenceRules("wild pitch, the batter's swinging")).match(
      /"Wild pitch, he\s+steals third, but the batter's swinging", runner on second, is pitch S,\s+then batteryEvent wild_pitch of the "On second" runner to 3B/
    )
    expect(sentenceRules('pop fly caught by the pitcher')).match(
      /"Flies out to the pitcher" is trajectory fly_ball, the pitcher,\s+and result field_out with outBy catch, with no direction/
    )
    expect(sentenceRules('the foul popout')).match(
      /ballInPlay with trajectory popup and no\s+direction, depth or fielder, then result field_out with outBy catch and\s+foulCaught/
    )
    expect(sentenceRules('the foul popout')).match(
      /The out is that result call, never a gameFlow call/
    )
    expect(sentenceRules("fielder's choice")).match(
      /ballInPlay with contact swing and no trajectory, result fielders_choice/
    )
  })
})

describe('dictation interpreter', function () {
  for (const reason of [
    "Fielder's Choice",
    'Fielders Choice',
    'Fielder’s choice',
    'Out at first',
    'Out at second',
    'Out at third',
    'Safe at first',
    'Safe at second',
    'Safe at third'
  ])
    it(`keeps the FC runner call when the model labels its optional reason ${reason}`, async function () {
      const out = reason.startsWith('Out')
      const stub = provider([
        call('c1', 'runnerMovement', {
          runner: tagOf(3),
          to: '2B',
          out,
          reason
        })
      ])
      const turn = await new Interpretation(
        config(stub.fetch),
        `On first: ${writtenTag(3)}`,
        'The runner advances on the choice.'
      ).start()
      expect(turn.kind, JSON.stringify(turn)).equals('actions')
      if (turn.kind !== 'actions') return
      expect(turn.dropped).deep.equals([])
      expect(turn.actions).deep.equals([
        { type: 'runnerMovement', runner: 3, to: '2B', out }
      ])
    })

  for (const raw of [
    { runner: tagOf(3), to: '2B', out: false, reason: 'Out at second' },
    { runner: tagOf(3), to: '2B', reason: 'Invented reason' },
    { runner: tagOf(3), to: 'sixth', out: true, reason: 'Out at third' },
    { runner: tagOf(999), to: '2B', out: true, reason: 'Out at second' }
  ])
    it(`still rejects malformed FC movement ${JSON.stringify(raw)}`, async function () {
      const stub = provider([call('c1', 'runnerMovement', raw)])
      const turn = await new Interpretation(
        config(stub.fetch),
        `On first: ${writtenTag(3)}`,
        'The runner advances.'
      ).start()
      expect(turn.kind, JSON.stringify(turn)).equals('error')
    })
  it('offers the library tools as OpenAI functions, enums and all', function () {
    const tools = asOpenAiTools(toolSchema(BASEBALL_GAME_RULES))
    expect(tools.map(tool => tool.function.name)).deep.equals([...ACTION_TYPES])
    for (const [i, tool] of toolSchema(BASEBALL_GAME_RULES).entries()) {
      expect(tools[i].type).equals('function')
      expect(tools[i].function.description).equals(tool.description)
      expect(tools[i].function.parameters).deep.equals(tool.input_schema)
    }
  })

  it('restores the action type from the tool name before cleaning', async function () {
    const stub = provider([call('c1', 'pitch', { call: 'B' })])
    const turn = await new Interpretation(
      config(stub.fetch),
      'ctx',
      'ball'
    ).start()
    expect(turn).deep.equals({
      kind: 'actions',
      actions: [{ type: 'pitch', call: 'B' }],
      dropped: []
    })
  })

  describe('base outs, a force with an overthrow, and the third out', function () {
    async function gameSent(said: string): Promise<string> {
      const stub = provider([call('c1', 'pitch', { call: 'B' })])
      await new Interpretation(config(stub.fetch), 'ctx', said).start()
      return stub.sent[0].body.messages
        .map(message => message.content ?? '')
        .join('\n')
        .replace(/\s+/g, ' ')
    }

    for (const said of [
      "Grounder to short, who tags second for a fielder's choice.",
      'The third baseman takes third base for the out.',
      'Force at home.',
      'He steps on second but overthrows first.',
      'Grounder to the shortstop, he beats the runner to second for the force.'
    ])
      it(`are taught, with two sentences each, beside: ${said}`, async function () {
        const sent = await gameSent(said)
        expect(sent).includes('BASE OUTS AND THE THIRD OUT')
        for (const example of [
          "who tags second for a fielder's choice",
          'takes third base for the out',
          'overthrows first',
          'throws it away at first',
          'caught for the third out, the runner tags and scores',
          'steps on second for the force, but throws it away at first'
        ])
          expect(sent, example).includes(example)
      })

    for (const said of [
      'Pop up to third. The runner tags and is thrown out at second.',
      'The runner tags up and scores.',
      'Single to left.',
      'Caught for the third out.',
      'With two outs, grounder to short.',
      'Ground ball to short. The runner on second sees the shortstop throw to first, touches third, then heads home.',
      'Ground out to first. The runner on second takes off, he touches third, rounds it, and scores.',
      'Single to right, and the runner takes third.',
      'Wild pitch, the runner takes second.',
      'Grounder to second for the out.',
      'Ground ball to third base for the out.',
      "Ground ball to the third baseman for a fielder's choice. He steps on third himself to retire the runner from second, then throws to the second baseman for the out at second."
    ])
      it(`are not offered to a sentence that says none: ${said}`, async function () {
        expect(await gameSent(said)).not.includes('BASE OUTS AND THE THIRD OUT')
      })
  })

  describe('a result the model nests in its ball in play', function () {
    const field = `Fielders: CF Sam R. #9 ${writtenTag(16)}, SS Noah D. #5 ${writtenTag(14)}.`
    const ball = (result: unknown): object =>
      call('c1', 'ballInPlay', {
        contact: 'swing',
        trajectory: 'popup',
        fielder: tagOf(16),
        result
      })

    for (const [form, nested, expected] of [
      [
        'an object',
        { eventType: 'field_out', outBy: 'catch', foulCaught: true },
        {
          type: 'result',
          eventType: 'field_out',
          outBy: 'catch',
          foulCaught: true
        }
      ],
      [
        'a bare event type',
        'field_out',
        { type: 'result', eventType: 'field_out' }
      ]
    ] as const)
      it(`is the ball's result when, asked for one, the model sends none (${form})`, async function () {
        const stub = provider([ball(nested)], [])
        const turn = await new Interpretation(
          config(stub.fetch),
          field,
          'Pop up behind the plate, caught by the center fielder.'
        ).start()
        expect(turn).deep.equals({
          kind: 'actions',
          actions: [
            {
              type: 'ballInPlay',
              contact: 'swing',
              trajectory: 'popup',
              fielder: 16
            },
            expected
          ],
          dropped: []
        })
        // It was asked for the result as for any ball sent without one.
        expect(stub.sent).to.have.length(2)
        expect(stub.sent[1].body.messages.at(-1)?.content).equals(
          RESULT_MISSING
        )
      })

    it('gives way to the result the model sends when asked', async function () {
      const stub = provider(
        [ball({ eventType: 'field_error' })],
        [call('c2', 'result', { eventType: 'single' })]
      )
      const turn = await new Interpretation(
        config(stub.fetch),
        field,
        'Pop up to center, it drops for a single.'
      ).start()
      expect(turn.kind, JSON.stringify(turn)).equals('actions')
      if (turn.kind !== 'actions') return
      expect(
        turn.actions.filter(action => action.type === 'result')
      ).deep.equals([{ type: 'result', eventType: 'single' }])
    })

    for (const order of ['after', 'before'] as const)
      it(`gives way to a result the same reply calls (${order})`, async function () {
        const nestedBall = ball({ eventType: 'field_error' })
        const result = call('c2', 'result', { eventType: 'single' })
        const stub = provider(
          order === 'after' ? [nestedBall, result] : [result, nestedBall]
        )
        const turn = await new Interpretation(
          config(stub.fetch),
          field,
          'Pop up to center, it drops for a single.'
        ).start()
        expect(turn.kind, JSON.stringify(turn)).equals('actions')
        if (turn.kind !== 'actions') return
        expect(
          turn.actions.filter(action => action.type === 'result')
        ).deep.equals([{ type: 'result', eventType: 'single' }])
        expect(
          turn.actions.find(action => action.type === 'ballInPlay')
        ).deep.equals({
          type: 'ballInPlay',
          contact: 'swing',
          trajectory: 'popup',
          fielder: 16
        })
      })
  })

  describe('the pitcher of a team that pitches to itself', function () {
    const line = `Fielders: P Team, C Al P. #2 ${writtenTag(11)}, 1B Liam O. #6 ${writtenTag(12)}.`
    const field = `${line}\n${NOBODY_AT_P}`
    const read = async (
      game: string,
      ...calls: Array<ReturnType<typeof call>>
    ): Promise<unknown> =>
      await new Interpretation(
        config(provider(calls).fetch),
        game,
        'Grounds out to the pitcher.'
      ).start()

    for (const named of ['P', 'pitcher', 'the pitcher', 'Team'])
      it(`is no fielder, and his ball stands (${named})`, async function () {
        const calls = [
          call('c1', 'ballInPlay', {
            contact: 'swing',
            trajectory: 'ground_ball',
            fielder: named
          }),
          call('c2', 'result', { eventType: 'field_out', outBy: 'throw' }),
          call('c3', 'runnerMovement', {
            runner: tagOf(12),
            to: '2B',
            out: true,
            fielders: [named, tagOf(11)]
          })
        ]
        expect(await read(field, ...calls)).deep.equals({
          kind: 'actions',
          actions: [
            {
              type: 'ballInPlay',
              contact: 'swing',
              trajectory: 'ground_ball'
            },
            { type: 'result', eventType: 'field_out', outBy: 'throw' },
            {
              type: 'runnerMovement',
              runner: 12,
              to: '2B',
              out: true,
              fielders: [11]
            }
          ],
          dropped: []
        })
      })

    it('keeps the men of a relay he took', async function () {
      const turn = await read(
        field,
        call('c1', 'runnerMovement', {
          runner: tagOf(11),
          to: 'home',
          out: true,
          fielders: [tagOf(12), tagOf(11), 'P']
        })
      )
      expect(JSON.stringify(turn)).contains('"fielders":[12,11]')
    })

    it('leaves no thrower with the putout of a throw he took', async function () {
      const turn = await read(
        field,
        call('c1', 'ballInPlay', { contact: 'swing', fielder: tagOf(12) }),
        call('c2', 'result', { eventType: 'single' }),
        call('c3', 'runnerMovement', {
          runner: tagOf(11),
          to: 'home',
          out: true,
          fielders: [tagOf(12), 'P']
        })
      )
      expect(turn).deep.equals({
        kind: 'actions',
        actions: [
          { type: 'ballInPlay', contact: 'swing', fielder: 12 },
          { type: 'result', eventType: 'single' },
          { type: 'runnerMovement', runner: 11, to: 'home', out: true }
        ],
        dropped: []
      })
    })

    it('is charged with no error of a player, and nothing is said to be left out', async function () {
      expect(
        await read(
          field,
          call('c1', 'ballInPlay', { contact: 'swing', fielder: 'P' }),
          call('c2', 'result', { eventType: 'field_error' }),
          call('c3', 'fieldingPlay', { fielders: ['P'], error: 'P' })
        )
      ).deep.equals({
        kind: 'actions',
        actions: [
          { type: 'ballInPlay', contact: 'swing' },
          { type: 'result', eventType: 'field_error' }
        ],
        dropped: []
      })
    })

    it('is a problem as ever where the game does not say so', async function () {
      const turn = await read(
        line,
        call('c1', 'ballInPlay', { contact: 'swing', fielder: 'P' }),
        call('c2', 'result', { eventType: 'field_out', outBy: 'throw' })
      )
      expect(JSON.stringify(turn)).contains('is no player in the game')
    })
  })

  describe('a player the model left blank', function () {
    const field = `Fielders: SS Noah D. #5 ${writtenTag(14)}, 1B Liam O. #6 ${writtenTag(12)}.`

    for (const blank of ['', '   '])
      it(`is no player, and the ball in play stands (${JSON.stringify(blank)})`, async function () {
        const stub = provider([
          call('c1', 'ballInPlay', {
            contact: 'swing',
            trajectory: 'line_drive',
            direction: 'left_center',
            fielder: blank
          }),
          call('c2', 'result', { eventType: 'double' })
        ])
        const turn = await new Interpretation(
          config(stub.fetch),
          field,
          'Line drive double to left center field.'
        ).start()
        expect(turn).deep.equals({
          kind: 'actions',
          actions: [
            {
              type: 'ballInPlay',
              contact: 'swing',
              trajectory: 'line_drive',
              direction: 'left_center'
            },
            { type: 'result', eventType: 'double' }
          ],
          dropped: []
        })
      })

    it('leaves a blank out of a list of fielders', async function () {
      const stub = provider([
        call('c1', 'fieldingPlay', {
          fielders: [tagOf(14), '', tagOf(12)],
          error: tagOf(14),
          errorKind: 'throwing'
        })
      ])
      const turn = await new Interpretation(
        config(stub.fetch),
        field,
        'Throwing error by the shortstop.'
      ).start()
      expect(turn.kind, JSON.stringify(turn)).equals('actions')
      if (turn.kind !== 'actions') return
      expect(turn.actions).deep.equals([
        {
          type: 'fieldingPlay',
          fielders: [14, 12],
          error: 14,
          errorKind: 'throwing'
        }
      ])
    })

    it('still drops a call naming a tag that is no player', async function () {
      const stub = provider([
        call('c1', 'ballInPlay', {
          contact: 'swing',
          trajectory: 'line_drive',
          fielder: 'ZZ9'
        }),
        call('c2', 'result', { eventType: 'double' })
      ])
      const turn = await new Interpretation(
        config(stub.fetch),
        field,
        'Line drive double.'
      ).start()
      expect(turn.kind, JSON.stringify(turn)).equals('actions')
      if (turn.kind !== 'actions') return
      expect(turn.dropped.map(problem => problem.code)).deep.equals([
        'unknownPlayer'
      ])
    })
  })

  it('sends the model "intentional walk" where the recogniser wrote "potential walk"', async function () {
    const stub = provider([call('c1', 'result', { eventType: 'intent_walk' })])
    const turn = await new Interpretation(
      config(stub.fetch),
      'ctx',
      'Potential walk.'
    ).start()
    const sent = stub.sent[0].body.messages.map(m => m.content ?? '')
    expect(sent.at(-1)).equals('intentional walk.')
    expect(sent.join('\n')).not.includes('otential walk')
    expect(turn.kind).equals('actions')
  })

  it('keeps several actions in order, and drops what the library refuses', async function () {
    const stub = provider([
      call('c1', 'pitch', { call: 'C' }),
      call('c2', 'pitch', { call: 'Z' }),
      call('c3', 'nonsense', {}),
      call('c4', 'pitch', 'not json'),
      call('c5', 'pitch', { call: 'S' })
    ])
    const turn = await new Interpretation(
      config(stub.fetch),
      'ctx',
      'x'
    ).start()
    expect(turn.kind).equals('actions')
    if (turn.kind !== 'actions') return
    expect(turn.actions).deep.equals([
      { type: 'pitch', call: 'C' },
      { type: 'pitch', call: 'S' }
    ])
    expect(turn.dropped.map(p => p.code)).deep.equals([
      'malformed',
      'unknownAction',
      'malformed'
    ])
  })

  it('drops an override that sets nothing, so the play is not lost silently', async function () {
    const empty = provider([call('c1', 'gameFlow', { kind: 'override' })])
    const turn = await new Interpretation(
      config(empty.fetch),
      'ctx',
      'Wild pitch, the runner at third scores.'
    ).start()
    expect(turn.kind).equals('error')
    expect(turn.kind === 'error' && turn.message).match(
      /^Nothing usable came back: An override that sets nothing/
    )
    const set = provider([
      call('c1', 'gameFlow', { kind: 'override', outs: 2 })
    ])
    const kept = await new Interpretation(config(set.fetch), 'ctx', 'x').start()
    expect(kept.kind === 'actions' && kept.actions).deep.equals([
      { type: 'gameFlow', kind: 'override', outs: 2, keepBases: true }
    ])
    // A flag an override does not act on, or one set false, changes nothing
    // either, and keeping the runners changes nothing: such an override
    // would still lose the play.
    for (const flags of [
      { clearPitcher: false },
      { keepAtBat: false },
      { keepAtBat: true },
      { keepBases: true },
      { clearPitcher: false, keepAtBat: false }
    ]) {
      const flagged = provider([
        call('c1', 'gameFlow', { kind: 'override', ...flags })
      ])
      const turn = await new Interpretation(
        config(flagged.fetch),
        'ctx',
        'Wild pitch, the runner at third scores.'
      ).start()
      expect(turn.kind, JSON.stringify(flags)).equals('error')
    }
    // The bottom of the inning, or bases set empty, is something set. Only
    // the one that leaves the bases out is marked to keep the runners.
    for (const [fields, mark] of [
      [{ top: false }, { keepBases: true }],
      [{ bases: [] }, {}]
    ]) {
      const meant = provider([
        call('c1', 'gameFlow', { kind: 'override', ...fields })
      ])
      const turn = await new Interpretation(
        config(meant.fetch),
        'ctx',
        'x'
      ).start()
      expect(
        turn.kind === 'actions' && turn.actions,
        JSON.stringify(fields)
      ).deep.equals([
        { type: 'gameFlow', kind: 'override', ...fields, ...mark }
      ])
    }
  })

  it('says why when nothing usable comes back', async function () {
    const none = provider([])
    expect(
      await new Interpretation(config(none.fetch), 'ctx', 'hello').start()
    ).deep.equals({
      kind: 'error',
      message: 'Nothing to score in "hello"'
    })
    const bad = provider([call('c1', 'pitch', { call: 'Z' })])
    const turn = await new Interpretation(config(bad.fetch), 'ctx', 'x').start()
    expect(turn.kind).equals('error')
    expect(turn.kind === 'error' && turn.message).match(
      /^Nothing usable came back: pitch/
    )
  })

  for (const gameInUserMessage of [false, true])
    it(`scopes extra FC relay instructions to the spoken play (${gameInUserMessage})`, async function () {
      for (const transcript of ["Fielder's choice, everyone safe", 'ball']) {
        const stub = provider([call('c1', 'pitch', { call: 'B' })])
        await new Interpretation(
          { ...config(stub.fetch), gameInUserMessage },
          'Top of the 1st.',
          transcript
        ).start()
        const messages = stub.sent[0].body.messages
        expect(messages[0].content).equals(systemPrompt())
        expect(messages[0].content).not.includes('FIELDER CHOICE RELAYS')
        expect(messages[1].content?.includes('FIELDER CHOICE RELAYS')).equals(
          transcript !== 'ball'
        )
        if (transcript !== 'ball')
          expect(messages[1].content).includes('including late throws')
      }
    })

  it('sends the context, the vocabulary and the rules, with the right request', async function () {
    const stub = provider([call('c1', 'pitch', { call: 'B' })])
    await new Interpretation(
      config(stub.fetch),
      'Top of the 1st.',
      'ball'
    ).start()
    const sent = stub.sent[0]
    expect(sent.url).equals('https://api.x.ai/v1/chat/completions')
    expect(sent.headers.Authorization).equals('Bearer key')
    expect(sent.body.model).equals('grok-4.7')
    expect(sent.body.temperature).equals(0)
    expect(sent.body.parallel_tool_calls).equals(true)
    expect(sent.body.tool_choice).equals('required')
    expect(sent.body.tools.map(t => t.function.name)).deep.equals([
      ...ACTION_TYPES,
      'askScorer',
      'undo'
    ])
    const system = sent.body.messages[0].content ?? ''
    // The system prompt is the same for every sentence, so a provider can
    // cache it with the tools; the game and the words follow it.
    expect(system).equals(systemPrompt())
    expect(system).not.includes('Top of the 1st.')
    expect(sent.body.messages.slice(1)).deep.equals([
      { role: 'system', content: gamePrompt('Top of the 1st.') },
      { role: 'user', content: 'ball' }
    ])
    expect(gamePrompt('X')).equals('GAME\nX')
    // A ball in play comes with its result.
    expect(system).includes(
      '"pop up to the shortstop", "pops out to the second baseman"'
    )
    expect(system).includes('goes\n  alone, with no result')
    // The #223 rules are each given only to the sentences that call for them.
    expect(system).not.includes('A RUNNER WHO HOLDS')
    expect(system).not.match(/but the batter's\s+swinging/)
    expect(system).not.match(/Never invent a\s+direction/)
    // Only what was said, every call a tool call, undo only when asked.
    expect(system).includes('it is not a list of events')
    expect(system).includes('never call pitch once for each of its codes')
    expect(system).includes('Never write a call, or its JSON')
    expect(system).match(
      /"caught stealing", "picked off",\s+"out" — never call undo/
    )
    expect(system).includes(DICTATION_VOCABULARY)
    expect(system).match(/Never call gameFlow with kind closePlay/)
    // With no cache key, no routing hint.
    expect(sent.headers).not.to.have.property('x-grok-conv-id')
    expect(sent.body).not.to.have.property('prompt_cache_key')
    // "Number six" is a shirt; digits in a chain are positions.
    expect(system).includes('is the player the game lists as #6')
    // A double play is two outs, the usual ones unless others are said.
    expect(system).match(
      /the runner from first out at second and the\s+batter out at first/
    )
    expect(system).includes('Do not ask which runners were out')
    expect(system).match(
      /A double play said with no kind of ball is\s+a ground ball/
    )
    expect(system).match(/never ask which one happened/)
    expect(system).match(/is only the out\s+the scorer says/)
    expect(system).match(/never send\s+a result or an out after it/)
    expect(system).match(
      /"thrown to first for the out, the runner at third scores" is\s+ballInPlay, result field_out and runnerMovement of the runner on third to\s+home/
    )
    expect(system).match(
      /is result hit_by_pitch alone: never send a\s+pitch or a ballInPlay with it/
    )
    expect(system).match(
      /A runner who tags up on a catch says the catch happened/
    )
    // A tag-up on a foul pop is its catch, its out and the move, with no
    // question about who caught it.
    expect(system).match(
      /the runner's move: ballInPlay, result field_out with outBy catch and\s+foulCaught, and runnerMovement of the runner on second to third/
    )
    expect(system).match(
      /never an\s+ordinary fly out\. Leave out who caught it when the scorer does not say;\s+do not ask/
    )
    // A number is a jersey and a base is not a number; a player comes back
    // as his tag.
    expect(system).match(
      /not a batter or runner who wears it\s+too, and his tag is the one GAME gives that fielder/
    )
    expect(system).match(
      /in "SS Mike T\. #27 \(tag QV2\)", SS is where he plays and QV2 is\s+his tag\. Wherever a tool takes a player, give his tag, QV2: never a\s+jersey, a position, a base or any other number/
    )
    expect(system).match(
      /A tag's digit is part\s+of its name and says nothing about bases: QV2 need not be on second/
    )
    expect(system).match(
      /A base is not a number: "steals third" names no #3,\s+and the runner on second is whoever the game lists on second, not #2/
    )
    expect(system).match(
      /His tag is the one GAME gives on that base's\s+line: "On second: …" for the runner on second/
    )
    expect(system).match(
      /"He steals third", "the runner steals third" or "steals third", with\s+runners on first and second, is the runner on second; the runner on\s+first stays on first\. Do not send him to third, and do not ask who/
    )
    expect(system).match(
      /"1st", "2nd" and "3rd", and the words "first", "second" and "third", are\s+first base, second base and third base/
    )
    expect(system).match(
      /"Third" is not "three": third is the base, three is jersey 3/
    )
    expect(system).match(
      /"Caught\s+by the third baseman" is that 3B's tag, never the tag of #3/
    )
    expect(system).match(/"one", "two", "three", "four", "five", "six"/)
    expect(system).match(
      /"the shortstop boots it"[\s\S]*fieldingPlay with error set to the same tag/
    )
    expect(system).match(/"He steals third" is only that "On second" runner/)
    expect(system).match(/Never the batter, not even when he wears #3/)
    expect(system).match(
      /"bats 1st", "bats 2nd" and\s+"bats 3rd" are his place in the batting order/
    )
    expect(system).match(
      /a tag ending in 3 is not on third and does not steal third/
    )
    expect(system).match(
      /"he steals", "and he steals" or "steals",\s+with no base and no name, is that runner stealing the next base: a\s+runner alone on first steals second\. Call baseRunning for him, and\s+never ask, not even to confirm/
    )
    expect(system).match(
      /the runner on first to\s+second\. Never both to the same base, and never the runner on first to\s+third: that runner steals second\. Do not ask\. Call the lead runner's\s+steal first: third before second, home before third/
    )
    expect(system).not.match(/\bids?\b/)
    expect(system).match(
      /A steal takes one base: "he steals, and scores when the throw gets away"\s+is his steal of the next base, then runnerMovement of him to home\. The\s+throw that gets away is not a wild pitch/
    )
    expect(system).match(
      /barely use position numbers[^]*double play[^]*6 shortstop/
    )
    expect(system).includes('Read every other number\n  as a jersey.')
    // The game finishes a play by rule; the LLM does not ask about it.
    expect(system).includes('Leave fielders off an out nobody described')
    expect(system).match(
      /the second baseman takes\s+the throw when the shortstop or the third baseman fielded the ball/
    )
    expect(system).match(
      /the shortstop takes it when the first baseman or anyone else did/
    )
    expect(system).includes("Pop fly to right center field, it's caught")
    expect(system).includes("Sol's throw to first is late")
    expect(system).match(
      /runnerMovement of\s+the runner on third to home, out true/
    )
    expect(system).includes('fielders left off')
    expect(system).includes('result catcher_interference')
    expect(system).includes('Leave side out on each of these.')
    expect(system).includes('Jared comes in for Sol.')
    expect(system).includes('But Casey scores.')
    expect(system).includes('Casey tags up and takes third.')
    expect(system).includes('robbing the home run.')
    expect(system).includes(
      'Line drive, triple to right center field, and Casey takes home.'
    )
    expect(system).includes(
      'Sacrifice bunt to the shortstop, and Casey takes third.'
    )
    expect(system).includes("Third pickoff attempt and he's still safe.")
    expect(system).match(
      /On a fielder's choice, send the ball in play and the\s+result/
    )
    expect(system).includes('never fielders_choice')
    expect(system).includes("he's safe at first")
    expect(system).match(/Never send a runner\s+to the base batter/)
    expect(system).includes('throws him out at first')
    expect(system).includes('contact is only swing or bunt')
    expect(system).includes('Never invent a name, a tag or a placeholder')
    expect(system).includes('Four pitches, a strike')
    expect(system).match(
      /pitch B, pitch B, pitch B, pitch C invents three\s+balls/
    )
    expect(system).includes('when the count is 0-0')
    expect(system).includes('third disengagement')
    // A runner who went further than the hit took him is the LLM's to report.
    expect(system).match(
      /went further than the\s+hit's bases[^]*runnerMovement/
    )
  })

  it('offers a scope’s own tools when it has them', async function () {
    const stub = provider([call('c1', 'pitch', { call: 'B' })])
    const tools = toolSchema(BASEBALL_GAME_RULES).filter(
      tool => tool.name === 'pitch'
    )
    await new Interpretation(config(stub.fetch, { tools }), 'c', 'ball').start()
    expect(stub.sent[0].body.tools.map(t => t.function.name)).deep.equals([
      'pitch',
      'askScorer',
      'undo'
    ])
  })

  it('names the provider when it fails, is refused, or is too slow', async function () {
    const refused = provider({ status: 429, text: 'slow down' })
    expect(
      await new Interpretation(config(refused.fetch), 'c', 'x').start()
    ).deep.equals({
      kind: 'error',
      message: 'api.x.ai answered 429: slow down'
    })

    const broken = provider({ status: 503, text: 'down' })
    const five = await new Interpretation(
      config(broken.fetch, { baseUrl: 'https://llm.example/v1' }),
      'c',
      'x'
    ).start()
    expect(five).deep.equals({
      kind: 'error',
      message: 'llm.example answered 503: down'
    })

    const gone = provider(new Error('ECONNREFUSED'))
    const unreached = await new Interpretation(
      config(gone.fetch, { baseUrl: 'not a url' }),
      'c',
      'x'
    ).start()
    expect(unreached.kind === 'error' && unreached.message).equals(
      'not a url could not be reached: ECONNREFUSED'
    )

    const hanging = (async (_url: unknown, init?: RequestInit) =>
      await new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new Error('aborted'))
        })
      })) as typeof fetch
    const late = await new Interpretation(
      config(hanging, { deadlineMs: 20 }),
      'c',
      'x'
    ).start()
    expect(late).deep.equals({
      kind: 'error',
      message: 'api.x.ai gave no answer within 0s'
    })
  })

  it('passes on what the LLM wrote when it called no tool', async function () {
    const talking = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: ' Which ball do you mean? ', tool_calls: [] }
            }
          ]
        }),
        { status: 200 }
      )) as unknown as typeof fetch
    expect(
      await new Interpretation(config(talking), 'c', 'Ball.').start()
    ).deep.equals({
      kind: 'error',
      message: 'Nothing to score in "Ball.": Which ball do you mean?'
    })
  })

  it('reads a reply with no choices as no calls', async function () {
    const empty = (async () =>
      new Response(JSON.stringify({}), {
        status: 200
      })) as unknown as typeof fetch
    const turn = await new Interpretation(config(empty), 'c', 'x').start()
    expect(turn.kind).equals('error')
  })

  describe('askScorer', function () {
    const ball = { type: 'pitch', call: 'B' }
    const ask = (options: unknown, question = 'Which Chase?'): object =>
      call('q1', 'askScorer', { question, options })

    it('is offered beside the library tools and never reaches cleanAction', async function () {
      expect(ASK_SCORER.function.name).equals('askScorer')
      const stub = provider([
        ask([{ label: 'Chase L.' }, { label: 'Chase M.' }])
      ])
      const turn = await new Interpretation(
        config(stub.fetch),
        'c',
        'Chase singled'
      ).start()
      expect(turn).deep.equals({
        kind: 'ask',
        question: 'Which Chase?',
        options: [{ label: 'Chase L.' }, { label: 'Chase M.' }]
      })
    })

    it('takes the prompt’s tags, and an old app’s ids, out of the question and the labels', async function () {
      const stub = provider([
        ask(
          [
            { label: `Freeman F. #5 ${writtenTag(6)}, Visitors` },
            { label: `Freeman T. (#13) (${tagOf(16)}) (id 16)` },
            { label: writtenTag(7) }
          ],
          `Which Freeman ${writtenTag(6)} or (id 16)?`
        )
      ])
      const turn = await new Interpretation(
        config(stub.fetch),
        'c',
        'Freeman at first'
      ).start()
      expect(turn).deep.equals({
        kind: 'ask',
        question: 'Which Freeman or?',
        options: [
          { label: 'Freeman F. #5, Visitors' },
          { label: 'Freeman T. (#13)' }
        ]
      })
    })

    it('tells the model a shared first name is a question, by example', function () {
      expect(systemPrompt()).contains(
        '"Chase was picked\n  off" asks which Chase'
      )
      expect(systemPrompt()).contains('never a tag')
    })

    it('keeps an option’s actions only when they all clean', async function () {
      const stub = provider([
        ask([
          { label: 'A ball', actions: [ball] },
          { label: 'Half good', actions: [ball, { type: 'pitch', call: 'Z' }] },
          { label: 'No actions', actions: [] },
          { label: '' },
          'not an object'
        ])
      ])
      const turn = await new Interpretation(
        config(stub.fetch),
        'c',
        'x'
      ).start()
      expect(turn).deep.equals({
        kind: 'ask',
        question: 'Which Chase?',
        options: [
          { label: 'A ball', actions: [ball] },
          { label: 'Half good' },
          { label: 'No actions' }
        ]
      })
    })

    it('takes a question with one option as its answer: an option with actions settles the sentence', async function () {
      const stub = provider([
        ask([{ label: 'Double steal', actions: [ball] }], 'Which runners?')
      ])
      const it = new Interpretation(config(stub.fetch), 'c', 'double steal')
      const turn = await it.start()
      expect(turn.kind).equals('actions')
      expect(turn.kind === 'actions' && turn.actions).deep.equals([ball])
      expect(it.asking).equals(false)
    })

    it('takes a question with one option as its answer: a label alone goes back to the model', async function () {
      const stub = provider(
        [ask([{ label: 'Both runners' }], 'Which runners?')],
        [call('a1', 'pitch', { call: 'B' })]
      )
      const turn = await new Interpretation(
        config(stub.fetch),
        'c',
        'double steal'
      ).start()
      expect(turn.kind).equals('actions')
      const answered = stub.sent[1].body.messages.find(m => m.role === 'tool')
      expect(answered).deep.include({
        tool_call_id: 'q1',
        content: 'Both runners'
      })
    })

    it('caps a question at five options', async function () {
      const seven = Array.from({ length: 7 }, (_, i) => ({
        label: `option ${i}`
      }))
      const stub = provider([ask(seven)])
      const turn = await new Interpretation(
        config(stub.fetch),
        'c',
        'x'
      ).start()
      expect(turn.kind === 'ask' && turn.options).to.have.length(5)
    })

    it('refuses a question with nothing to choose', async function () {
      const stub = provider([ask([]), ask([{ label: 'a' }], '  ')])
      expect(
        (await new Interpretation(config(stub.fetch), 'c', 'x').start()).kind
      ).equals('error')
      expect(
        (await new Interpretation(config(stub.fetch), 'c', 'x').start()).kind
      ).equals('error')
      const garbled = provider([call('q1', 'askScorer', 'nope')])
      expect(
        (await new Interpretation(config(garbled.fetch), 'c', 'x').start()).kind
      ).equals('error')
    })

    it('answers with an option’s actions and calls nobody', async function () {
      const stub = provider([
        ask([{ label: 'A ball', actions: [ball] }, { label: 'Other' }])
      ])
      const it = new Interpretation(config(stub.fetch), 'c', 'x')
      await it.start()
      expect(it.asking).equals(true)
      expect(await it.answer(0)).deep.equals({
        kind: 'actions',
        actions: [ball],
        dropped: []
      })
      expect(stub.sent).to.have.length(1)
      expect(it.asking).equals(false)
    })

    it('puts a plain answer back to the LLM as the question’s result', async function () {
      const stub = provider(
        [
          call('other', 'pitch', { call: 'C' }),
          ask([{ label: 'Chase L.' }, { label: 'Chase M.' }])
        ],
        [call('c2', 'result', { eventType: 'single' })]
      )
      const it = new Interpretation(config(stub.fetch), 'c', 'Chase singled')
      await it.start()
      const turn = await it.answer(1)
      expect(turn).deep.equals({
        kind: 'actions',
        actions: [{ type: 'result', eventType: 'single' }],
        dropped: []
      })
      const second = stub.sent[1].body.messages
      expect(second.slice(-2)).deep.equals([
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            call('q1', 'askScorer', {
              question: 'Which Chase?',
              options: [{ label: 'Chase L.' }, { label: 'Chase M.' }]
            })
          ]
        },
        { role: 'tool', tool_call_id: 'q1', content: 'Chase M.' }
      ])
    })

    it('refuses an answer with no question open or no such option', async function () {
      const stub = provider([ask([{ label: 'a' }, { label: 'b' }])])
      const it = new Interpretation(config(stub.fetch), 'c', 'x')
      expect(await it.answer(0)).deep.equals({
        kind: 'error',
        message: 'No question is open'
      })
      await it.start()
      expect(await it.answer(4)).deep.equals({
        kind: 'error',
        message: 'There is no option 4'
      })
      expect(it.asking).equals(true)
    })

    it('gives up after a third question about one sentence', async function () {
      const stub = provider(
        [ask([{ label: 'a' }, { label: 'a2' }])],
        [ask([{ label: 'b' }, { label: 'b2' }])],
        [ask([{ label: 'c' }, { label: 'c2' }])]
      )
      const it = new Interpretation(config(stub.fetch), 'c', 'x')
      expect((await it.start()).kind).equals('ask')
      expect((await it.answer(0)).kind).equals('ask')
      expect(await it.answer(0)).deep.equals({
        kind: 'error',
        message: 'The model asked more than 2 questions about one sentence'
      })
    })
  })
})

/** Anthropic, answering each request with the next canned content blocks. */
function anthropic(...replies: Array<Array<Record<string, unknown>>>): {
  fetch: typeof fetch
  sent: Array<{
    url: string
    body: Record<string, any>
    headers: Record<string, string>
  }>
} {
  const sent: Array<{
    url: string
    body: Record<string, any>
    headers: Record<string, string>
  }> = []
  const fake = async (url: unknown, init?: RequestInit): Promise<Response> => {
    sent.push({
      url: String(url),
      body: JSON.parse(init?.body as string),
      headers: init?.headers as Record<string, string>
    })
    return new Response(JSON.stringify({ content: replies.shift() ?? [] }), {
      status: 200
    })
  }
  return { fetch: fake, sent }
}

describe('dictation interpreter, calls written as text', function () {
  const names = new Set(['pitch', 'ballInPlay', 'result'])

  it('reads calls a model wrote out as JSON instead of calling', function () {
    expect(
      callsWrittenAsText(
        '{"name": "pitch", "parameters": {"call": "B"}}',
        names
      )
    ).deep.equals([
      {
        id: 'written_1',
        type: 'function',
        function: { name: 'pitch', arguments: '{"call":"B"}' }
      }
    ])
    // Several, back to back, with "type" and "arguments", even as a string;
    // braces inside a string do not end an object.
    const calls = callsWrittenAsText(
      'Scoring: {"type":"function","name":"ballInPlay","arguments":{"contact":"bunt","note":"a } brace"}}{"type":"function","name":"result","arguments":"{\\"eventType\\":\\"single\\"}"}',
      names
    )
    expect(calls.map(call => call.function.name)).deep.equals([
      'ballInPlay',
      'result'
    ])
    expect(JSON.parse(calls[1].function.arguments)).deep.equals({
      eventType: 'single'
    })
    // An unknown tool, plain text and a broken object are not calls.
    expect(
      callsWrittenAsText(
        '{"name": "dance", "parameters": {}} no call here {"name": "pitch"',
        names
      )
    ).deep.equals([])
  })

  it('reads the text when the only call made was a closePlay', async function () {
    const stub = provider({
      status: 200,
      text: JSON.stringify({
        choices: [
          {
            message: {
              content: `{"type":"function","name":"ballInPlay","parameters":{"contact":"swing","trajectory":"popup","fielder":"${tagOf(13)}"}}{"type":"function","name":"result","parameters":{"eventType":"field_out","outBy":"catch"}}`,
              tool_calls: [call('c1', 'gameFlow', { kind: 'closePlay' })]
            }
          }
        ]
      })
    })
    expect(
      await new Interpretation(
        config(stub.fetch),
        `2B Ian K. #4 ${writtenTag(13)}`,
        'Pop out to the second baseman.'
      ).start()
    ).deep.equals({
      kind: 'actions',
      actions: [
        {
          type: 'ballInPlay',
          contact: 'swing',
          trajectory: 'popup',
          fielder: 13
        },
        { type: 'result', eventType: 'field_out', outBy: 'catch' }
      ],
      dropped: []
    })
  })

  it('scores a sentence whose calls came back as text', async function () {
    const stub = provider({
      status: 200,
      text: JSON.stringify({
        choices: [
          {
            message: {
              content: '{"name": "pitch", "parameters": {"call": "C"}}'
            }
          }
        ]
      })
    })
    expect(
      await new Interpretation(
        config(stub.fetch),
        'ctx',
        'Struck out looking.'
      ).start()
    ).deep.equals({
      kind: 'actions',
      actions: [{ type: 'pitch', call: 'C' }],
      dropped: []
    })
  })
})

describe('dictation interpreter, a ball in play sent without its result', function () {
  const single = call('c1', 'ballInPlay', {
    contact: 'swing',
    trajectory: 'line_drive'
  })

  it('asks once for the result, and keeps it after its ball in play', async function () {
    const stub = provider(
      [single],
      [call('c2', 'result', { eventType: 'single' })]
    )
    expect(
      await new Interpretation(
        config(stub.fetch),
        'ctx',
        'Single to left.'
      ).start()
    ).deep.equals({
      kind: 'actions',
      actions: [
        { type: 'ballInPlay', contact: 'swing', trajectory: 'line_drive' },
        { type: 'result', eventType: 'single' }
      ],
      dropped: []
    })
    expect(stub.sent).to.have.length(2)
    expect(stub.sent[1].body.tool_choice).equals('auto')
    expect(stub.sent[1].body.messages.at(-1)).deep.equals({
      role: 'tool',
      tool_call_id: 'c1',
      content: RESULT_MISSING
    })
  })

  it('leaves the ball in play when the words say nothing more, and asks only once', async function () {
    const stub = provider([single], [], [])
    const turn = await new Interpretation(
      config(stub.fetch),
      'ctx',
      'Ground ball to short.'
    ).start()
    expect(turn.kind === 'actions' && turn.actions).deep.equals([
      { type: 'ballInPlay', contact: 'swing', trajectory: 'line_drive' }
    ])
    expect(stub.sent).to.have.length(2)
    // With its result, nothing more is asked.
    const whole = provider([
      single,
      call('c2', 'result', { eventType: 'single' })
    ])
    await new Interpretation(config(whole.fetch), 'ctx', 'Single.').start()
    expect(whole.sent).to.have.length(1)
  })

  it('keeps one ball in play when it is said again before its result, the later words winning', async function () {
    const stub = provider(
      [
        call('c1', 'ballInPlay', {
          contact: 'swing',
          trajectory: 'ground_ball',
          depth: 'infield'
        }),
        call('c2', 'ballInPlay', { contact: 'swing', trajectory: 'chopper' }),
        // A piece of the same ball, with no contact of its own.
        call('c3', 'ballInPlay', {})
      ],
      // Asked for the result, the model takes its calls back and sends it.
      [call('u1', 'undo', {}), call('c3', 'result', { eventType: 'single' })]
    )
    expect(
      await new Interpretation(
        config(stub.fetch),
        'ctx',
        'Chopper over the mound, single.'
      ).start()
    ).deep.equals({
      kind: 'actions',
      actions: [
        {
          type: 'ballInPlay',
          contact: 'swing',
          trajectory: 'chopper',
          depth: 'infield'
        },
        { type: 'result', eventType: 'single' }
      ],
      dropped: []
    })
    // A ball after its result is the next batter's.
    const two = provider([
      single,
      call('c2', 'result', { eventType: 'single' }),
      call('c3', 'ballInPlay', { contact: 'bunt' }),
      call('c4', 'result', { eventType: 'sac_bunt' })
    ])
    const turn = await new Interpretation(
      config(two.fetch),
      'ctx',
      'Single. Then a sacrifice bunt.'
    ).start()
    expect(
      turn.kind === 'actions' &&
        turn.actions.filter(action => action.type === 'ballInPlay')
    ).to.have.length(2)
  })

  it('tells a model once that undo is not for its own calls, and keeps what it sends next', async function () {
    const stub = provider(
      [single],
      // Asked for the result, the model takes its calls back.
      [call('u1', 'undo', {})],
      [call('c2', 'result', { eventType: 'single' })]
    )
    expect(
      await new Interpretation(
        config(stub.fetch),
        'ctx',
        'Line drive single to left.'
      ).start()
    ).deep.equals({
      kind: 'actions',
      actions: [
        { type: 'ballInPlay', contact: 'swing', trajectory: 'line_drive' },
        { type: 'result', eventType: 'single' }
      ],
      dropped: []
    })
    expect(stub.sent).to.have.length(3)
    expect(stub.sent[2].body.messages.at(-1)).deep.equals({
      role: 'tool',
      tool_call_id: 'u1',
      content: UNDO_NOT_ASKED
    })
    // Only once.
    const twice = provider(
      [single],
      [call('u1', 'undo', {})],
      [call('u2', 'undo', {})]
    )
    await new Interpretation(config(twice.fetch), 'ctx', 'Single.').start()
    expect(twice.sent).to.have.length(3)
  })

  it('replaces what a model sends again after taking back its own calls', async function () {
    const ball = (id: string, fielder?: string): object =>
      call(id, 'ballInPlay', {
        contact: 'swing',
        trajectory: 'ground_ball',
        ...(fielder == null ? {} : { fielder })
      })
    // Asked for the result, it takes its calls back and sends them again,
    // and, told they stand, sends the result a second time: one of each.
    const stub = provider(
      [ball('c1')],
      [
        call('u1', 'undo', {}),
        ball('c2'),
        call('r1', 'result', { eventType: 'single' })
      ],
      [call('r2', 'result', { eventType: 'single' })]
    )
    expect(
      await new Interpretation(config(stub.fetch), 'ctx', 'Single.').start()
    ).deep.equals({
      kind: 'actions',
      actions: [
        { type: 'ballInPlay', contact: 'swing', trajectory: 'ground_ball' },
        { type: 'result', eventType: 'single' }
      ],
      dropped: []
    })
    // An undo before any call of its own is only dropped, and not answered:
    // the same calls sent again are a second plate appearance's only if new.
    const first = provider([
      call('u1', 'undo', {}),
      ball('c1'),
      call('r1', 'result', { eventType: 'single' })
    ])
    const leading = await new Interpretation(
      config(first.fetch),
      'ctx',
      'Single.'
    ).start()
    expect(first.sent).to.have.length(1)
    expect(leading.kind === 'actions' && leading.actions).to.have.length(2)
    // Told its calls stand, the same ball and result sent again are the
    // same play.
    const again = provider(
      [
        ball('a'),
        call('ra', 'result', { eventType: 'single' }),
        call('u1', 'undo', {})
      ],
      [ball('b'), call('rb', 'result', { eventType: 'single' })]
    )
    const same = await new Interpretation(
      config(again.fetch),
      'ctx',
      'Line drive single to left.'
    ).start()
    expect(same.kind === 'actions' && same.actions).deep.equals([
      { type: 'ballInPlay', contact: 'swing', trajectory: 'ground_ball' },
      { type: 'result', eventType: 'single' }
    ])
    // One undo and one pitch take back the last pitch.
    const pitches = provider([
      call('p1', 'pitch', { call: 'B' }),
      call('p2', 'pitch', { call: 'F' }),
      call('u1', 'undo', {}),
      call('p3', 'pitch', { call: 'S' })
    ])
    const counted = await new Interpretation(
      config(pitches.fetch),
      'ctx',
      'Ball, then a swinging strike.'
    ).start()
    expect(counted.kind === 'actions' && counted.actions).deep.equals([
      { type: 'pitch', call: 'B' },
      { type: 'pitch', call: 'S' }
    ])
    // After its own undo, a second batter in a later reply is his own.
    const next = provider(
      [
        ball('a'),
        call('ra', 'result', { eventType: 'single' }),
        call('u1', 'undo', {})
      ],
      [
        call('b', 'ballInPlay', { contact: 'swing', trajectory: 'fly_ball' }),
        call('rb', 'result', { eventType: 'field_out', outBy: 'catch' })
      ]
    )
    const two = await new Interpretation(
      config(next.fetch),
      'ctx',
      'Smith singles. Jones flies out.'
    ).start()
    expect(two.kind === 'actions' && two.actions).deep.equals([
      { type: 'ballInPlay', contact: 'swing', trajectory: 'ground_ball' },
      { type: 'result', eventType: 'single' },
      { type: 'ballInPlay', contact: 'swing', trajectory: 'fly_ball' },
      { type: 'result', eventType: 'field_out', outBy: 'catch' }
    ])
    // A ball corrected, then taken back and sent a third time: the third.
    const thrice = provider([
      ball('c1'),
      call('c2', 'ballInPlay', { contact: 'swing', trajectory: 'chopper' }),
      call('r1', 'result', { eventType: 'single' }),
      call('u1', 'undo', {}),
      call('c3', 'ballInPlay', { contact: 'swing', trajectory: 'line_drive' }),
      call('r2', 'result', { eventType: 'single' })
    ])
    const third = await new Interpretation(
      config(thrice.fetch),
      'ctx',
      'Single.'
    ).start()
    expect(third.kind === 'actions' && third.actions).deep.equals([
      { type: 'ballInPlay', contact: 'swing', trajectory: 'line_drive' },
      { type: 'result', eventType: 'single' }
    ])
    // In one reply: the play, an undo, and the play again is one play, its
    // pitch too; a batter after it is the next one.
    const once = provider([
      call('p1', 'pitch', { call: 'B' }),
      ball('c1'),
      call('r1', 'result', { eventType: 'single' }),
      call('u1', 'undo', {}),
      call('p2', 'pitch', { call: 'B' }),
      call('c2', 'ballInPlay', { contact: 'swing', trajectory: 'line_drive' }),
      call('r2', 'result', { eventType: 'single' }),
      call('c3', 'ballInPlay', { contact: 'swing', trajectory: 'fly_ball' }),
      call('r3', 'result', { eventType: 'double' })
    ])
    const turn = await new Interpretation(
      config(once.fetch),
      'ctx',
      'Single.'
    ).start()
    expect(turn.kind === 'actions' && turn.actions).deep.equals([
      { type: 'pitch', call: 'B' },
      { type: 'ballInPlay', contact: 'swing', trajectory: 'line_drive' },
      { type: 'result', eventType: 'single' },
      { type: 'ballInPlay', contact: 'swing', trajectory: 'fly_ball' },
      { type: 'result', eventType: 'double' }
    ])
  })

  it("keeps two batters apart when their balls come before their results, and drops a corrected ball's old place", async function () {
    const two = provider([
      call('a', 'ballInPlay', { contact: 'swing', trajectory: 'line_drive' }),
      call('b', 'ballInPlay', { contact: 'swing', trajectory: 'fly_ball' }),
      call('ra', 'result', { eventType: 'single' }),
      call('rb', 'result', { eventType: 'double' })
    ])
    const turn = await new Interpretation(
      config(two.fetch),
      'ctx',
      'Single. Then a double.'
    ).start()
    expect(turn.kind === 'actions' && turn.actions).deep.equals([
      { type: 'ballInPlay', contact: 'swing', trajectory: 'line_drive' },
      { type: 'ballInPlay', contact: 'swing', trajectory: 'fly_ball' },
      { type: 'result', eventType: 'single' },
      { type: 'result', eventType: 'double' }
    ])
    // Two singles are two batters', whichever order they come in.
    const ball = (id: string, trajectory: string): object =>
      call(id, 'ballInPlay', { contact: 'swing', trajectory })
    const single = (id: string): object =>
      call(id, 'result', { eventType: 'single' })
    for (const replies of [
      [
        [
          ball('a', 'line_drive'),
          ball('b', 'fly_ball'),
          single('ra'),
          single('rb')
        ]
      ],
      [
        [ball('a', 'line_drive'), ball('b', 'fly_ball')],
        [single('ra'), single('rb')]
      ],
      [
        [
          single('ra'),
          ball('a', 'line_drive'),
          single('rb'),
          ball('b', 'fly_ball')
        ]
      ]
    ]) {
      const singles = await new Interpretation(
        config(provider(...replies).fetch),
        'ctx',
        'Smith singles to left, Jones singles to right.'
      ).start()
      const actions = singles.kind === 'actions' ? singles.actions : []
      expect(
        actions.filter(action => action.type === 'ballInPlay'),
        JSON.stringify(actions)
      ).to.have.length(2)
      expect(
        actions.filter(action => action.type === 'result'),
        JSON.stringify(actions)
      ).to.have.length(2)
    }
    // The same over two replies: two balls, then, asked, their results.
    const later = provider(
      [
        call('a', 'ballInPlay', { contact: 'swing', trajectory: 'line_drive' }),
        call('b', 'ballInPlay', { contact: 'swing', trajectory: 'fly_ball' })
      ],
      [
        call('ra', 'result', { eventType: 'single' }),
        call('rb', 'result', { eventType: 'double' })
      ]
    )
    const split = await new Interpretation(
      config(later.fetch),
      'ctx',
      'Single. Then a double.'
    ).start()
    expect(split.kind === 'actions' && split.actions).deep.equals([
      { type: 'ballInPlay', contact: 'swing', trajectory: 'line_drive' },
      { type: 'ballInPlay', contact: 'swing', trajectory: 'fly_ball' },
      { type: 'result', eventType: 'single' },
      { type: 'result', eventType: 'double' }
    ])
    const moved = provider([
      call('a', 'ballInPlay', {
        contact: 'swing',
        direction: 'left',
        location: { x: -30, z: -60 }
      }),
      call('b', 'ballInPlay', { contact: 'swing', direction: 'right' }),
      call('r', 'result', { eventType: 'single' })
    ])
    const fixed = await new Interpretation(
      config(moved.fetch),
      'ctx',
      'Single to right.'
    ).start()
    expect(fixed.kind === 'actions' && fixed.actions[0]).deep.equals({
      type: 'ballInPlay',
      contact: 'swing',
      direction: 'right'
    })
  })

  it('does not ask when the result came first, and adds it to a follow-up', async function () {
    const first = provider([
      call('c1', 'result', { eventType: 'single' }),
      call('c2', 'ballInPlay', { contact: 'swing', trajectory: 'line_drive' })
    ])
    await new Interpretation(config(first.fetch), 'ctx', 'Single.').start()
    expect(first.sent).to.have.length(1)
    // A follow-up model is told what is recorded, and about the result.
    const gpt = provider([single], [])
    await new Interpretation(
      config(gpt.fetch, { followUp: true }),
      'ctx',
      'Ground ball, the runner goes to second.'
    ).start()
    const told = gpt.sent[1].body.messages.at(-1)!.content!
    expect(told).match(/^Recorded\. So far, in order: /)
    expect(told).includes('The ball in play has no result.')
  })

  it('answers every call of the turn in one message to Anthropic', async function () {
    const { fetch, sent } = anthropic(
      [
        { type: 'tool_use', id: 't1', name: 'pitch', input: { call: 'B' } },
        {
          type: 'tool_use',
          id: 't2',
          name: 'ballInPlay',
          input: { contact: 'swing' }
        }
      ],
      [
        {
          type: 'tool_use',
          id: 't3',
          name: 'result',
          input: { eventType: 'single' }
        }
      ]
    )
    const turn = await new Interpretation(
      config(fetch, { api: 'messages' }),
      'ctx',
      'Ball, then a single.'
    ).start()
    expect(turn.kind === 'actions' && turn.actions.length).equals(3)
    expect(sent[1].body.messages.at(-1)).deep.equals({
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 't1', content: RESULT_MISSING },
        { type: 'tool_result', tool_use_id: 't2', content: RESULT_MISSING }
      ]
    })
    // Claude may now answer with no tool call.
    expect(sent[0].body.tool_choice).deep.equals({ type: 'any' })
    expect(sent[1].body.tool_choice).deep.equals({ type: 'auto' })
  })
})

describe('dictation interpreter, the prompt log', function () {
  it('logs the model, the prompt and the tool calls', async function () {
    const exchanges: DictationExchange[] = []
    const stub = provider([call('c1', 'pitch', { call: 'B' })])
    await new Interpretation(
      config(stub.fetch, {
        log: exchange => {
          exchanges.push(exchange)
        }
      }),
      'Top of the 1st.',
      'ball'
    ).start()
    expect(exchanges).to.have.length(1)
    const [exchange] = exchanges
    expect(exchange.model).equals('grok-4.7')
    expect(exchange.said).equals('')
    expect(exchange.calls).deep.equals([
      { name: 'pitch', arguments: { call: 'B' } }
    ])
    expect(
      exchange.messages.map(message => message.content).join('\n')
    ).includes('Top of the 1st.')
    expect(
      exchange.messages.map(message => message.content).join('\n')
    ).includes('ball')
    expect(exchange.messages[0].content).equals(systemPrompt())
    const lines = dictationExchangeLines('utt-1', exchange)
    expect(
      lines.some(line => line.includes('"tag":"dictation-exchange"'))
    ).equals(true)
    expect(lines.some(line => line.includes('"model":"grok-4.7"'))).equals(true)
    expect(lines.some(line => line.includes('"tag":"dictation-calls"'))).equals(
      true
    )
    expect(lines.some(line => line.includes('Bearer'))).equals(false)
    expect(lines.join('\n')).not.includes('"apiKey"')
    for (const line of lines) expect(line.length).to.be.below(48_000)
  })

  it('logs a provider failure with the prompt and no calls', async function () {
    const exchanges: DictationExchange[] = []
    const stub = provider({ status: 500, text: 'nope' })
    const turn = await new Interpretation(
      config(stub.fetch, {
        model: 'claude-haiku-5-5',
        log: exchange => {
          exchanges.push(exchange)
        }
      }),
      'Top of the 1st.',
      'ball'
    ).start()
    expect(turn.kind).equals('error')
    expect(exchanges).to.have.length(1)
    expect(exchanges[0].model).equals('claude-haiku-5-5')
    expect(exchanges[0].calls).deep.equals([])
    expect(exchanges[0].error).includes('answered 500')
    expect(exchanges[0].messages.at(-1)?.content).equals('ball')
  })

  it('splits a prompt message that would overflow one journal line', function () {
    const content = 'x'.repeat(30_000)
    const lines = dictationExchangeLines('utt-2', {
      model: 'claude-haiku-5-5',
      messages: [{ role: 'system', content }],
      calls: [],
      said: ''
    })
    const prompts = lines
      .map(
        line =>
          JSON.parse(line) as {
            tag: string
            content?: string
            part?: number
            parts?: number
          }
      )
      .filter(line => line.tag === 'dictation-prompt')
    expect(prompts.length).to.be.greaterThan(1)
    expect(prompts.map(line => line.content).join('')).equals(content)
    expect(prompts[0].parts).equals(prompts.length)
    for (const line of lines) expect(line.length).to.be.below(48_000)
  })
})

describe('dictation interpreter, cache routing', function () {
  it('sends a cache key as xAI’s routing header, and to OpenAI as prompt_cache_key', async function () {
    const xai = provider([call('c1', 'pitch', { call: 'B' })])
    await new Interpretation(
      config(xai.fetch, { cacheKey: 'scorer-1' }),
      'ctx',
      'Ball.'
    ).start()
    expect(xai.sent[0].headers['x-grok-conv-id']).equals('scorer-1')
    expect(xai.sent[0].body).not.to.have.property('prompt_cache_key')
    const openai = provider([call('c1', 'pitch', { call: 'B' })])
    await new Interpretation(
      config(openai.fetch, {
        model: 'gpt-6-luna',
        baseUrl: 'https://api.openai.com/v1',
        cacheKey: 'scorer-1'
      }),
      'ctx',
      'Ball.'
    ).start()
    expect(openai.sent[0].body.prompt_cache_key).equals('scorer-1')
  })

  it('puts the game in the user message for a model that caches only so', async function () {
    const gpt = provider([call('c1', 'pitch', { call: 'B' })])
    await new Interpretation(
      config(gpt.fetch, { gameInUserMessage: true }),
      'Top of the 1st.',
      'Ball.'
    ).start()
    expect(gpt.sent[0].body.messages).deep.equals([
      { role: 'system', content: systemPrompt() },
      {
        role: 'user',
        content: `${gamePrompt('Top of the 1st.')}\n\nTHE SCORER SAID\nBall.`
      }
    ])
  })
})

describe('dictation interpreter, other providers', function () {
  it('adds a model’s own fields to a chat request', async function () {
    const { fetch, sent } = provider([call('c1', 'pitch', { call: 'B' })])
    const turn = await new Interpretation(
      config(fetch, {
        model: 'gpt-6-luna',
        baseUrl: 'https://api.openai.com/v1',
        api: 'chat',
        body: { reasoning_effort: 'none' }
      }),
      'ctx',
      'Ball.'
    ).start()
    expect(turn).deep.equals({
      kind: 'actions',
      actions: [{ type: 'pitch', call: 'B' }],
      dropped: []
    })
    expect(sent[0].url).equals('https://api.openai.com/v1/chat/completions')
    expect(sent[0].body).deep.include({
      model: 'gpt-6-luna',
      tool_choice: 'required',
      reasoning_effort: 'none'
    })
  })

  it('asks Anthropic in its own shape and reads its tool uses', async function () {
    const { fetch, sent } = anthropic([
      { type: 'text', text: 'Scoring it.' },
      { type: 'tool_use', id: 't1', name: 'pitch', input: { call: 'B' } },
      { type: 'tool_use', id: 't2', name: 'pitch', input: { call: 'C' } }
    ])
    const turn = await new Interpretation(
      config(fetch, {
        apiKey: 'anthropic-key',
        model: 'claude-haiku-5-5',
        baseUrl: 'https://api.anthropic.com/v1',
        api: 'messages'
      }),
      'the game',
      'Ball. Called strike.'
    ).start()
    expect(turn).deep.equals({
      kind: 'actions',
      actions: [
        { type: 'pitch', call: 'B' },
        { type: 'pitch', call: 'C' }
      ],
      dropped: []
    })
    const request = sent[0]
    expect(request.url).equals('https://api.anthropic.com/v1/messages')
    expect(request.headers).deep.include({
      'x-api-key': 'anthropic-key',
      'anthropic-version': '2023-06-01'
    })
    // The system prompt is asked to be cached, with the tools before it.
    expect(request.body.system).deep.equals([
      {
        type: 'text',
        text: systemPrompt(),
        cache_control: { type: 'ephemeral' }
      },
      { type: 'text', text: gamePrompt('the game') }
    ])
    expect(request.body.tool_choice).deep.equals({ type: 'any' })
    // Claude Haiku 5.5 refuses a temperature.
    expect(request.body).not.have.property('temperature')
    expect(
      request.body.tools.map((tool: { name: string }) => tool.name)
    ).deep.equals([...ACTION_TYPES, 'askScorer', 'undo'])
    expect(request.body.tools.at(-2).input_schema).deep.equals(
      ASK_SCORER.function.parameters
    )
    expect(request.body.messages).deep.equals([
      { role: 'user', content: 'Ball. Called strike.' }
    ])
  })

  it('carries a question and its answer to Anthropic as a tool use and its result', async function () {
    const { fetch, sent } = anthropic(
      [
        {
          type: 'tool_use',
          id: 'q1',
          name: 'askScorer',
          input: {
            question: 'Which Noah?',
            options: [{ label: 'Noah D.' }, { label: 'Noah K.' }]
          }
        }
      ],
      [{ type: 'tool_use', id: 't1', name: 'pitch', input: { call: 'B' } }]
    )
    const interpretation = new Interpretation(
      config(fetch, { api: 'messages', model: 'claude-haiku-5-5' }),
      'ctx',
      'Noah took ball one.'
    )
    expect(await interpretation.start()).deep.include({
      kind: 'ask',
      question: 'Which Noah?'
    })
    expect(await interpretation.answer(1)).deep.include({ kind: 'actions' })
    expect(sent[1].body.messages).deep.equals([
      { role: 'user', content: 'Noah took ball one.' },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'q1',
            name: 'askScorer',
            input: {
              question: 'Which Noah?',
              options: [{ label: 'Noah D.' }, { label: 'Noah K.' }]
            }
          }
        ]
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'q1', content: 'Noah K.' }
        ]
      }
    ])
  })

  it('passes on what Claude wrote when it used no tool, and reads a bare reply', async function () {
    const { fetch } = anthropic([{ type: 'text', text: 'No play there.' }], [])
    const said = await new Interpretation(
      config(fetch, { api: 'messages' }),
      'ctx',
      'Nice weather.'
    ).start()
    expect(said).deep.equals({
      kind: 'error',
      message: 'Nothing to score in "Nice weather.": No play there.'
    })
    expect(
      await new Interpretation(
        config(fetch, { api: 'messages' }),
        'ctx',
        'Hm.'
      ).start()
    ).deep.equals({ kind: 'error', message: 'Nothing to score in "Hm."' })
  })
})

describe('dictation interpreter, a model that makes one call a reply', function () {
  it('answers each call and asks again until nothing is left', async function () {
    const { fetch, sent } = provider(
      [call('c1', 'pitch', { call: 'B' })],
      [call('c2', 'pitch', { call: 'C' })],
      []
    )
    const turn = await new Interpretation(
      config(fetch, { followUp: true }),
      'ctx',
      'Ball, called strike.'
    ).start()
    expect(turn).deep.equals({
      kind: 'actions',
      actions: [
        { type: 'pitch', call: 'B' },
        { type: 'pitch', call: 'C' }
      ],
      dropped: []
    })
    expect(sent.map(each => each.body.tool_choice)).deep.equals([
      'required',
      'auto',
      'auto'
    ])
    expect(sent[1].body.messages.slice(3)).deep.equals([
      {
        role: 'assistant',
        content: null,
        tool_calls: [call('c1', 'pitch', { call: 'B' })]
      },
      {
        role: 'tool',
        tool_call_id: 'c1',
        content: followUp([{ type: 'pitch', call: 'B' }])
      }
    ])
  })

  it('keeps what came before a question, and adds the answer to it', async function () {
    const { fetch } = provider(
      [call('c1', 'pitch', { call: 'B' })],
      [
        call('q1', 'askScorer', {
          question: 'Which Noah?',
          options: [
            {
              label: 'Noah D.',
              actions: [
                {
                  type: 'baseRunning',
                  kind: 'steal',
                  runner: tagOf(4),
                  to: '2B'
                }
              ]
            },
            { label: 'Noah K.' }
          ]
        })
      ]
    )
    const interpretation = new Interpretation(
      config(fetch, { followUp: true }),
      `On first: Noah D. #4 ${writtenTag(4)}.`,
      'Ball, and Noah stole second.'
    )
    expect(await interpretation.start()).deep.include({ kind: 'ask' })
    expect(await interpretation.answer(0)).deep.equals({
      kind: 'actions',
      actions: [
        { type: 'pitch', call: 'B' },
        { type: 'baseRunning', kind: 'steal', runner: 4, to: '2B' }
      ],
      dropped: []
    })
  })

  it('keeps no closePlay and no runner move twice, and ends on a round with nothing new', async function () {
    const steal = {
      type: 'baseRunning',
      kind: 'steal',
      runner: 3,
      to: '3B'
    }
    const said = { ...steal, runner: tagOf(3) }
    const { fetch, sent } = provider(
      [
        call('c1', 'baseRunning', said),
        call('c2', 'gameFlow', { kind: 'closePlay' })
      ],
      [
        call('c3', 'baseRunning', said),
        call('c4', 'gameFlow', { kind: 'closePlay' })
      ],
      [call('c5', 'pitch', { call: 'B' })]
    )
    const turn = await new Interpretation(
      config(fetch, { followUp: true }),
      `On second: Ian K. #9 ${writtenTag(3)}.`,
      'And he steals third.'
    ).start()
    expect(turn).deep.equals({ kind: 'actions', actions: [steal], dropped: [] })
    expect(sent).to.have.length(2)
    // The model is told what it said: the runner by his tag.
    expect(sent[1].body.messages.at(-2)?.content).includes(
      `"runner":"${tagOf(3)}"`
    )
  })

  it('keeps the at-bat in progress on a said end of the half, as the button does', async function () {
    const { fetch } = provider(
      [call('c1', 'gameFlow', { kind: 'endHalf' })],
      []
    )
    const turn = await new Interpretation(
      config(fetch, { followUp: true }),
      '',
      "That's the end of the half."
    ).start()
    expect(turn).deep.equals({
      kind: 'actions',
      actions: [{ type: 'gameFlow', kind: 'endHalf', keepAtBat: true }],
      dropped: []
    })
  })

  it('tells the model everything recorded so far, so a call said twice counts', async function () {
    const { fetch, sent } = provider(
      [call('c1', 'pitch', { call: 'B' })],
      [call('c2', 'pitch', { call: 'B' })],
      [call('c3', 'pitch', { call: 'S' })],
      []
    )
    expect(
      await new Interpretation(
        config(fetch, { followUp: true }),
        'ctx',
        'Ball, ball, swinging strike.'
      ).start()
    ).deep.equals({
      kind: 'actions',
      actions: [
        { type: 'pitch', call: 'B' },
        { type: 'pitch', call: 'B' },
        { type: 'pitch', call: 'S' }
      ],
      dropped: []
    })
    expect(sent[2].body.messages.at(-1)).deep.equals({
      role: 'tool',
      tool_call_id: 'c2',
      content: followUp([
        { type: 'pitch', call: 'B' },
        { type: 'pitch', call: 'B' }
      ])
    })
  })

  it('keeps a runner move once, whatever fielders a repeat names', async function () {
    const out = (fielders: number[]): object =>
      call('m', 'runnerMovement', {
        runner: tagOf(1),
        to: '1B',
        out: true,
        fielders: fielders.map(tagOf)
      })
    const { fetch, sent } = provider([out([13, 12])], [out([13, 12, 12])], [])
    const turn = await new Interpretation(
      config(fetch, { followUp: true }),
      [1, 12, 13].map(writtenTag).join(' '),
      'Six four three.'
    ).start()
    expect(turn.kind === 'actions' && turn.actions).deep.equals([
      {
        type: 'runnerMovement',
        runner: 1,
        to: '1B',
        out: true,
        fielders: [13, 12]
      }
    ])
    expect(sent).to.have.length(2)
  })

  it('stops asking after a few rounds', async function () {
    const replies = Array.from({ length: MAX_FOLLOW_UPS + 3 }, (_, n) => [
      call(`c${n}`, 'pitch', { call: n % 2 === 0 ? 'B' : 'C' })
    ])
    const { fetch, sent } = provider(...replies)
    const turn = await new Interpretation(
      config(fetch, { followUp: true }),
      'ctx',
      'Ball.'
    ).start()
    expect(sent).to.have.length(MAX_FOLLOW_UPS + 1)
    expect(turn.kind === 'actions' && turn.actions.length).equals(
      MAX_FOLLOW_UPS + 1
    )
  })
})

describe('dictation interpreter, undo', function () {
  it('takes back the last thing scored, alone or before what follows', async function () {
    const alone = provider([call('u1', 'undo', {})])
    expect(
      await new Interpretation(config(alone.fetch), 'ctx', 'Undo that.').start()
    ).deep.equals({ kind: 'actions', actions: [], dropped: [], undo: true })
    expect(
      alone.sent[0].body.tools.map(tool => tool.function.name).slice(-2)
    ).deep.equals(['askScorer', 'undo'])
    const then = provider([
      call('u1', 'undo', {}),
      call('c1', 'pitch', { call: 'C' })
    ])
    expect(
      await new Interpretation(
        config(then.fetch),
        'ctx',
        'Scratch that, it was a called strike.'
      ).start()
    ).deep.equals({
      kind: 'actions',
      actions: [{ type: 'pitch', call: 'C' }],
      dropped: [],
      undo: true
    })
  })

  it('takes back the last play when the sentence opens by taking it back, though the model left out undo', async function () {
    for (const words of [
      'Scratch that, it was a called strike.',
      'Undo that last pitch, ball.',
      'Take that back, it was a strike.',
      'Scratch the last pitch, called strike.'
    ]) {
      const left = provider([call('c1', 'pitch', { call: 'C' })])
      expect(
        await new Interpretation(config(left.fetch), 'ctx', words).start(),
        words
      ).deep.equals({
        kind: 'actions',
        actions: [{ type: 'pitch', call: 'C' }],
        dropped: [],
        undo: true
      })
    }
    // A take-back later in the sentence corrects its own words, a scratch
    // hit is a play, and "never mind" is left to the model.
    for (const words of [
      'Ball, no, scratch that, called strike.',
      'Scratch single to third.',
      'Never mind, called strike.'
    ]) {
      const plain = provider([call('c1', 'pitch', { call: 'C' })])
      expect(
        await new Interpretation(config(plain.fetch), 'ctx', words).start(),
        words
      ).not.to.have.property('undo')
    }
  })

  it('keeps an undo said in other take-back words', async function () {
    for (const words of [
      'Strike that, it was a foul ball.',
      'Go back one, that was a strike.',
      'Remove that last pitch.',
      'Undue that last play.'
    ]) {
      const kept = provider([call('u1', 'undo', {})])
      expect(
        await new Interpretation(config(kept.fetch), 'ctx', words).start(),
        words
      ).deep.include({ undo: true })
    }
  })

  it('reads calls written as text beside an undo the words did not ask for', async function () {
    const stub = provider({
      status: 200,
      text: JSON.stringify({
        choices: [
          {
            message: {
              content: '{"name": "pitch", "parameters": {"call": "B"}}',
              tool_calls: [call('u1', 'undo', {})]
            }
          }
        ]
      })
    })
    expect(
      await new Interpretation(config(stub.fetch), 'ctx', 'Ball four.').start()
    ).deep.equals({
      kind: 'actions',
      actions: [{ type: 'pitch', call: 'B' }],
      dropped: []
    })
  })

  it('ignores an undo the words did not ask for', async function () {
    const stray = provider([call('u1', 'undo', {})])
    const turn = await new Interpretation(
      config(stray.fetch),
      'ctx',
      'Double to right center.'
    ).start()
    expect(turn.kind).equals('error')
    expect(turn.kind === 'error' && turn.message).includes(
      'An undo the words did not ask for was ignored'
    )
  })

  it('offers undo to Anthropic too, and counts it once in a follow-up round', async function () {
    const { fetch, sent } = anthropic([
      { type: 'tool_use', id: 'u1', name: 'undo', input: {} }
    ])
    expect(
      await new Interpretation(
        config(fetch, { api: 'messages' }),
        'ctx',
        'Undo.'
      ).start()
    ).deep.include({ undo: true })
    expect(sent[0].body.tools.at(-1)).deep.equals({
      name: 'undo',
      description: UNDO.function.description,
      input_schema: UNDO.function.parameters
    })
    const twice = provider([call('u1', 'undo', {})], [call('u2', 'undo', {})])
    await new Interpretation(
      config(twice.fetch, { followUp: true }),
      'ctx',
      'Undo.'
    ).start()
    expect(twice.sent).to.have.length(2)
  })
})

describe('dictation interpreter, roster commands', function () {
  const rosterTools = rosterToolSchema(BASEBALL_GAME_RULES)
  const ball = { type: 'pitch', call: 'B' }
  // As said: number 3, with no team named; and Betts by name.
  const atThird = {
    type: 'setPositions',
    places: [{ player: { jersey: '3' }, position: '3B' }]
  }
  const pinchHitter = {
    type: 'pinchHitter' as const,
    player: { name: 'Betts' }
  }

  it('offers a scope’s roster tools beside its scoring tools, to either provider', async function () {
    const stub = provider([
      call('c1', 'pinchHitter', { player: { name: 'Betts' } })
    ])
    await new Interpretation(
      config(stub.fetch, { tools: [], rosterTools }),
      'c',
      'Betts pinch hits'
    ).start()
    expect(stub.sent[0].body.tools.map(t => t.function.name)).deep.equals([
      ...ROSTER_COMMAND_TYPES,
      'askScorer',
      'undo'
    ])
    const claude = anthropic([
      {
        type: 'tool_use',
        id: 't1',
        name: 'pinchHitter',
        input: { player: { name: 'Betts' } }
      }
    ])
    const turn = await new Interpretation(
      config(claude.fetch, {
        baseUrl: 'https://api.anthropic.com/v1',
        api: 'messages',
        rosterTools
      }),
      'c',
      'Betts pinch hits'
    ).start()
    expect(
      claude.sent[0].body.tools.map((tool: { name: string }) => tool.name)
    ).deep.equals([
      ...ACTION_TYPES,
      ...ROSTER_COMMAND_TYPES,
      'askScorer',
      'undo'
    ])
    expect(turn).deep.equals({
      kind: 'actions',
      actions: [],
      roster: [pinchHitter],
      dropped: []
    })
  })

  it('returns roster tool calls as said commands, in order, and drops one that does not clean', async function () {
    const stub = provider([
      call('c1', 'setPositions', {
        places: [{ player: { jersey: '3' }, position: '3B' }]
      }),
      call('c2', 'setPositions', { side: 'both', places: [] }),
      call('c3', 'placeInLineup', 'not json'),
      call('c4', 'placeInLineup', {
        side: 'home',
        places: [{ player: { jersey: '6', name: 'Soto' }, slot: 'end' }]
      }),
      // An id is no player as said.
      call('c5', 'pinchHitter', { player: 12 })
    ])
    const turn = await new Interpretation(
      config(stub.fetch, { rosterTools }),
      'c',
      'Number 3 subs in at third base, and the Hosts’ Soto, six, bats last'
    ).start()
    expect(turn).deep.equals({
      kind: 'actions',
      actions: [],
      roster: [
        atThird,
        {
          type: 'placeInLineup',
          side: 'home',
          places: [{ player: { jersey: '6', name: 'Soto' }, slot: 'end' }]
        }
      ],
      dropped: [
        {
          code: 'malformed',
          message:
            'setPositions: Expected one of: "away" | "home", got "both" at .side'
        },
        {
          code: 'malformed',
          message: 'placeInLineup: arguments are not an object'
        },
        {
          code: 'malformed',
          message: 'pinchHitter: Expected an object, got 12 at .player'
        }
      ]
    })
  })

  it('says why when no roster call cleans', async function () {
    const stub = provider([call('c1', 'pinchHitter', { player: 'Betts' })])
    const turn = await new Interpretation(
      config(stub.fetch, { rosterTools }),
      'c',
      'Betts pinch hits'
    ).start()
    expect(turn.kind).equals('error')
    expect(turn.kind === 'error' && turn.message).match(
      /^Nothing usable came back: pinchHitter: /
    )
  })

  it('reads a roster tool the scope does not offer as an unknown action', async function () {
    const stub = provider([
      call('c1', 'pinchHitter', { player: { name: 'Betts' } }),
      call('c2', 'pitch', { call: 'B' })
    ])
    const turn = await new Interpretation(
      config(stub.fetch),
      'c',
      'ball'
    ).start()
    expect(turn.kind === 'actions' && turn.actions).deep.equals([ball])
    expect(turn.kind === 'actions' && turn.roster).equals(undefined)
    expect(turn.kind === 'actions' && turn.dropped[0].code).equals(
      'unknownAction'
    )
  })

  it('passes a sentence of both kinds through, for the client to refuse', async function () {
    const stub = provider([
      call('c1', 'pitch', { call: 'B' }),
      call('c2', 'pinchHitter', { player: { name: 'Betts' } })
    ])
    const turn = await new Interpretation(
      config(stub.fetch, { rosterTools }),
      'c',
      'Ball, and Betts pinch hits'
    ).start()
    expect(turn).deep.equals({
      kind: 'actions',
      actions: [ball],
      roster: [pinchHitter],
      dropped: []
    })
  })

  it('reads roster calls a model wrote out as text', async function () {
    const said =
      '{"name": "pinchHitter", "parameters": {"player": {"name": "Betts"}}}'
    const fetchText = (async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: said } }] }),
        { status: 200 }
      )) as unknown as typeof fetch
    const turn = await new Interpretation(
      config(fetchText, { rosterTools }),
      'c',
      'Betts pinch hits'
    ).start()
    expect(turn.kind === 'actions' && turn.roster).deep.equals([pinchHitter])
  })

  it('tells a follow-up model the commands recorded so far', async function () {
    const { fetch, sent } = provider(
      [call('c1', 'pinchHitter', { player: { name: 'Betts' } })],
      []
    )
    const turn = await new Interpretation(
      config(fetch, { followUp: true, rosterTools }),
      'c',
      'Betts pinch hits'
    ).start()
    expect(turn.kind === 'actions' && turn.roster).deep.equals([pinchHitter])
    expect(sent[1].body.messages.at(-1)).deep.equals({
      role: 'tool',
      tool_call_id: 'c1',
      content: followUp([pinchHitter])
    })
  })

  it('tells the model to report a roster change as said, and to leave finding the player to the screen', function () {
    const system = systemPrompt()
    expect(system).includes('\nROSTER\n')
    expect(system).match(
      /Report each player just as the scorer said him: a number as jersey, in\s+digits \("number 3" is jersey "3"\), a name as name/
    )
    expect(system).match(
      /Never add a name or a number the scorer did not say, and never give a\s+tag/
    )
    expect(system).match(/A new player joins only through addPlayer/)
    expect(system).match(/Give side only when the scorer says the team/)
    expect(system).match(
      /even when both teams have the name or number: the\s+screen takes a defensive change from the team in the field/
    )
    expect(system).match(
      /Never call askScorer about a roster change, whatever the rules above say\s+about asking: not which team, not which player, not whether to add him/
    )
    expect(system).match(
      /With Mike T\. and Mike B\. listed, "Mike Trout pitches" is setPositions with\s+name "Mike Trout": no question/
    )
    expect(system).match(/Report a name even when ROSTERS shows nobody by it/)
    expect(system).match(
      /The screen finds the\s+player, and asks the scorer\s+itself/
    )
    expect(system).match(/"moves to short" — is setPositions\. Place only/)
    expect(system).match(
      /A\s+pinch hitter or a pinch runner is the one who comes in/
    )
    expect(system).match(/The runner he replaces is named by base alone/)
    expect(system).includes('"forth" is fourth')
    expect(system).match(
      /"Set this lineup" followed by names is setLineup with every name, in the\s+order said/
    )
    expect(system).includes(
      'A sentence carries roster changes or scoring actions, never both.'
    )
    expect(system).includes('Add Jarrett to the lineup')
    expect(system).includes('name "Jared Hale"')
    expect(system).includes('Substitute A for B in the lineup')
    expect(system).includes('the team ROSTERS lists A on')
    // Nothing tells it to find a player's team or id itself.
    expect(system).not.match(/draws on|team is open|one option for each team/)
    expect(ASK_SCORER.function.description).includes(
      'Never about a roster change: the screen finds its players.'
    )
  })

  describe('a question about a roster change', function () {
    const which = (more: Record<string, unknown> = {}): object =>
      call('q1', 'askScorer', {
        question: 'Which number 3?',
        options: [{ label: 'Visitors' }, { label: 'Hosts' }],
        ...more
      })

    it('is turned back to the model once, which then reports the change as said', async function () {
      const stub = provider(
        [which({ about: 'roster' })],
        [call('c2', 'setPositions', atThird)]
      )
      const turn = await new Interpretation(
        config(stub.fetch, { rosterTools }),
        'c',
        'Number 3 subs in at third base'
      ).start()
      expect(turn).deep.equals({
        kind: 'actions',
        actions: [],
        roster: [atThird],
        dropped: []
      })
      expect(stub.sent).to.have.length(2)
      expect(stub.sent[1].body.messages.slice(-2)).deep.equals([
        {
          role: 'assistant',
          content: null,
          tool_calls: [which({ about: 'roster' })]
        },
        { role: 'tool', tool_call_id: 'q1', content: ROSTER_NOT_ASKED }
      ])
      // It must answer with a call.
      expect(stub.sent[1].body.tool_choice).equals('required')
    })

    it('is any question in the roster scope, and one whose options carry a roster change, ids and all', async function () {
      const scope = provider([which()], [call('c2', 'setPositions', atThird)])
      const sheet = await new Interpretation(
        config(scope.fetch, { tools: [], rosterTools }),
        'c',
        'Number 3 plays third'
      ).start()
      expect(sheet.kind === 'actions' && sheet.roster).deep.equals([atThird])
      const carried = provider(
        [
          which({
            options: [
              {
                label: 'Visitors',
                actions: [
                  {
                    type: 'setPositions',
                    side: 'away',
                    places: [{ player: 4, position: '3B' }]
                  }
                ]
              },
              { label: 'Hosts' }
            ]
          })
        ],
        [call('c2', 'setPositions', atThird)]
      )
      const scoring = await new Interpretation(
        config(carried.fetch, { rosterTools }),
        'c',
        'Number 3 subs in at third base'
      ).start()
      expect(scoring.kind === 'actions' && scoring.roster).deep.equals([
        atThird
      ])
    })

    it('goes to the scorer when asked again, and a play’s question goes at once', async function () {
      const twice = provider(
        [which({ about: 'roster' })],
        [which({ about: 'roster' })]
      )
      const again = await new Interpretation(
        config(twice.fetch, { rosterTools }),
        'c',
        'Number 3 subs in at third base'
      ).start()
      expect(again).deep.include({ kind: 'ask', question: 'Which number 3?' })
      expect(twice.sent).to.have.length(2)
      const play = provider([which({ about: 'play' })])
      expect(
        await new Interpretation(
          config(play.fetch, { rosterTools }),
          'c',
          'Number 3 was picked off'
        ).start()
      ).deep.include({ kind: 'ask' })
      expect(play.sent).to.have.length(1)
      // Without roster tools, a question is never turned back.
      const plays = provider([which({ about: 'roster' })])
      expect(
        await new Interpretation(config(plays.fetch), 'c', 'x').start()
      ).deep.include({ kind: 'ask' })
    })

    it('is told apart by the model, in askScorer’s about', function () {
      const { parameters } = ASK_SCORER.function as {
        parameters: {
          required: string[]
          properties: Record<string, { enum?: string[] }>
        }
      }
      expect(parameters.required).deep.equals(['about', 'question', 'options'])
      expect(parameters.properties.about.enum).deep.equals(['play', 'roster'])
    })
  })

  describe('askScorer', function () {
    const ask = (options: unknown): object =>
      call('q1', 'askScorer', { question: 'Which number 3?', options })
    const awayAtThird = { ...atThird, side: 'away' }
    const homeAtThird = { ...atThird, side: 'home' }

    // Asked a second time: the first is turned back to the model.
    it('lets an option carry roster commands, and keeps them only when all clean', async function () {
      const options = [
        { label: 'Home #3', actions: [homeAtThird] },
        { label: 'Away #3', actions: [awayAtThird] },
        { label: 'Both kinds', actions: [ball, pinchHitter] },
        {
          label: 'Half good',
          actions: [homeAtThird, { type: 'setPositions', side: 'home' }]
        },
        { label: 'By id', actions: [{ type: 'pinchHitter', player: 12 }] }
      ]
      const stub = provider([ask(options)], [ask(options)])
      const turn = await new Interpretation(
        config(stub.fetch, { rosterTools }),
        'c',
        'Number 3 subs in at third base'
      ).start()
      expect(turn).deep.equals({
        kind: 'ask',
        question: 'Which number 3?',
        options: [
          { label: 'Home #3', roster: [homeAtThird] },
          { label: 'Away #3', roster: [awayAtThird] },
          { label: 'Both kinds', actions: [ball], roster: [pinchHitter] },
          { label: 'Half good' },
          { label: 'By id' }
        ]
      })
    })

    it('answers with an option’s roster commands and calls nobody', async function () {
      const options = [
        { label: 'Home #3', actions: [homeAtThird] },
        { label: 'Away #3', actions: [awayAtThird] }
      ]
      const stub = provider([ask(options)], [ask(options)])
      const it = new Interpretation(
        config(stub.fetch, { rosterTools }),
        'c',
        'Number 3 subs in at third base'
      )
      await it.start()
      expect(await it.answer(1)).deep.equals({
        kind: 'actions',
        actions: [],
        roster: [awayAtThird],
        dropped: []
      })
      expect(stub.sent).to.have.length(2)
    })
  })
})

describe('dictation interpreter, player tags', function () {
  const GAME = `On first: Ian K. #4 ${writtenTag(4)}. On second: Joe B. #9 ${writtenTag(3)}.\nFielders: SS Noah D. #5 ${writtenTag(14)}, 3B Liam O. #6 ${writtenTag(15)}.`
  const steal = (runner: unknown, to = '3B'): object =>
    call(`s${String(runner)}`, 'baseRunning', { kind: 'steal', runner, to })

  it('reads each player back from his tag, and hands the client ids', async function () {
    const stub = provider([
      steal(tagOf(3)),
      steal(tagOf(4).toLowerCase(), '2B'),
      call('f', 'fieldingPlay', {
        fielders: [tagOf(14), tagOf(15)],
        error: tagOf(15)
      }),
      call('w', 'batteryEvent', {
        kind: 'wild_pitch',
        advances: [{ runner: tagOf(3), to: 'home' }]
      })
    ])
    const turn = await new Interpretation(
      config(stub.fetch),
      GAME,
      'Double steal, then a wild pitch'
    ).start()
    expect(turn).deep.equals({
      kind: 'actions',
      actions: [
        { type: 'baseRunning', kind: 'steal', runner: 3, to: '3B' },
        { type: 'baseRunning', kind: 'steal', runner: 4, to: '2B' },
        { type: 'fieldingPlay', fielders: [14, 15], error: 15 },
        {
          type: 'batteryEvent',
          kind: 'wild_pitch',
          advances: [{ runner: 3, to: 'home' }]
        }
      ],
      dropped: []
    })
    // The model reads tags, never ids.
    const game = stub.sent[0].body.messages[1].content ?? ''
    expect(game).includes(`Joe B. #9 (tag ${tagOf(3)})`)
    expect(game).not.match(/\bid\b/)
  })

  it('drops a call that names a player by a number, a base or a tag the game does not give', async function () {
    const stub = provider([
      steal(3),
      steal('3'),
      steal('3B'),
      steal(tagOf(5)),
      steal(tagOf(3))
    ])
    const turn = await new Interpretation(
      config(stub.fetch),
      GAME,
      'He steals third'
    ).start()
    expect(turn.kind === 'actions' && turn.actions).deep.equals([
      { type: 'baseRunning', kind: 'steal', runner: 3, to: '3B' }
    ])
    // A tag is never repeated to the scorer, not even one of nobody.
    expect(turn.kind === 'actions' && turn.dropped).deep.equals([
      ...[3, '3', '3B'].map(runner => ({
        code: 'unknownPlayer',
        message: `the steal — the runner ${JSON.stringify(runner)} is no player in the game`
      })),
      {
        code: 'unknownPlayer',
        message: 'the steal — the runner is no player in the game'
      }
    ])
  })

  it('reads a fielder said by his position as the player the game lists there, and never a runner', async function () {
    const stub = provider([
      call('b', 'ballInPlay', {
        contact: 'swing',
        trajectory: 'line_drive',
        direction: 'left',
        fielder: 'LF'
      }),
      call('r', 'result', { eventType: 'single' }),
      call('m', 'runnerMovement', {
        runner: tagOf(3),
        to: 'home',
        fielders: ['the left fielder', 'C']
      }),
      steal('SS', '2B')
    ])
    const turn = await new Interpretation(
      config(stub.fetch),
      `${GAME.slice(0, -1)}, LF Max S. #7 ${writtenTag(16)}, C nobody.`,
      'Single to left. Fielded by the left fielder. The runner at second scored.'
    ).start()
    expect(turn.kind === 'actions' && turn.actions).deep.equals([
      {
        type: 'ballInPlay',
        contact: 'swing',
        trajectory: 'line_drive',
        direction: 'left',
        fielder: 16
      },
      { type: 'result', eventType: 'single' }
    ])
    // Nobody catches, and a position names no runner: each said plainly.
    expect(turn.kind === 'actions' && turn.dropped).deep.equals([
      {
        code: 'unknownPlayer',
        message: `the runner's move — a fielder "C" is no player in the game`
      },
      {
        code: 'unknownPlayer',
        message: 'the steal — the runner "SS" is no player in the game'
      }
    ])
  })

  it('names the players of a question and its labels, and never shows the scorer a tag', async function () {
    const stub = provider([
      call('q1', 'askScorer', {
        about: 'play',
        question: `Did ${tagOf(4)} steal, or Joe B. ${writtenTag(3)}?`,
        options: [
          {
            label: `Yes, ${tagOf(4)} steals second`,
            actions: [
              { type: 'baseRunning', kind: 'steal', runner: tagOf(4), to: '2B' }
            ]
          },
          { label: `${tagOf(3)} (Joe B.) steals third` },
          { label: `Double steal: [${tagOf(3)}] and (${tagOf(4)})` },
          { label: `No, ${tagOf(9)} stays` },
          { label: writtenTag(9) }
        ]
      })
    ])
    expect(
      await new Interpretation(
        config(stub.fetch),
        GAME,
        'And he steals.'
      ).start()
    ).deep.equals({
      kind: 'ask',
      question: 'Did Ian K. steal, or Joe B.?',
      options: [
        {
          label: 'Yes, Ian K. steals second',
          actions: [{ type: 'baseRunning', kind: 'steal', runner: 4, to: '2B' }]
        },
        { label: 'Joe B. steals third' },
        { label: 'Double steal: Joe B. and Ian K.' },
        { label: 'No, stays' }
      ]
    })
  })

  it("replaces a runner's move the model sent again after its own undo", async function () {
    const stub = provider([
      call('m1', 'runnerMovement', { runner: tagOf(4), to: '2B' }),
      call('u1', 'undo', {}),
      call('m2', 'runnerMovement', { runner: tagOf(4), to: '3B' })
    ])
    const turn = await new Interpretation(
      config(stub.fetch),
      GAME,
      'He goes first to third'
    ).start()
    expect(turn.kind === 'actions' && turn.actions).deep.equals([
      { type: 'runnerMovement', runner: 4, to: '3B' }
    ])
  })

  it('keeps a relay to the fielding side when GAME lists the whole defense', async function () {
    const positions = ['P', 'C', '1B', '2B', 'SS', '3B', 'LF', 'CF', 'RF']
    const whole = `At bat: Alex L. #1 ${writtenTag(1)}.\nFielders: ${positions
      .map(
        (position, index) =>
          `${position} F${index} #${index} ${writtenTag(10 + index)}`
      )
      .join(', ')}.`
    const move = (): object =>
      call('m', 'runnerMovement', {
        runner: tagOf(1),
        to: '1B',
        fielders: [tagOf(15), tagOf(1), tagOf(12)]
      })
    const turn = await new Interpretation(
      config(provider([move()]).fetch),
      whole,
      'The batter is safe at first'
    ).start()
    // A relay with a player off the defense is none: the screen finds it.
    expect(turn.kind === 'actions' && turn.actions).deep.equals([
      { type: 'runnerMovement', runner: 1, to: '1B' }
    ])
    // A fielding play keeps its fielders when none of them is a defender.
    const play = await new Interpretation(
      config(
        provider([
          call('f', 'fieldingPlay', { fielders: [tagOf(1)], error: tagOf(1) })
        ]).fetch
      ),
      whole,
      'Error'
    ).start()
    expect(play.kind === 'actions' && play.actions).deep.equals([
      { type: 'fieldingPlay', fielders: [1], error: 1 }
    ])
    // With part of the defense, the relay is the model's.
    const part = await new Interpretation(
      config(
        provider([
          call('m', 'runnerMovement', {
            runner: tagOf(4),
            to: '2B',
            fielders: [tagOf(14), tagOf(3), tagOf(15)]
          })
        ]).fetch
      ),
      GAME,
      'He is safe at second'
    ).start()
    expect(part.kind === 'actions' && part.actions).deep.equals([
      { type: 'runnerMovement', runner: 4, to: '2B', fielders: [14, 3, 15] }
    ])
  })

  it('reads a player the model wrote by his whole name as his tag', async function () {
    const stub = provider([
      steal('ian k.', '2B'),
      call('f', 'fieldingPlay', { fielders: ['Noah D.', tagOf(15)] })
    ])
    expect(
      await new Interpretation(
        config(stub.fetch),
        GAME,
        'He steals second, short to third'
      ).start()
    ).deep.equals({
      kind: 'actions',
      actions: [
        { type: 'baseRunning', kind: 'steal', runner: 4, to: '2B' },
        { type: 'fieldingPlay', fielders: [14, 15] }
      ],
      dropped: []
    })
  })

  it('leaves a ball’s call alone when a player is written as the same letter', async function () {
    // A one-word name is written as its initial (develop 811093a96).
    const game = `At bat: B #1 ${writtenTag(1)}.\nFielders: P F0 #0 ${writtenTag(10)}.`
    const stub = provider([call('p', 'pitch', { call: 'B' })])
    expect(
      await new Interpretation(config(stub.fetch), game, 'Ball one').start()
    ).deep.equals({
      kind: 'actions',
      actions: [{ type: 'pitch', call: 'B' }],
      dropped: []
    })
  })

  it('names the players of what a model wrote in place of a call', async function () {
    const fetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: `Cannot tell whether ${tagOf(4)} or ${writtenTag(9)} ran.`
              }
            }
          ]
        }),
        { status: 200 }
      )) as typeof globalThis.fetch
    expect(
      await new Interpretation(config(fetch), GAME, 'He ran').start()
    ).deep.equals({
      kind: 'error',
      message:
        'Nothing to score in "He ran": Cannot tell whether Ian K. or ran.'
    })
  })

  it('reads an option’s players from their tags, and keeps an option naming nobody as its label', async function () {
    const stub = provider([
      call('q1', 'askScorer', {
        question: 'Who stole?',
        options: [
          {
            label: `Joe B. ${writtenTag(3)}`,
            actions: [
              { type: 'baseRunning', kind: 'steal', runner: tagOf(3), to: '3B' }
            ]
          },
          {
            label: 'Ian K.',
            actions: [
              { type: 'baseRunning', kind: 'steal', runner: 4, to: '2B' }
            ]
          }
        ]
      })
    ])
    expect(
      await new Interpretation(config(stub.fetch), GAME, 'He stole').start()
    ).deep.equals({
      kind: 'ask',
      question: 'Who stole?',
      options: [
        {
          label: 'Joe B.',
          actions: [{ type: 'baseRunning', kind: 'steal', runner: 3, to: '3B' }]
        },
        { label: 'Ian K.' }
      ]
    })
  })

  it('tags the players of an older app’s game, which named them by id', async function () {
    expect(withTags('Batter: Ian K. #4 (id 4). Pitcher: X (id 99999).')).equals(
      `Batter: Ian K. #4 ${writtenTag(4)}. Pitcher: X (id 99999).`
    )
    const stub = provider([steal(tagOf(3))])
    const turn = await new Interpretation(
      config(stub.fetch),
      'On second: Joe B. #9 (id 3).',
      'He steals third'
    ).start()
    expect(turn.kind === 'actions' && turn.actions).deep.equals([
      { type: 'baseRunning', kind: 'steal', runner: 3, to: '3B' }
    ])
    expect(stub.sent[0].body.messages[1].content).equals(
      `GAME\nOn second: Joe B. #9 ${writtenTag(3)}.`
    )
  })

  it('tells a follow-up model what it reported, each player by his tag', function () {
    const said = { type: 'pinchRunner', player: { name: 'Soto' }, base: '2B' }
    expect(
      followUp([
        { type: 'baseRunning', kind: 'steal', runner: 3, to: '3B' },
        said as unknown as SaidRosterCommand
      ])
    ).includes(
      `[{"type":"baseRunning","kind":"steal","runner":"${tagOf(3)}","to":"3B"},${JSON.stringify(said)}]`
    )
  })
})

describe('where the ball went and the pitch, in the prompt', function () {
  it('teaches a sentence only the sections its words call for', async function () {
    const sent = async (transcript: string): Promise<string> => {
      const stub = provider([call('c1', 'pitch', { call: 'B' })])
      await new Interpretation(config(stub.fetch), 'ctx', transcript).start()
      return stub.sent[0].body.messages
        .map(message => message.content ?? '')
        .join('\n')
    }
    expect(systemPrompt()).not.includes(PITCH_INSTRUCTIONS)
    expect(systemPrompt()).not.includes(BALL_PLACE_INSTRUCTIONS)
    const plain = await sent(
      "Ground ball to the third baseman for a fielder's choice."
    )
    expect(plain).not.includes(PITCH_INSTRUCTIONS)
    expect(plain).not.includes(BALL_PLACE_INSTRUCTIONS)
    const ball = await sent('Bloop single to center.')
    expect(ball).includes(BALL_PLACE_INSTRUCTIONS)
    expect(ball).not.includes(PITCH_INSTRUCTIONS)
    // Both, the pitch first, after the game and its rules.
    const both = await sent('Slider, fouled deep down the line.')
    expect(both.indexOf(PITCH_INSTRUCTIONS)).greaterThan(both.indexOf('GAME\n'))
    expect(both.indexOf(BALL_PLACE_INSTRUCTIONS)).greaterThan(
      both.indexOf(PITCH_INSTRUCTIONS)
    )
    // Every sentence the live tests place calls for its own section.
    for (const example of placePhrases)
      expect(placeSections(example.said), example.said).includes(
        example.kind === 'pitch' ? PITCH_INSTRUCTIONS : BALL_PLACE_INSTRUCTIONS
      )
    // Every sentence a section works calls for that section.
    for (const [section, lines] of [
      [PITCH_INSTRUCTIONS, PITCH_INSTRUCTIONS],
      [BALL_PLACE_INSTRUCTIONS, BALL_PLACE_INSTRUCTIONS]
    ])
      for (const [, line] of lines.matchAll(/"([^"]+[.!?])"/g))
        expect(placeSections(line), line).includes(section)
    // A ball in play, a throw or a change of players says nothing of a pitch.
    for (const plain of [
      'Single up the middle.',
      'High fly ball to center, caught.',
      'Low line drive to short, he snags it.',
      'He misses the tag, safe at second.',
      'The throw gets away, runner to third.',
      'Casey tags up and takes third.',
      'Pitching change, Remy comes in.',
      'Lineup change: Sol bats for Remy.',
      'Inside-the-park home run.',
      'Highlight-reel catch by the center fielder.',
      'Swinging bunt down the third base line, thrown out.',
      'Pop up behind the plate, the catcher chases it down and makes the catch.',
      'Grounder up the middle, missed by the shortstop, single.',
      'Fly ball to center, Jones tags up, called safe at third.',
      'Taken down the line, double.'
    ])
      expect(placeSections(plain), plain).not.includes(PITCH_INSTRUCTIONS)
    // A loop is a bloop, whole words only; every other word a prefix.
    for (const ball of [
      'Loop single to center.',
      'A looper to right, it falls in.',
      'Looping fly to left, it drops.',
      'He loops one into center for a single.',
      'Looped into right, it drops.',
      'He fouls it off down the left side.',
      'Fouled off down the right field line.'
    ])
      expect(placeSections(ball), ball).includes(BALL_PLACE_INSTRUCTIONS)
    expect(placeSections('He loops the lineup.')).not.includes(
      BALL_PLACE_INSTRUCTIONS
    )
  })

  it('offers where a ball and a pitch went only beside their sections', async function () {
    const fields = async (
      transcript: string
    ): Promise<Record<string, string[]>> => {
      const stub = provider([call('c1', 'pitch', { call: 'B' })])
      await new Interpretation(config(stub.fetch), 'ctx', transcript).start()
      const tools = stub.sent[0].body.tools as Array<{
        function: { name: string; parameters: { properties?: object } }
      }>
      return Object.fromEntries(
        tools
          .filter(tool => ['pitch', 'ballInPlay'].includes(tool.function.name))
          .map(tool => [
            tool.function.name,
            Object.keys(tool.function.parameters.properties ?? {})
          ])
      )
    }
    const plain = await fields("Pop fly to right center field, it's caught.")
    for (const key of ['depth', 'distanceFeet', 'pitchType'])
      expect(plain.ballInPlay, key).not.includes(key)
    expect(plain.pitch).not.includes('depth')
    expect(plain.pitch).not.includes('direction')
    expect(plain.ballInPlay).includes('direction')
    const ball = await fields('Bloop single to center.')
    expect(ball.ballInPlay).includes('depth')
    expect(ball.ballInPlay).includes('distanceFeet')
    expect(ball.pitch).includes('depth')
    expect(ball.pitch).not.includes('pitchType')
    const pitch = await fields('Slider, fouled deep down the line.')
    expect(pitch.pitch).includes('pitchType')
    expect(pitch.ballInPlay).includes('pitchType')
    expect(pitch.pitch).includes('direction')
  })

  it('works every word for distance, fouls, location and pitch type at least twice', function () {
    const worked = [...PLACE_INSTRUCTIONS.matchAll(/"([^"]+)"/g)].map(match =>
      match[1].toLowerCase()
    )
    for (const keyword of PLACE_KEYWORDS)
      expect(
        worked.filter(line => line.includes(keyword)).length,
        keyword
      ).at.least(2)
    // Every depth, foul place and pitch type the tools take is taught.
    for (const word of [
      'depth dribbler',
      'depth infield',
      'depth shy_of_base',
      'depth past_base',
      'depth bloop',
      'depth shallow',
      'depth medium',
      'depth deep',
      'depth warning_track',
      'depth wall',
      'distanceFeet',
      'pitchLocation',
      ...PITCH_TYPE_NAMES.map(name => `pitchType ${name}`)
    ])
      expect(PLACE_INSTRUCTIONS, word).includes(word)
    // No two-letter pitch code, which reads like a player tag.
    expect(PLACE_INSTRUCTIONS).not.match(/pitchType\s+[A-Z]{2}\b/)
  })
})

describe("the plays a game's rules turn off", function () {
  const iPride: GameRulesForGame = softballGame({ homeRunLimit: 1 })
  const runner = `On second: Ian K. #9 ${writtenTag(3)}.`

  it('drops a steal in an iPride game with "Stealing is off in this game." and keeps the rest', async function () {
    const { fetch } = provider([
      call('c1', 'pitch', { call: 'B' }),
      call('c2', 'baseRunning', {
        kind: 'steal',
        runner: tagOf(3),
        to: '3B'
      })
    ])
    const turn = await new Interpretation(
      config(fetch, { rules: iPride }),
      runner,
      'Ball, and he steals third.'
    ).start()
    expect(turn).deep.equals({
      kind: 'actions',
      actions: [{ type: 'pitch', call: 'B' }],
      dropped: [{ code: 'illegal', message: 'Stealing is off in this game.' }]
    })
  })

  it('drops a steal said as a plain move of the runner, and no other move', async function () {
    const move = { runner: tagOf(3), to: '3B' }
    const answered = async (
      said: string,
      rules: GameRulesForGame,
      ...calls: Array<ReturnType<typeof call>>
    ): Promise<unknown> => {
      const { fetch } = provider(calls)
      return await new Interpretation(
        config(fetch, { rules }),
        runner,
        said
      ).start()
    }
    const kept = { type: 'runnerMovement', runner: 3, to: '3B' }
    const refused = {
      code: 'illegal',
      message: 'Stealing is off in this game.'
    }
    expect(
      await answered(
        'He steals third.',
        iPride,
        call('c1', 'runnerMovement', move)
      )
    ).deep.equals({
      kind: 'error',
      message: 'Nothing usable came back: Stealing is off in this game.'
    })
    expect(
      await answered(
        'Ball, and he stole third.',
        iPride,
        call('c1', 'pitch', { call: 'B' }),
        call('c2', 'runnerMovement', move)
      )
    ).deep.equals({
      kind: 'actions',
      actions: [{ type: 'pitch', call: 'B' }],
      dropped: [refused]
    })
    expect(
      await answered(
        'He steals third.',
        iPride,
        call('c1', 'gameFlow', {
          kind: 'placeRunner',
          runner: tagOf(3),
          base: '3B'
        })
      )
    ).deep.equals({
      kind: 'error',
      message: 'Nothing usable came back: Stealing is off in this game.'
    })
    // A steal its tool has no kind for is refused in the same words.
    const kindless = call('c1', 'baseRunning', move)
    expect(await answered('He steals third.', iPride, kindless)).deep.equals({
      kind: 'error',
      message: 'Nothing usable came back: Stealing is off in this game.'
    })
    expect(
      JSON.stringify(await answered('He runs.', iPride, kindless))
    ).not.contains('Stealing is off')
    // Baseball's, a move that is no steal, and a runner's on a hit.
    for (const [said, rules] of [
      ['He steals third.', BASEBALL_GAME_RULES],
      ['He goes to third.', iPride]
    ] as const)
      expect(
        await answered(said, rules, call('c1', 'runnerMovement', move)),
        said
      ).deep.equals({ kind: 'actions', actions: [kept], dropped: [] })
    const hit = JSON.stringify(
      await answered(
        'Single to left, he stole a look and goes to third.',
        iPride,
        call('c1', 'ballInPlay', { contact: 'swing', direction: 'left' }),
        call('c2', 'result', { eventType: 'single' }),
        call('c3', 'runnerMovement', move)
      )
    )
    expect(hit).contains('"runnerMovement"').and.not.contains('Stealing is off')
  })

  it('teaches a softball game its short fielder, its steals and its fouls, and no Baseball game', function () {
    const short = 'Flies out to the short fielder.'
    expect(sentenceRules(short, false, iPride))
      .contains('THE SHORT FIELDER')
      .and.contains('the player after SF')
    expect(sentenceRules(short)).not.contains('THE SHORT FIELDER')
    for (const [said, name] of [
      ['Courtesy foul.', 'A COURTESY FOUL'],
      ["Foul ball, he's out.", 'A FOUL HE IS OUT ON']
    ]) {
      expect(sentenceRules(said, false, iPride), said)
        .contains(name)
        .and.contains('exactly one pitch F')
      expect(sentenceRules(said), said).not.contains(name)
    }
    const steal = 'He steals second.'
    expect(sentenceRules(steal, false, iPride))
      .contains('A STEAL THIS GAME DOES NOT ALLOW')
      .and.contains('Never a pitch he did not say')
    expect(sentenceRules(steal)).equals('')
    // A foul somebody caught is the caught foul it always was.
    for (const said of [
      'Foul pop, he is out.',
      'Foul ball caught for the out.'
    ])
      expect(sentenceRules(said, false, iPride), said).not.contains(
        'A FOUL HE IS OUT ON'
      )
    // Nor one somebody fielded, or an out that is a later ball's or a runner's.
    for (const said of [
      'Foul out to the catcher.',
      'Foul ball to the first baseman for the out.',
      'Foul ball to Remy for the out.',
      'Foul ball, then he grounds out to short.',
      'Foul ball. Grounder to second, he is out.',
      'Foul ball, the runner on first is out for leaving early.',
      "Foul ball, he's out to the catcher.",
      "Foul ball to the left fielder, he's out.",
      'Foul ball, then he bunts and is out at first.',
      "Foul ball, he's out, the third baseman makes the play.",
      "Foul ball, he's out, nice grab by the first baseman.",
      "Foul ball, he's out by the catcher.",
      'Foul ball. He hits it to short, out at first.',
      'Foul ball. Hit to short, out at first.'
    ])
      expect(sentenceRules(said, false, iPride), said).not.contains(
        'A FOUL HE IS OUT ON'
      )
    // Words before the foul or after the out, runners who hold and a part of
    // the field it went to take nothing from it.
    for (const said of [
      "Strike two, then a foul ball, he's out.",
      "Foul ball, he's out. Runner stays at first.",
      "Foul ball, he's out, runners hold.",
      "Foul ball, he's out, runner stays at first.",
      "Foul ball, he's out. The catcher throws it back.",
      "Foul ball hit to the right side, he's out.",
      "Foul ball hit into the stands, he's out.",
      "Foul ball, runners hold, he's out.",
      "Foul ball with a runner on first, he's out.",
      "Foul bunt, he's out.",
      "Foul ball to the right side, he's out.",
      "Foul ball, he's out. Then the next batter grounds one foul."
    ])
      expect(sentenceRules(said, false, iPride), said).contains(
        'A FOUL HE IS OUT ON'
      )
  })

  it('refuses a steal sent as leaving early with nobody out', async function () {
    const said = 'The runner on second left early stealing third.'
    const { fetch } = provider([
      call('c1', 'runnerMovement', {
        runner: tagOf(3),
        to: '3B',
        reason: 'Left Base Early'
      })
    ])
    expect(
      await new Interpretation(
        config(fetch, { rules: iPride }),
        runner,
        said
      ).start()
    ).deep.equals({
      kind: 'error',
      message: 'Nothing usable came back: Stealing is off in this game.'
    })
  })

  it('keeps the out of a softball runner who left early, whatever he was trying', async function () {
    const said = "The runner on second left early trying to steal, he's out."
    const { fetch } = provider([
      call('c1', 'runnerMovement', {
        runner: tagOf(3),
        to: '3B',
        out: true,
        reason: 'Left Base Early'
      })
    ])
    expect(
      await new Interpretation(
        config(fetch, { rules: iPride }),
        runner,
        said
      ).start()
    ).deep.equals({
      kind: 'actions',
      actions: [
        {
          type: 'runnerMovement',
          runner: 3,
          to: '3B',
          out: true,
          reason: 'Left Base Early'
        }
      ],
      dropped: []
    })
    expect(sentenceRules(said, false, iPride)).contains(
      'A runner called out for leaving his base early\n  is no steal'
    )
  })

  it('says nothing of a dropped third strike nobody mentioned when the strikeout comes beside its pitch', async function () {
    const answered = async (said: string): Promise<unknown> => {
      const { fetch } = provider([
        call('c1', 'pitch', { call: 'S' }),
        call('c2', 'result', { eventType: 'strikeout' })
      ])
      return await new Interpretation(
        config(fetch, { rules: iPride }),
        runner,
        said
      ).start()
    }
    expect(await answered('Swing and a miss, he strikes out.')).deep.equals({
      kind: 'actions',
      actions: [{ type: 'pitch', call: 'S' }],
      dropped: []
    })
    expect(
      await answered('Swing and a miss, dropped third strike.')
    ).deep.equals({
      kind: 'actions',
      actions: [{ type: 'pitch', call: 'S' }],
      dropped: [
        {
          code: 'illegal',
          message: 'A dropped third strike is off in this game.'
        }
      ]
    })
  })

  it('keeps the same steal in a Baseball game, and with no rules given', async function () {
    for (const rules of [BASEBALL_GAME_RULES, undefined]) {
      const { fetch } = provider([
        call('c1', 'baseRunning', {
          kind: 'steal',
          runner: tagOf(3),
          to: '3B'
        })
      ])
      const turn = await new Interpretation(
        config(fetch, { rules }),
        runner,
        'He steals third.'
      ).start()
      expect(turn).deep.equals({
        kind: 'actions',
        actions: [{ type: 'baseRunning', kind: 'steal', runner: 3, to: '3B' }],
        dropped: []
      })
    }
  })

  it('names each play the rules turn off', function () {
    const off = (action: object): string | undefined =>
      offPlay(action as Parameters<typeof offPlay>[0], iPride)
    for (const kind of ['steal', 'caught_stealing', 'defensive_indifference'])
      expect(off({ type: 'baseRunning', kind, runner: 3 })).equals(
        'Stealing is off in this game.'
      )
    for (const kind of ['pickoff', 'pickoff_safe'])
      expect(off({ type: 'baseRunning', kind, runner: 3 })).equals(
        'A pickoff is off in this game.'
      )
    expect(off({ type: 'batteryEvent', kind: 'wild_pitch' })).equals(
      'A wild pitch is off in this game.'
    )
    expect(off({ type: 'batteryEvent', kind: 'passed_ball' })).equals(
      'A passed ball is off in this game.'
    )
    expect(off({ type: 'batteryEvent', kind: 'balk' })).equals(
      'A balk is off in this game.'
    )
    expect(off({ type: 'result', eventType: 'strikeout' })).equals(
      'A dropped third strike is off in this game.'
    )
    // What the rules keep: the illegal pitch, a pitch, a hit.
    expect(off({ type: 'batteryEvent', kind: 'illegal_pitch' })).equals(
      undefined
    )
    expect(off({ type: 'pitch', call: 'F' })).equals(undefined)
    expect(off({ type: 'result', eventType: 'single' })).equals(undefined)
    // Baseball turns none off.
    expect(
      offPlay(
        { type: 'baseRunning', kind: 'steal', runner: 3 },
        BASEBALL_GAME_RULES
      )
    ).equals(undefined)
  })

  it("offers the model the game's own tools when the scope gave none", async function () {
    const { fetch, sent } = provider([call('c1', 'pitch', { call: 'B' })])
    await new Interpretation(
      config(fetch, { rules: iPride }),
      'ctx',
      'Ball.'
    ).start()
    const names = sent[0].body.tools.map(tool => tool.function.name)
    expect(names).not.includes('baseRunning')
    expect(names).includes('pitch')
    const pitch = toolSchema(iPride).find(tool => tool.name === 'pitch')!
    expect(JSON.stringify(sent[0].body.tools)).includes(
      JSON.stringify(pitch.description)
    )
    // Baseball's, with no rules.
    const baseball = provider([call('c1', 'pitch', { call: 'B' })])
    await new Interpretation(config(baseball.fetch), 'ctx', 'Ball.').start()
    expect(
      baseball.sent[0].body.tools.map(tool => tool.function.name)
    ).includes('baseRunning')
  })

  it('does not repeat the rules line the context already sends', async function () {
    const context =
      'Rules: iPride C.\nNot in this game: Steal.\nTop of the 1st.'
    expect(gamePrompt(context)).equals(`GAME\n${context}`)
    const { fetch, sent } = provider([call('c1', 'pitch', { call: 'B' })])
    await new Interpretation(
      config(fetch, { rules: iPride }),
      context,
      'Ball.'
    ).start()
    const prompt = sent[0].body.messages
      .map(message => message.content ?? '')
      .join('\n')
    expect(prompt.split('Rules: iPride C.')).to.have.length(2)
    expect(prompt.split('Not in this game:')).to.have.length(2)
  })
})
