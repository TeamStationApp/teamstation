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

  it('asks for no mask for a node the tree lists off the screen', function () {
    // Player Settings on an iPhone: the scroll view still lists the team's
    // name above the header, out of the 393 by 852 screen.
    const tree = {
      bounds: { x: 0, y: 0, width: 393, height: 852 },
      children: [
        {
          text: 'Falcons 9099db8b',
          bounds: { x: 16, y: -420, width: 300, height: 24 }
        },
        {
          text: 'Herons 9099db8b',
          bounds: { x: 16, y: 600, width: 300, height: 24 }
        },
        {
          text: 'Owls 9099db8b',
          bounds: { x: 16, y: 900, width: 300, height: 24 }
        },
        { text: 'Hawks 9099db8b' }
      ]
    }
    expect(phoneMasks(tree, { nonce: '9099db8b' })).deep.equals([
      { text: '.*9099db8b.*', index: '0' }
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
    await seedGolden(
      undefined,
      { nonce: '3c153cb6', patterns: [/Mar \d{1,2}, \d{4}/] },
      web as never
    )
    expect(scripts[1]).includes(JSON.stringify(['Mar \\d{1,2}, \\d{4}']))
  })
})
