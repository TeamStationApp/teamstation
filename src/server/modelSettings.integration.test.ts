import { expect } from 'chai'
import { after, before, beforeEach, describe, it } from 'mocha'

import { defaultModelSettings } from '../common/modelSettings'
import {
  FAKE_CAPABILITIES,
  type FakeAnthropic,
  fakeAnthropic
} from '../test/fakeAnthropic'
import { type NodeInstance, nodeInstance } from '../test/nodeInstance'
import { databaseUrlOf } from '../test/screenScopeNotices'
import { type TessWorld, tessWorld } from '../test/tessFakes'
import { changeModelSettings, modelSettings } from './modelSettings'

const PATH = '/node/model-settings'
const NONE = { tessSlug: null, tessContextTokens: null, recapSlug: null }

/**
 * The model settings through their API: who may use it, what is asked of
 * Anthropic before a slug is stored, and what is stored.
 */
describe('the model settings API', function () {
  this.timeout(60000)
  let w: TessWorld
  let anthropic: FakeAnthropic
  let node: NodeInstance

  before(async () => {
    w = await tessWorld()
    // User 102 administers the node; user 101 does not.
    await w.h.db
      .updateTable('users')
      .set({ is_admin: true })
      .where('id', '=', w.userId(102))
      .execute()
    anthropic = await fakeAnthropic()
    const provider = { apiKey: 'test-key', baseUrl: anthropic.baseUrl }
    node = await nodeInstance(await databaseUrlOf(w.h.db), {
      tess: provider,
      recap: provider
    })
  })
  after(async () => {
    await node?.close()
    await anthropic?.close()
    await w?.close()
  })
  beforeEach(async () => {
    await w.h.db.deleteFrom('system_settings').execute()
    anthropic.calls.length = 0
    anthropic.setUnknown([])
    anthropic.setSlugCheck(null)
    anthropic.setCapabilities(FAKE_CAPABILITIES)
  })

  const put = async (
    body: unknown,
    instance = node
  ): ReturnType<NodeInstance['request']> =>
    await instance.request('PUT', PATH, body, w.h.tokens.get(102))
  const stored = async (): Promise<Array<{ key: string; value: unknown }>> =>
    await w.h.db
      .selectFrom('system_settings')
      .select(['key', 'value'])
      .orderBy('key')
      .execute()

  it('answers the defaults to a node administrator alone, and refuses anyone else before reading what they sent', async () => {
    const first = await node.request(
      'GET',
      PATH,
      undefined,
      w.h.tokens.get(102)
    )
    expect(first).deep.equals({
      status: 200,
      body: { settings: NONE, defaults: defaultModelSettings, unchecked: [] }
    })
    for (const [method, body] of [
      ['GET', undefined],
      // Nothing the settings take: a 400 would mean it had been read.
      ['PUT', { nonsense: true }]
    ] as const) {
      const other = await node.request(method, PATH, body, w.h.tokens.get(101))
      expect(other.status).equals(403)
      expect(other.body.message).equals(
        'Only a node administrator can read or change the model settings'
      )
      expect((await node.request(method, PATH, body, undefined)).status).equals(
        401
      )
    }
    expect((await put({ nonsense: true })).status).equals(400)
    expect(await stored()).deep.equals([])
  })

  it('changes one setting alone, says who did, and puts it back with null', async () => {
    const one = await put({ recapSlug: 'claude-demo-1' })
    expect(one).deep.equals({
      status: 200,
      body: {
        settings: { ...NONE, recapSlug: 'claude-demo-1' },
        defaults: defaultModelSettings,
        unchecked: []
      }
    })
    const two = await put({
      tessSlug: 'claude-demo-2',
      tessContextTokens: 100_000
    })
    expect(two.body.settings).deep.equals({
      tessSlug: 'claude-demo-2',
      tessContextTokens: 100_000,
      recapSlug: 'claude-demo-1'
    })
    expect(
      await w.h.db
        .selectFrom('system_settings')
        .select('updated_by')
        .distinct()
        .execute()
    ).deep.equals([{ updated_by: w.userId(102) }])
    expect(await modelSettings(w.h.db)).deep.equals(two.body.settings)
    // Changed again in place, and back to the default.
    const three = await put({ tessSlug: 'claude-demo-3', recapSlug: null })
    expect(three.body.settings).deep.equals({
      tessSlug: 'claude-demo-3',
      tessContextTokens: 100_000,
      recapSlug: null
    })
    expect(await stored()).deep.equals([
      { key: 'models.tessContextTokens', value: 100_000 },
      { key: 'models.tessSlug', value: 'claude-demo-3' }
    ])
    // Anthropic was asked about each slug that changed, and no other.
    expect(anthropic.calls.map(({ path }) => path)).deep.equals([
      '/v1/models/claude-demo-1',
      '/v1/models/claude-demo-2',
      '/v1/models/claude-demo-3'
    ])
    await put({ tessSlug: 'claude-demo-3' })
    expect(anthropic.calls).lengthOf(3)
  })

  it('refuses a context size out of range, and stores nothing sent with it', async () => {
    for (const tessContextTokens of [99_999, 1_000_001, 150_000.5, '200000']) {
      const refused = await put({
        recapSlug: 'claude-demo-1',
        tessContextTokens
      })
      expect(refused.status).equals(400)
      expect(JSON.stringify(refused.body)).includes(
        'AI chatbot context size in tokens (Tess) takes a whole number from 100,000 to 1,000,000'
      )
    }
    expect(await stored()).deep.equals([])
  })

  it('refuses a slug Anthropic does not know or has retired, and stores nothing', async () => {
    anthropic.setUnknown(['claude-sonet-5-6'])
    const unknown = await put({
      tessSlug: 'claude-sonet-5-6',
      recapSlug: 'claude-demo-1'
    })
    expect(unknown.status).equals(400)
    expect(unknown.body.message).equals(
      'Anthropic does not know the model slug "claude-sonet-5-6". Enter an Anthropic model slug, such as claude-sonnet-5-6.'
    )
    const retired = await changeModelSettings(
      w.h.db,
      w.userId(102),
      { tessSlug: 'claude-demo-old' },
      { tess: { apiKey: 'test-key', baseUrl: anthropic.baseUrl }, recap: null },
      async () => new Response(JSON.stringify({ lifecycle: 'retired' }))
    ).catch((error: unknown) => error)
    expect((retired as Error).message).equals(
      'Anthropic has retired the model slug "claude-demo-old". Enter an Anthropic model slug, such as claude-sonnet-5-6.'
    )
    expect(await stored()).deep.equals([])
  })

  it('refuses a model that lacks what its feature needs, naming it', async () => {
    const without = (changes: object): void => {
      anthropic.setCapabilities({ ...FAKE_CAPABILITIES, ...changes })
    }
    without({
      effort: { supported: false, high: { supported: false } },
      thinking: { supported: true, types: { adaptive: { supported: false } } }
    })
    const tess = await put({ tessSlug: 'claude-demo-1' })
    expect(tess.status).equals(400)
    expect(tess.body.message).equals(
      'The Anthropic model "claude-demo-1" cannot be used for AI chatbot Anthropic model slug (Tess): it lacks high effort and adaptive thinking.'
    )
    without({ structured_outputs: { supported: false } })
    const recap = await put({ recapSlug: 'claude-demo-1' })
    expect(recap.status).equals(400)
    expect(recap.body.message).includes('it lacks structured output.')
    expect(await stored()).deep.equals([])
    // Tess asks for no structured answer; and a model Anthropic says nothing
    // about is taken at its word.
    expect((await put({ tessSlug: 'claude-demo-1' })).status).equals(200)
    anthropic.setCapabilities(null)
    const said = await put({ recapSlug: 'claude-demo-1' })
    expect(said.status).equals(200)
    expect(said.body.unchecked).deep.equals([])
  })

  it('stores a slug it could not check, and says so', async () => {
    for (const status of [503, 401, 429]) {
      anthropic.setSlugCheck(status)
      const slug = `claude-demo-${status}`
      const answer = await put({ tessSlug: slug })
      expect(answer.status).equals(200)
      expect(answer.body.settings.tessSlug).equals(slug)
      expect(answer.body.unchecked).deep.equals(['tessSlug'])
    }
    // Out of reach for one feature, and no key for the other.
    const cut = await nodeInstance(await databaseUrlOf(w.h.db), {
      tess: { apiKey: 'test-key', baseUrl: 'http://127.0.0.1:1/v1' },
      recap: null
    })
    try {
      const answer = await put(
        { tessSlug: 'claude-demo-1', recapSlug: 'claude-demo-2' },
        cut
      )
      expect(answer.body.unchecked).deep.equals(['tessSlug', 'recapSlug'])
      // Said of the save it was, not of the setting.
      expect(
        (await node.request('GET', PATH, undefined, w.h.tokens.get(102))).body
      ).deep.equals({
        settings: {
          tessSlug: 'claude-demo-1',
          tessContextTokens: null,
          recapSlug: 'claude-demo-2'
        },
        defaults: defaultModelSettings,
        unchecked: []
      })
    } finally {
      await cut.close()
    }
  })

  it('reads a stored value that no longer fits as the default', async () => {
    await w.h.db
      .insertInto('system_settings')
      .values([
        { key: 'models.tessContextTokens', value: '5' },
        { key: 'models.tessSlug', value: '"claude-demo-1"' }
      ])
      .execute()
    expect(await modelSettings(w.h.db)).deep.equals({
      ...defaultModelSettings,
      tessSlug: 'claude-demo-1'
    })
  })
})
