import { expect } from 'chai'
import { describe, it } from 'mocha'

import { lintFile } from './lint'

describe('the module-state lint', function () {
  const SPEC = 'e2e/tests/a/b/c.e2e.ts'
  const found = (
    text: string,
    file = SPEC,
    options: { moduleState?: boolean } = {}
  ): string[] =>
    lintFile(file, `ctx.checkpoint()\n${text}`, options)
      .filter(row => row.rule === 'no-module-state')
      .map(row => row.detail)

  it('reports each top-level let and var in a spec, by its line', function () {
    expect(
      found(
        [
          'let ctx: E2eContext | undefined',
          'export let API = makeClient()',
          'var count = 0, total = 0',
          'let [first, second] = pair()'
        ].join('\n')
      )
    ).deep.equals([
      'line 2: `let ctx`: a module-level let is shared by every scenario the sweep runs at once; keep it in the scenario',
      'line 3: `let API`: a module-level let is shared by every scenario the sweep runs at once; keep it in the scenario',
      'line 4: `var count`: a module-level var is shared by every scenario the sweep runs at once; keep it in the scenario',
      'line 4: `var total`: a module-level var is shared by every scenario the sweep runs at once; keep it in the scenario',
      'line 5: `let [first, second]`: a module-level let is shared by every scenario the sweep runs at once; keep it in the scenario'
    ])
    expect(found('let shot = 0', 'e2e/tests/x/y/view.tsx')).length(1)
  })

  it('leaves a const, a scenario’s own let and a declare alone', function () {
    expect(
      found(
        [
          'const SHOTS = new Map<string, number>()',
          'declare var __coverage__: unknown',
          'export default {',
          '  run: async (ctx: unknown) => { let seen = 0; var more = 1; return seen + more }',
          '}',
          'function helper(): number {',
          '  let local = 1',
          '  return local',
          '}',
          'class Page { private state = 0 }',
          'for (let i = 0; i < 1; i++) SHOTS.set(String(i), i)',
          '// let commented = 1',
          "const text = 'let quoted = 1'",
          'SHOTS.set("written", 1)'
        ].join('\n')
      )
    ).deep.equals([])
  })

  it('reads specs and rigs, streaming ones too, and none when validate is not strict', function () {
    const text = 'let ctx = undefined'
    expect(found(text, 'e2e/rigs/a/rig.ts')).length(1)
    expect(
      found(text, 'e2e/rigs/a/rig.ts', { moduleState: false })
    ).deep.equals([])
    expect(found(text, 'e2e/core/harness.ts')).deep.equals([])
    expect(found(text, 'e2e/tests/streaming/a/b.e2e.ts')).length(1)
    expect(found(text, 'e2e/rigs/streaming/a.ts')).length(1)
  })
})

describe('the puppeteer lint', function () {
  const found = (file: string): string[] =>
    lintFile(file, "ctx.checkpoint()\nimport type { Page } from 'puppeteer'")
      .filter(row => row.rule === 'no-puppeteer')
      .map(row => row.file)

  it('lets the browser connection, the web session and the motion tool import it', function () {
    for (const name of ['browserCdp', 'motionCli', 'web'])
      expect(found(`e2e/core/${name}.ts`), name).deep.equals([])
  })

  it('reports a spec, a rig and another core file, one named motionCli too', function () {
    for (const file of [
      'e2e/tests/a/b/c.e2e.ts',
      'e2e/rigs/a/motionCli.ts',
      'e2e/core/harness.ts'
    ])
      expect(found(file)).deep.equals([file])
  })
})
