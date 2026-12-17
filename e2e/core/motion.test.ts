import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  analyzeMotion,
  type Box,
  checkMotion,
  fileSafe,
  MotionError,
  type MotionFrame,
  type MotionPage,
  type MotionSamples,
  stripFrames
} from './motion'

const viewport = { width: 400, height: 800 }

/** One element's boxes over frames 16 ms apart, `null` where it is not on the page. */
function samples(
  series: Record<string, Array<Box | null>>,
  text: string[] = []
): MotionSamples {
  const n = Math.max(...Object.values(series).map(s => s.length))
  const frames: MotionFrame[] = []
  for (let i = 0; i < n; i++) {
    const boxes: Record<string, Box> = {}
    for (const [label, s] of Object.entries(series))
      if (s[i] != null) boxes[label] = s[i]!
    frames.push({ t: i * 16 - 16, boxes })
  }
  const tracks = Object.fromEntries(
    Object.keys(series).map(label => [
      label,
      { label, text: text.includes(label) }
    ])
  )
  return { frames, tracks, viewport }
}

const at = (y: number, opacity = 1, h = 20, shown = 1): Box => [
  10,
  y,
  100,
  h,
  opacity,
  shown
]

describe('analyzeMotion', () => {
  it('flags a move made in one frame and settled there', () => {
    const flags = analyzeMotion(
      samples({ 'Step 2': [at(600), at(600), at(100), at(100), at(100)] })
    )
    expect(flags).to.have.length(1)
    expect(flags[0]).to.include({
      kind: 'snap',
      edge: 'top',
      from: 600,
      to: 100,
      px: 500
    })
    expect(flags[0].times).to.deep.equal([0, 16])
  })

  it('passes an eased move, however large its first step', () => {
    expect(
      analyzeMotion(
        samples({
          'Step 2': [at(981), at(981), at(323), at(310), at(290), at(290)]
        })
      )
    ).to.deep.equal([])
    // and one whose last step is large after steps the same way
    expect(
      analyzeMotion(samples({ a: [at(0), at(2), at(30), at(30)] }))
    ).to.deep.equal([])
  })

  it('groups elements that jumped together into one flag', () => {
    const flags = analyzeMotion(
      samples({
        a: [at(500), at(100), at(100)],
        b: [at(540), at(140), at(140)],
        c: [at(10), at(10), at(10)]
      })
    )
    expect(flags).to.have.length(1)
    expect(flags[0].elements).to.deep.equal(['a', 'b'])
    expect(flags[0].detail).to.match(
      /^2 elements \(a, b\) jumped 400 px together/
    )
  })

  it('names the first five of a large group', () => {
    const series: Record<string, Array<Box | null>> = {}
    for (let i = 0; i < 7; i++)
      series[`e${i}`] = [at(300 + i * 30), at(100 + i * 30), at(100 + i * 30)]
    expect(analyzeMotion(samples(series))[0].detail).to.include(
      'e0, e1, e2, e3, e4 and 2 more'
    )
  })

  it('flags appearing and leaving at full opacity in one frame', () => {
    const flags = analyzeMotion(
      samples({ toast: [null, at(100), at(100), null] })
    )
    expect(flags.map(f => f.kind)).to.deep.equal(['pop-in', 'pop-out'])
  })

  it('passes a fade in and a fade out', () => {
    expect(
      analyzeMotion(
        samples({
          toast: [
            null,
            at(100, 0.1),
            at(100, 0.6),
            at(100),
            at(100, 0.4),
            at(100, 0.01),
            null
          ]
        })
      )
    ).to.deep.equal([])
  })

  it('passes a view that grows open from a clipped parent', () => {
    expect(
      analyzeMotion(
        samples({
          row: [
            at(100, 1, 20, 0),
            at(100, 1, 20, 0.3),
            at(100, 1, 20, 0.8),
            at(100)
          ]
        })
      )
    ).to.deep.equal([])
  })

  it('flags a view that is unclipped whole in one frame where it stands', () => {
    expect(
      analyzeMotion(samples({ row: [at(100, 1, 20, 0), at(100)] }))[0].kind
    ).to.equal('pop-in')
  })

  it('treats sliding in from off the viewport or a clip as a move', () => {
    // A sheet from below the window, eased: clean.
    expect(
      analyzeMotion(samples({ sheet: [at(900), at(500), at(420), at(400)] }))
    ).to.deep.equal([])
    // A row clipped below the fold that eases up into view: clean.
    expect(
      analyzeMotion(
        samples({ step: [at(1020, 1, 20, 0), at(512), at(442), at(326)] })
      )
    ).to.deep.equal([])
    // Leaving the same way, eased: clean.
    expect(
      analyzeMotion(samples({ sheet: [at(400), at(420), at(500), at(900)] }))
    ).to.deep.equal([])
  })

  it('calls a one-frame exit of something whose enter had frames an exit snap', () => {
    const entered = new Set<string>()
    expect(
      analyzeMotion(
        samples({ sheet: [null, at(100, 0.3), at(100, 0.8), at(100)] }),
        { entered }
      )
    ).to.deep.equal([])
    expect(entered.has('sheet')).to.equal(true)
    const flags = analyzeMotion(samples({ sheet: [at(100), null] }), {
      entered
    })
    expect(flags[0]).to.include({ kind: 'exit-snap' })
    expect(flags[0].detail).to.include('its enter had frames')
  })

  it('flags a move that starts the wrong way', () => {
    const flags = analyzeMotion(
      samples({ step2: [at(500), at(650), at(300), at(120), at(100)] })
    )
    expect(flags).to.have.length(1)
    expect(flags[0]).to.include({
      kind: 'backwards',
      edge: 'top',
      from: 500,
      to: 650
    })
  })

  it('flags a text leaf drawn squashed or stretched', () => {
    const flags = analyzeMotion(
      samples(
        {
          'No date windows.': [
            at(100, 1, 38),
            at(100, 1, 295),
            at(100, 1, 150),
            at(100, 1, 60),
            at(100, 1, 38)
          ]
        },
        ['No date windows.']
      )
    )
    const distort = flags.filter(f => f.kind === 'distort')
    expect(distort).to.have.length(1)
    expect(distort[0]).to.include({ edge: 'height', from: 38, to: 295 })
  })

  it('lets a container change size but not a text leaf', () => {
    expect(
      analyzeMotion(
        samples({
          card: [
            at(100, 1, 38),
            at(100, 1, 120),
            at(100, 1, 200),
            at(100, 1, 240),
            at(100, 1, 250)
          ]
        })
      )
    ).to.deep.equal([])
  })

  describe('with Reduce Motion', () => {
    it('passes a move made while faded, as a cross-fade does', () => {
      expect(
        analyzeMotion(
          samples({ a: [at(600), at(600, 0.5), at(100, 0.4), at(100)] }),
          { reducedMotion: true }
        )
      ).to.deep.equal([])
    })

    it('still flags a move at full opacity', () => {
      expect(
        analyzeMotion(samples({ a: [at(600), at(100), at(100)] }), {
          reducedMotion: true
        })[0].kind
      ).to.equal('snap')
    })

    it('flags a slide at full opacity', () => {
      const flags = analyzeMotion(
        samples({ sheet: [at(700), at(600), at(500), at(400), at(400)] }),
        { reducedMotion: true }
      )
      expect(flags.map(f => f.kind)).to.deep.equal(['reduced-slide'])
      expect(flags[0].px).to.equal(300)
    })

    it('passes a short drift', () => {
      expect(
        analyzeMotion(samples({ a: [at(100), at(105), at(110), at(112)] }), {
          reducedMotion: true
        })
      ).to.deep.equal([])
    })
  })

  it('drops flags naming only ignored elements', () => {
    const s = samples({
      editor: [at(500), at(100), at(100)],
      'Step 2': [at(540), at(140), at(140)],
      gone: [at(10), null]
    })
    expect(
      analyzeMotion(s, { ignore: ['editor', /^gone$/] }).map(f => f.elements)
    ).to.deep.equal([['editor', 'Step 2']])
    expect(
      analyzeMotion(samples({ editor: [at(500), at(100), at(100)] }), {
        ignore: ['editor']
      })
    ).to.deep.equal([])
  })

  it('ignores what is never on the page, and moves off the viewport', () => {
    const s = samples({ a: [null, null] })
    expect(analyzeMotion(s)).to.deep.equal([])
    expect(
      analyzeMotion(
        samples({
          far: [at(2000, 1, 20, 0), at(1500, 1, 20, 0), at(1500, 1, 20, 0)]
        })
      )
    ).to.deep.equal([])
  })
})

describe('stripFrames', () => {
  it('keeps the frame before each flag and the two after', () => {
    const shots = [0, 100, 200, 300, 400, 500].map(t => ({
      t: 1000 + t,
      data: String(t)
    }))
    const flag = {
      kind: 'snap' as const,
      elements: ['a'],
      frames: [1, 2],
      times: [150, 210],
      detail: ''
    }
    expect(stripFrames(shots, 1000, [flag]).map(f => f.data)).to.deep.equal([
      '100',
      '200',
      '300'
    ])
    // a flag after the last frame keeps the last two
    expect(
      stripFrames(shots, 1000, [{ ...flag, times: [900] }]).map(f => f.ms)
    ).to.deep.equal([400, 500])
  })
})

describe('fileSafe', () => {
  it('makes a label a file name', () => {
    expect(fileSafe('Q20 remove (motion)')).to.equal('Q20-remove-motion')
    expect(fileSafe('***')).to.equal('motion')
  })
})

/** A page that answers the sampler's calls with canned frames. */
function fakePage(
  frames: MotionFrame[],
  opts: { cdp?: boolean; quiet?: number[] } = {}
): MotionPage & { calls: string[]; shots: string[] } {
  const calls: string[] = []
  const shots: string[] = []
  const quiet = [...(opts.quiet ?? [1000])]
  let onFrame:
    | ((e: {
        data: string
        sessionId: number
        metadata: { timestamp?: number }
      }) => void)
    | undefined
  const page: MotionPage & { calls: string[]; shots: string[] } = {
    calls,
    shots,
    evaluate: async script => {
      calls.push(script.length > 60 ? 'SAMPLER' : script)
      if (script === 'window.__motion.frames.length') return 3
      if (script === 'performance.now()') return 1000
      if (script === 'window.__motion.quietFor()') return quiet.shift() ?? 1000
      if (script === 'window.__motion.stop()')
        return { frames, tracks: { a: { label: 'a', text: false } }, viewport }
      return undefined
    }
  }
  if (opts.cdp === true) {
    page.createCDPSession = async () => ({
      on: (_event, cb) => {
        onFrame = cb
      },
      send: async method => {
        calls.push(method)
        if (method === 'Page.startScreencast')
          onFrame?.({
            data: 'AAAA',
            sessionId: 1,
            metadata: { timestamp: Date.now() / 1000 + 0.05 }
          })
      },
      detach: async () => undefined
    })
    page.browser = () => ({
      newPage: async () => ({
        setContent: async (html: string) => {
          shots.push(html)
        },
        screenshot: async () => undefined,
        close: async () => undefined
      })
    })
  }
  return page
}

describe('checkMotion', () => {
  const dir = (): string => mkdtempSync(join(tmpdir(), 'motion-'))
  const snapFrames = (): MotionFrame[] => [
    { t: 990, boxes: { a: at(500) } },
    { t: 1010, boxes: { a: at(100) } },
    { t: 1030, boxes: { a: at(100) } }
  ]

  it('samples around the action and writes a clean report', async () => {
    const page = fakePage(
      [
        { t: 990, boxes: { a: at(100) } },
        { t: 1010, boxes: { a: at(100) } }
      ],
      { quiet: [10, 1000] }
    )
    let acted = false
    const out = dir()
    const report = await checkMotion(
      page,
      'open the sheet',
      async () => {
        acted = true
      },
      { dir: out, quietMs: 600 }
    )
    expect(acted).to.equal(true)
    expect(report.flags).to.deep.equal([])
    expect(report.frames).to.equal(2)
    expect(report.strip).to.equal(undefined)
    const written = JSON.parse(readFileSync(report.report, 'utf8'))
    expect(written.samples.frames[0].t).to.equal(-10)
    expect(page.calls[0]).to.equal('SAMPLER')
  })

  it('draws a strip for a flag from the screencast', async () => {
    const page = fakePage(snapFrames(), { cdp: true })
    const report = await checkMotion(
      page,
      'remove <window>',
      async () => undefined,
      { dir: dir() }
    )
    expect(report.flags.map(f => f.kind)).to.deep.equal(['snap'])
    expect(report.strip).to.match(/remove-window-strip\.png$/)
    expect(page.shots[0]).to.include('remove &lt;window>')
    expect(page.calls).to.include('Page.stopScreencast')
  })

  it('throws when strict and flagged', async () => {
    let error: unknown
    try {
      await checkMotion(
        fakePage(snapFrames()),
        'remove',
        async () => undefined,
        { dir: dir(), strict: true, maxMs: 50 }
      )
    } catch (e) {
      error = e
    }
    expect(error).to.be.instanceOf(MotionError)
    expect((error as MotionError).message).to.match(
      /motion check "remove": 1 flag/
    )
  })
})
