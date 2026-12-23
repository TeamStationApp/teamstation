import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  CappedBytes,
  eachLineOfFile,
  headTail,
  TOOL_TEXT_CAP,
  toolOutputDir
} from './cappedText'
import { currentRun, inRun } from './runScope'

describe('capped tool text', function () {
  it('is capped well below the longest string V8 builds', function () {
    expect(TOOL_TEXT_CAP).equals(64 * 1024 * 1024)
    expect(TOOL_TEXT_CAP).lessThan(0x1fffffe8)
  })

  it('keeps an output at or under the cap whole, and over it its head, a marker and its tail', function () {
    expect(headTail(Buffer.from('abcdefgh'), 8, 8, 'x')).equals('abcdefgh')
    expect(headTail(Buffer.from('abc'), 3, 8, 'x')).equals('abc')
    expect(headTail(Buffer.from('abcdwxyz'), 20, 8, '/tmp/out')).equals(
      'abcd\n[… 12 bytes in /tmp/out …]\nwxyz'
    )
  })

  it('answers the temporary directory outside a run, and each run its own inside one', async function () {
    const outside = toolOutputDir()
    expect(outside).contains('e2e-tool-output-')
    expect(toolOutputDir()).equals(outside)
    expect(inRun({}, () => toolOutputDir())).equals(outside)
    const own = async (dir: string): Promise<string[]> =>
      await inRun({}, async () => {
        currentRun()!.toolOutputDir = dir
        const seen = [toolOutputDir()]
        await new Promise(resolve => setImmediate(resolve))
        seen.push(toolOutputDir())
        return seen
      })
    // Interleaved: each run reads its own across the other's turn.
    expect(
      await Promise.all([
        own('/runs/a/tool-output'),
        own('/runs/b/tool-output')
      ])
    ).deep.equals([
      ['/runs/a/tool-output', '/runs/a/tool-output'],
      ['/runs/b/tool-output', '/runs/b/tool-output']
    ])
    expect(toolOutputDir()).equals(outside)
  })

  it('holds a stream to its cap: whole under it, head and tail over it', function () {
    const under = new CappedBytes(8)
    under.push(Buffer.from('abc'))
    under.push(Buffer.from('defgh'))
    expect(under.text()).equals('abcdefgh')
    const over = new CappedBytes(8)
    over.push(Buffer.from('abcdef'))
    over.push(Buffer.from('ghij'))
    over.push(Buffer.from('klmnop'))
    over.push(Buffer.from('qr'))
    expect(over.text()).equals('abcd\n[… 10 bytes in dropped …]\nopqr')
    expect(over.text('the ssh')).contains('in the ssh')
  })

  it('keeps at most half the cap plus one chunk of tail, and copies each byte once, however many chunks come', function () {
    const cap = 64
    const chunk = 5
    let copied = 0
    const bytes = new CappedBytes(cap, parts => {
      copied += parts.reduce((sum, part) => sum + part.length, 0)
      return Buffer.concat(parts)
    })
    let fed = ''
    for (let n = 0; n < cap * 300; n++) {
      const piece = String(n % 100000).padStart(chunk, '0')
      fed += piece
      bytes.push(Buffer.from(piece))
      expect(bytes.tailKept).at.most(cap / 2 + chunk)
      expect(bytes.keptBytes).at.most(cap + chunk)
      // A dropped chunk is let go at once, not only when its slots are spliced out.
      if (n % 97 === 0) {
        const { tail } = bytes as unknown as { tail: Buffer[] }
        expect(tail.reduce((sum, part) => sum + part.length, 0)).at.most(
          cap / 2 + chunk
        )
      }
    }
    expect(copied).equals(0)
    const text = bytes.text()
    expect(copied).at.most(cap + chunk)
    expect(text.startsWith(fed.slice(0, cap / 2))).equals(true)
    expect(text.endsWith(fed.slice(-cap / 2))).equals(true)
    expect(text).contains(`[… ${fed.length - cap} bytes in dropped …]`)
  })

  it('reads a file line by line in chunks, a line split across two chunks whole', function () {
    const dir = mkdtempSync(join(tmpdir(), 'capped-text-test-'))
    try {
      const file = join(dir, 'lines')
      writeFileSync(file, '0.033\nété 1.5\n\n2.25')
      const lines: string[] = []
      eachLineOfFile(file, line => lines.push(line), 4)
      expect(lines).deep.equals(['0.033', 'été 1.5', '', '2.25'])
      const whole: string[] = []
      writeFileSync(file, 'a\nb\n')
      eachLineOfFile(file, line => whole.push(line))
      expect(whole).deep.equals(['a', 'b'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
