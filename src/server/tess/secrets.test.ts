import { expect } from 'chai'
import { describe, it } from 'mocha'

import { TESS_HIDDEN } from '../../common/api'
import type { StoredBlock } from './conversation'
import {
  bodyOf,
  hideFields,
  holdsSecret,
  safeAnswer,
  Secrets,
  secretsGiven,
  secretsOf
} from './secrets'

const CODE = '482913'
const KEY = 'tsk_demo_4f7Q2mZx9LpRk3Vb'

describe('the secrets Tess is given', function () {
  it('finds a change’s code and key, whatever type they came as', function () {
    expect(secretsOf({ email: 'casey@example.test', code: CODE })).deep.equals([
      CODE
    ])
    expect(secretsOf({ code: 482913, apiKey: ` ${KEY} ` })).deep.equals([
      CODE,
      KEY
    ])
    for (const body of [null, undefined, 'code', 7, [{ code: CODE }], {}])
      expect(secretsOf(body)).deep.equals([])
    expect(holdsSecret({ code: { nested: CODE } })).equals(true)
    expect(holdsSecret({ code: null, name: 'Demo Hawks' })).equals(false)
    // A model at times writes the body as text.
    expect(bodyOf(`{"code":"${CODE}"}`)).deep.equals({ code: CODE })
    expect(bodyOf('Demo Hawks')).equals('Demo Hawks')
    expect(bodyOf('7')).equals('7')
    const call = (name: string, input: unknown): string[] =>
      secretsGiven({ type: 'tool_use', id: 'toolu_1', name, input })
    expect(call('confirmChange', { body: { code: CODE } })).deep.equals([CODE])
    expect(call('confirmChange', { body: `{"code":"${CODE}"}` })).deep.equals([
      CODE
    ])
    expect(call('confirmChange', null)).deep.equals([])
    expect(call('api_get', { body: { code: CODE } })).deep.equals([])
  })

  it('takes an invite’s code for its own wording, and no code that proves an address', function () {
    const invite = {
      scopeType: 'team',
      scopeId: 'tem_demo',
      code: 'eagles2026',
      label: 'Fall tryouts'
    }
    expect(secretsOf(invite)).deep.equals([])
    expect(holdsSecret(invite)).equals(false)
    expect(hideFields(invite)).equals(invite)
    for (const body of [invite, JSON.stringify(invite)]) {
      const call = {
        type: 'tool_use' as const,
        id: 'toolu_1',
        name: 'confirmChange',
        input: { method: 'POST', path: '/invites', body, summary: 'Invite' }
      }
      expect(secretsGiven(call)).deep.equals([])
      expect(new Secrets().hideBlocks([call])).deep.equals([call])
    }
    // One that leaves out its group is still an invite, by its path.
    const given = (path: string, body: unknown): string[] =>
      secretsGiven({
        type: 'tool_use',
        id: 'call_invite',
        name: 'confirmChange',
        input: { method: 'POST', path, body, summary: 'Make an invite' }
      })
    for (const path of ['/invites', '/api/v1/invites']) {
      expect(given(path, { code: 'eagles2026' })).deep.equals([])
      expect(given(path, { code: 'eagles2026', apiKey: KEY })).deep.equals([
        KEY
      ])
      expect(
        given(path, { code: CODE, email: 'casey@example.test' })
      ).deep.equals([CODE])
    }
    expect(given('/invites/eagles/claim', { code: CODE })).deep.equals([CODE])
    const { scopeType, scopeId } = invite
    for (const proof of [
      { email: 'casey@example.test', code: CODE, scopeType, scopeId },
      { requestId: 'req_demo', code: CODE, scopeType, scopeId },
      { requestId: 'req_demo', code: CODE },
      { code: CODE, scopeType },
      { code: CODE, scopeId }
    ]) {
      expect(secretsOf(proof)).deep.equals([CODE])
      expect(hideFields(proof)).deep.equals({ ...proof, code: TESS_HIDDEN })
    }
    // A key is one wherever it is.
    expect(hideFields({ ...invite, apiKey: KEY })).deep.equals({
      ...invite,
      apiKey: TESS_HIDDEN
    })
  })

  it('hides both fields of a body, and leaves any other body as it is', function () {
    expect(
      hideFields({ email: 'casey@example.test', code: CODE, apiKey: KEY })
    ).deep.equals({
      email: 'casey@example.test',
      code: TESS_HIDDEN,
      apiKey: TESS_HIDDEN
    })
    const plain = { name: 'Demo Hawks', code: null }
    expect(hideFields(plain)).equals(plain)
    expect(hideFields(null)).equals(null)
  })

  it('replaces a code as a whole run of digits, spaced or not, and never inside a longer number', function () {
    const secrets = new Secrets([CODE])
    for (const text of [
      '482913',
      '482 913',
      '4 8 2 9 1 3',
      '482-913',
      '482\n913',
      '482\u00a0913'
    ])
      expect(secrets.hide(`It is ${text}, I think`), text).equals(
        `It is ${TESS_HIDDEN}, I think`
      )
    expect(secrets.hide('482913482913')).equals('482913482913')
    for (const text of ['1482913', '4829130', '48291', '482,913', 'usr_48291'])
      expect(secrets.hide(text), text).equals(text)
    // A code given with a space in it is the same code.
    expect(new Secrets(['482 913']).hide('482913')).equals(TESS_HIDDEN)
    expect(secrets.in('code 482913')).equals(true)
    expect(secrets.in('code 482914')).equals(false)
  })

  it('replaces a key wherever it is, another code as a word, and nothing too short to look for', function () {
    const key = new Secrets([KEY])
    expect(key.hide(`key=${KEY}. ${KEY}x`)).equals(
      `key=${TESS_HIDDEN}. ${TESS_HIDDEN}x`
    )
    const word = new Secrets(['demo2026'])
    expect(word.hide('Join with demo2026!')).equals(`Join with ${TESS_HIDDEN}!`)
    expect(word.hide('demo20267 tem_demo2026')).equals('demo20267 tem_demo2026')
    for (const secrets of [
      new Secrets(['12']),
      new Secrets([TESS_HIDDEN]),
      new Secrets()
    ]) {
      expect(secrets.empty).equals(true)
      expect(secrets.hide(`12 ${TESS_HIDDEN}`)).equals(`12 ${TESS_HIDDEN}`)
    }
    // Characters a pattern would read are only characters here.
    expect(new Secrets(['a.b*c$1']).hide('is a.b*c$1 or axbbc$1')).equals(
      `is ${TESS_HIDDEN} or axbbc$1`
    )
    // One that holds another is hidden whole.
    const both = new Secrets([CODE])
    both.add([`${KEY}-${CODE}`])
    expect(both.hide(`${KEY}-${CODE} ${CODE}`)).equals(
      `${TESS_HIDDEN} ${TESS_HIDDEN}`
    )
  })

  it('replaces one in every kind of block, and leaves out a thinking block that holds it', function () {
    const thinking = (text: string): StoredBlock => ({
      type: 'thinking',
      thinking: text,
      signature: `sig_${text.length}`
    })
    const kept = thinking('They want to merge two accounts.')
    const redacted: StoredBlock = {
      type: 'redacted_thinking',
      data: `opaque ${CODE}`
    }
    const image: StoredBlock = {
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: CODE }
    }
    const refs: StoredBlock[] = [
      { type: 'attachment', id: CODE },
      { type: 'change', id: CODE },
      { type: 'stopped' },
      { type: 'tool_limit' }
    ]
    const hidden = new Secrets([CODE]).hideBlocks([
      kept,
      thinking('The code is 482 913.'),
      redacted,
      { type: 'text', text: 'Use 482 913' },
      {
        type: 'tool_use',
        id: `toolu_${CODE}`,
        name: 'api_get',
        input: { path: `/x/${CODE}`, query: { [CODE]: [482913, true, null] } }
      },
      {
        type: 'tool_result',
        tool_use_id: `toolu_${CODE}`,
        content: `HTTP 200\n${CODE}`
      },
      {
        type: 'tool_result',
        tool_use_id: 'toolu_2',
        content: [{ type: 'text', text: CODE }, image]
      },
      { type: 'confirmation', changeId: CODE, text: `answered ${CODE}` },
      {
        type: 'moment',
        sentAt: '2026-05-02T15:00:00.000Z',
        clientId: 'm-1',
        screen: { path: `/x?q=${CODE}`, title: CODE, stack: [] }
      },
      { type: 'moment', sentAt: '2026-05-02T15:00:00.000Z' },
      image,
      ...refs
    ])
    expect(hidden).deep.equals([
      kept,
      redacted,
      { type: 'text', text: `Use ${TESS_HIDDEN}` },
      {
        type: 'tool_use',
        id: `toolu_${CODE}`,
        name: 'api_get',
        input: {
          path: `/x/${TESS_HIDDEN}`,
          query: { [TESS_HIDDEN]: [TESS_HIDDEN, true, null] }
        }
      },
      {
        type: 'tool_result',
        tool_use_id: `toolu_${CODE}`,
        content: `HTTP 200\n${TESS_HIDDEN}`
      },
      {
        type: 'tool_result',
        tool_use_id: 'toolu_2',
        content: [{ type: 'text', text: TESS_HIDDEN }, image]
      },
      {
        type: 'confirmation',
        changeId: CODE,
        text: `answered ${TESS_HIDDEN}`
      },
      {
        type: 'moment',
        sentAt: '2026-05-02T15:00:00.000Z',
        clientId: 'm-1',
        screen: { path: `/x?q=${TESS_HIDDEN}`, title: TESS_HIDDEN, stack: [] }
      },
      { type: 'moment', sentAt: '2026-05-02T15:00:00.000Z' },
      image,
      ...refs
    ])
  })

  it('hides a proposed change’s own fields though nothing else is looked for', function () {
    const propose = (body: unknown): StoredBlock => ({
      type: 'tool_use',
      id: 'toolu_1',
      name: 'confirmChange',
      input: { method: 'POST', path: '/me/merges', body, summary: 'Merge' }
    })
    const none = new Secrets()
    const text: StoredBlock = { type: 'text', text: CODE }
    expect(
      none.hideBlocks([
        text,
        propose({ code: '12', email: 'casey@example.test' }),
        propose(`{"apiKey":"${KEY}"}`),
        propose({ name: 'Demo Hawks' })
      ])
    ).deep.equals([
      text,
      propose({ code: TESS_HIDDEN, email: 'casey@example.test' }),
      propose({ apiKey: TESS_HIDDEN }),
      propose({ name: 'Demo Hawks' })
    ])
  })

  it('drops a stream’s address from the server’s answer, and what the request sent from any', function () {
    const none = new Secrets()
    const stream = '/games/gam_1/live-streams/str_1/rotate'
    const url = 'rtmp://live.example.test/live/ts_demo'
    expect(
      JSON.parse(
        safeAnswer(
          stream,
          JSON.stringify({ id: 'str_1', url, mine: [{ url, state: 'live' }] }),
          none
        )
      )
    ).deep.equals({ id: 'str_1', mine: [{ state: 'live' }] })
    // Not JSON, its address cannot be found: none of it is kept.
    expect(safeAnswer(`${stream}?x=1`, `made ${url}`, none)).equals('')
    expect(
      safeAnswer('/GAMES/gam_1/Live-Streams', `{"url":"${url}"`, none)
    ).equals('')
    // Another route's `url` is what it says.
    const other = JSON.stringify({ url: 'https://example.test/page' })
    expect(safeAnswer('/venues/ven_1', other, none)).equals(other)
    expect(
      safeAnswer('/me/merges', `Wrong code ${CODE}`, new Secrets([CODE]))
    ).equals(`Wrong code ${TESS_HIDDEN}`)
  })
})
