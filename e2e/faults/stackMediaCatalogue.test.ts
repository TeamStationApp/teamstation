import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, describe, it } from 'mocha'

import type { MediaIndex } from './stackMedia'
import {
  catalogueFor,
  indexObjects,
  packagedLayout,
  playlistSeconds,
  recordingArgs
} from './stackMediaCatalogue'

describe('making the stack-media catalogue', function () {
  const dir = mkdtempSync(join(tmpdir(), 'stack-media-catalogue-'))
  after(function () {
    rmSync(dir, { recursive: true, force: true })
  })

  it('reads a playlist’s length from its segments', function () {
    expect(
      playlistSeconds(
        '#EXTM3U\n#EXTINF:6.000000,\nseg0.m4s\n#EXTINF:6.000000,\nseg1.m4s\n#EXTINF:0.300000,\nseg2.m4s\n#EXT-X-ENDLIST\n'
      )
    ).equals(12.3)
  })

  it('lists a packaged layout’s files, sizes and length', function () {
    const out = join(dir, 'Home', 'segments')
    mkdirSync(out, { recursive: true })
    writeFileSync(join(out, 'video.m3u8'), '#EXTINF:2.5,\nseg000000.m4s\n')
    writeFileSync(join(out, 'seg000000.m4s'), 'abcd')
    writeFileSync(join(out, '.hidden'), 'x')
    expect(packagedLayout(out)).deep.equals({
      durationSec: 2.5,
      bytes: 31,
      files: [
        ['seg000000.m4s', 4],
        ['video.m3u8', 27]
      ]
    })
  })

  it('lists every object of an index, and the catalogue that names it', function () {
    const index = {
      testPattern: {
        angles: {
          '1st': {
            segments: { durationSec: 1, bytes: 3, files: [['init.mp4', 3]] },
            'single-file': {
              durationSec: 1,
              bytes: 4,
              files: [['video.mp4', 4]]
            }
          }
        }
      },
      recording: { name: 'recording.mp4', bytes: 9 }
    } as unknown as MediaIndex
    expect(indexObjects(index)).deep.equals([
      ['test-pattern/1st/segments/init.mp4', 3],
      ['test-pattern/1st/single-file/video.mp4', 4],
      ['recording/recording.mp4', 9]
    ])
    expect(
      catalogueFor(
        { endpoint: 'https://sfo3.digitaloceanspaces.com' },
        'ab12',
        77
      )
    ).deep.equals({
      version: 1,
      source: {
        endpoint: 'https://sfo3.digitaloceanspaces.com',
        prefix: 'e2e-fixtures/stack-media/ab12'
      },
      index: { sha256: 'ab12', bytes: 77 }
    })
  })

  it('encodes the recording with VideoToolbox, an hour of 640x360 at 30 and a tone', function () {
    const text = recordingArgs('out.mp4').join(' ')
    expect(text).match(/testsrc2=size=640x360:rate=30:duration=3600/)
    expect(text).match(/sine=frequency=440:sample_rate=48000:duration=3600/)
    expect(text).match(/-c:v h264_videotoolbox/)
    expect(text).match(/-g 60 /)
    expect(text).match(/-movflags \+faststart out\.mp4$/)
  })
})
