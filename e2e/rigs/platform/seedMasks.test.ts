import { expect } from 'chai'
import { describe, it } from 'mocha'

import { phoneMasks, SEED_VARYING, seedGolden } from './seedMasks'

const screen = {
  children: [
    { text: 'Team Settings' },
    { text: 'Sox 3c153cb6', accessibilityText: 'Sox 3c153cb6' },
    { accessibilityText: 'Sox 3c153cb6, Home' },
    { text: 'S3' },
    { text: 'AM' },
    { id: 'emblem', children: [{ text: 'AJ' }] },
    { id: 'emblem' },
    { text: 'Ridgeview Owls 3c153cb6' }
  ]
}

describe('seed masks', function () {
  it('masks every node naming the nonce, each varying text and id, once per place it is drawn', function () {
    expect(
      phoneMasks(screen, {
        nonce: '3c153cb6',
        texts: ['S3'],
        ids: ['emblem']
      })
    ).deep.equals([
      { text: '.*3c153cb6.*', index: '0' },
      { text: '.*3c153cb6.*', index: '1' },
      { text: '.*3c153cb6.*', index: '2' },
      { text: 'S3', index: '0' },
      { id: 'emblem', index: '0' },
      { id: 'emblem', index: '1' }
    ])
  })

  it('asks for no mask where nothing varying is drawn, and escapes what it matches', function () {
    expect(phoneMasks({ text: 'Add Player' }, { nonce: 'a1b2' })).deep.equals(
      []
    )
    expect(
      phoneMasks(
        { children: [{ text: 'A.B' }, { text: 'AxB' }] },
        {
          nonce: 'zz',
          texts: ['A.B']
        }
      )
    ).deep.equals([{ text: 'A\\.B', index: '0' }])
  })

  it('masks every node a pattern matches whole, by index, and hands maestro-d its source', function () {
    const stamp = /[A-Z][a-z]{2} \d{1,2}, \d{4}(,| at) \d{1,2}:\d{2}.?[AP]M/
    const until = /You can reject this until .+/
    expect(
      phoneMasks(
        {
          children: [
            // ICU puts a narrow no-break space before the meridiem.
            { text: 'Dec 3, 2026, 12:49\u202fPM' },
            { text: 'Mookie Betts was added to the roster.' },
            { text: 'You can reject this until Mar 3, 2027, 12:49 PM.' },
            { text: 'Sent Dec 3, 2026, 12:49 PM' },
            { accessibilityText: 'Nov 30, 2026 at 9:05 AM' }
          ]
        },
        { nonce: 'zz', patterns: [stamp, until] }
      )
    ).deep.equals([
      { text: stamp.source, index: '0' },
      { text: stamp.source, index: '1' },
      { text: until.source, index: '0' }
    ])
  })

  describe('on a scrolled page', function () {
    const bounds = { x: 0, y: 0, width: 393, height: 852 }
    const at = (y: number, height = 20, x = 16, width = 200): object => ({
      bounds: { x, y, width, height }
    })
    const team = { text: 'Team · Falcons a1b2' }
    const masksOf = (...children: object[]): unknown[] =>
      phoneMasks(
        { bounds, children },
        {
          nonce: 'a1b2',
          texts: ['RF'],
          ids: ['emblem'],
          patterns: [/Dec \d+/]
        }
      )

    it('asks for no mask for what is out of sight, above, below or beside', function () {
      expect(
        masksOf(
          { ...team, ...at(-300) },
          { ...team, ...at(852) },
          { ...team, ...at(100, 20, 393) },
          { text: 'RF', ...at(-300) },
          { text: 'Dec 3', ...at(900) },
          { id: 'emblem', ...at(-300) }
        )
      ).deep.equals([])
    })

    it('counts the index from the first node on the screen, as Mason does', function () {
      expect(
        masksOf(
          { ...team, ...at(-300) },
          { ...team, ...at(300) },
          { id: 'emblem', ...at(-300) },
          { id: 'emblem', ...at(200) }
        )
      ).deep.equals([
        { text: '.*a1b2.*', index: '0' },
        { id: 'emblem', index: '0' }
      ])
    })

    it("takes an Android tree's largest window for the screen", function () {
      const children = [
        { bounds: { x: 0, y: 0, width: 393, height: 24 } },
        {
          bounds,
          children: [
            { ...team, ...at(-300) },
            { ...team, ...at(300) }
          ]
        }
      ]
      expect(phoneMasks({ children }, { nonce: 'a1b2' })).to.have.length(1)
    })

    it('measures to the far edges of a window that begins under the status bar', function () {
      const window = { x: 0, y: 63, width: 1080, height: 2277 }
      const masks = (y: number): unknown[] =>
        phoneMasks(
          {
            children: [
              { bounds: window, children: [{ ...team, ...at(y, 40) }] }
            ]
          },
          { nonce: 'a1b2' }
        )
      expect(masks(2290)).to.have.length(1)
      expect(masks(2340)).to.have.length(0)
    })

    it('masks from a tenth of a node on the screen, and never one without area', function () {
      expect(masksOf({ ...team, ...at(-90, 100) })).to.have.length(1)
      expect(masksOf({ ...team, ...at(-91, 100) })).to.have.length(0)
      expect(masksOf({ ...team, ...at(300, 0) })).to.have.length(0)
      expect(masksOf({ ...team, ...at(-9000, 99999, 0, 393) })).to.have.length(
        1
      )
    })
  })

  it('masks every hero card’s slug without being asked, and nothing where none is drawn', function () {
    const card = {
      children: [
        { text: 'Demo Hawks' },
        { id: 'hero-slug', text: 'demohawks-0a1b2c3d4' },
        { id: 'hero-slug-copy' }
      ]
    }
    expect(phoneMasks(card, { nonce: 'zz' })).deep.equals([
      { id: 'hero-slug', index: '0' }
    ])
    expect(phoneMasks(card, { nonce: 'zz', ids: ['emblem'] })).deep.equals([
      { id: 'hero-slug', index: '0' }
    ])
  })

  it('reads a phone from its hierarchy, and marks a browser page for one CSS mask', async function () {
    const phone = { hierarchy: async () => screen }
    expect(
      (await seedGolden(phone, { nonce: '3c153cb6' })).mask
    ).to.have.length(3)
    const scripts: string[] = []
    const web = {
      m: {
        evalBrowserScript: async ({ script }: { script: string }) => {
          scripts.push(script)
        }
      }
    }
    expect(
      await seedGolden(
        undefined,
        { nonce: '3c153cb6', texts: ['S3'] },
        web as never
      )
    ).deep.equals({ mask: [{ css: `[${SEED_VARYING}]`, every: true }] })
    expect(scripts[0]).includes('"3c153cb6"').and.includes('["S3"]')
    expect(scripts[0]).includes('["hero-slug"]')
    await seedGolden(
      undefined,
      { nonce: '3c153cb6', patterns: [/Mar \d{1,2}, \d{4}/] },
      web as never
    )
    expect(scripts[1]).includes(JSON.stringify(['Mar \\d{1,2}, \\d{4}']))
  })
})
