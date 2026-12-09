import { expect } from 'chai'
import { describe, it } from 'mocha'

import { main } from './cli'

// Each reads the checkout's tracked files through git.
describe('validate --strict', function () {
  this.timeout(120000)

  it('prints how many rigs wait on their legacy category', async function () {
    const log = console.log
    const error = console.error
    const said: string[] = []
    console.log = () => undefined
    console.error = (line: string) => said.push(line)
    try {
      await main(['validate', '--strict'])
    } finally {
      console.log = log
      console.error = error
    }
    // Node prints a module's one-time DeprecationWarning (three's) through
    // console.error too, the first time anything loads it: only validate's
    // own lines are its answer.
    expect(
      said.filter(line => String(line).startsWith('validate:'))
    ).to.have.length(1)
    expect(said.find(line => String(line).startsWith('validate:'))).matches(
      /^validate: \d+ rig\(s\) wait for their legacy category before the lint reads them$/
    )
  })
  it('finds no spec that shapes a phone without declaring network-shaping', async function () {
    const log = console.log
    const error = console.error
    const printed: string[] = []
    console.log = (line: string) => printed.push(String(line))
    console.error = () => undefined
    try {
      await main(['validate', '--strict'])
    } finally {
      console.log = log
      console.error = error
    }
    const { problems } = JSON.parse(printed.join('\n')) as {
      problems: string[]
    }
    expect(
      problems.filter(problem => problem.includes('network-shaping'))
    ).deep.equals([])
  })
})
