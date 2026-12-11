import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'

import { MIN_HANDLE_VERSION, parseHandle, readHandleFile } from './attach'
import { HarnessError } from './result'

const HANDLE = {
  version: 4,
  id: 'e2e-stack-20261112-140000',
  name: 'e2e-01',
  origin: 'https://e2e-01.example.test/',
  api: 'https://e2e-01.example.test/api/v1',
  machine: 'tm-abcdefgh23',
  serverLog: '/srv/e2e/log/api.log',
  hlsRoot: '/srv/e2e/media/work/videos',
  databaseUrl: 'postgres://u:p@127.0.0.1:5432/teamstation'
}

function scratch(): { dir: string; handle: (value: unknown) => string } {
  const root = mkdtempSync(join(tmpdir(), 'e2e-attach-'))
  let n = 0
  return {
    dir: join(root, 'stacks'),
    handle: value => {
      const file = join(root, `handle${n++}.json`)
      writeFileSync(
        file,
        typeof value === 'string' ? value : JSON.stringify(value)
      )
      return file
    }
  }
}

function thrown(run: () => unknown): Error {
  try {
    run()
  } catch (error) {
    return error as Error
  }
  throw new Error('expected a throw')
}

describe('a handed stack handle', function () {
  it('reads the handle file a runner hands over, and registers nothing', function () {
    const { dir, handle } = scratch()
    const file = handle(HANDLE)
    const entry = readHandleFile(file)
    expect(entry).deep.equals({
      id: HANDLE.id,
      origin: 'https://e2e-01.example.test',
      handle: HANDLE,
      handleFile: file
    })
    expect(existsSync(dir)).equals(false)
  })

  it('refuses a handle file that is missing, malformed or older than version 4, naming it', function () {
    const { dir, handle } = scratch()
    expect(MIN_HANDLE_VERSION).equals(4)
    const absent = join(dir, 'absent.json')
    const missing = thrown(() => readHandleFile(absent))
    expect(missing).instanceOf(HarnessError)
    expect(missing.message).equals(`No handle ${absent}`)
    const old = handle({ ...HANDLE, version: 3 })
    const older = thrown(() => readHandleFile(old))
    expect(older).instanceOf(HarnessError)
    expect(older.message).equals(
      `${old} is a version 3 stack handle; the runner writes 4 or later`
    )
    expect(thrown(() => readHandleFile(handle('{not json'))).message).includes(
      'not JSON'
    )
    // parseHandle keeps its own floor of 1; the runner's floor is readHandleFile's.
    expect(
      parseHandle(JSON.stringify({ ...HANDLE, version: 1 }), 'h').version
    ).equals(1)
  })

  it('calls a malformed handle a harness error', function () {
    const { handle } = scratch()
    const cases: Array<[unknown, string]> = [
      ['{not json', 'not JSON'],
      [[1], 'not a stack handle object'],
      [{ ...HANDLE, version: undefined }, 'no handle version'],
      [{ ...HANDLE, id: 'Has Spaces' }, 'no stack id'],
      [{ ...HANDLE, origin: 'e2e-01.example.test' }, 'no origin URL'],
      [{ ...HANDLE, api: 7 }, 'no api URL']
    ]
    for (const [value, message] of cases) {
      const error = thrown(() => readHandleFile(handle(value)))
      expect(error, message).instanceOf(HarnessError)
      expect(error.message).includes(message)
    }
    expect(
      parseHandle(JSON.stringify({ ...HANDLE, api: undefined }), 'h').api
    ).equals(undefined)
  })
})
