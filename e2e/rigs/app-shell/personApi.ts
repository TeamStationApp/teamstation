import { expect } from 'chai'
import { argon2id } from 'hash-wasm'

import { nativePasswordKdf } from '../../../src/app/platform/passwordKdfNative'
import {
  asArgonParameters,
  asClientHash
} from '../../../src/common/passwordProtocol'

/**
 * The API as a world's person, with the password on the manifest: what a
 * phone scenario reads back of what the phone saved. It signs in the way
 * the app does, sending only the derived hash, through `fetch` alone, so a
 * phone spec reaches no module with device steps.
 */

export interface PersonApi {
  /** A GET of `path` under `/api/v1`, with its status and body. */
  get: (path: string) => Promise<{ status: number; text: string }>
  /** A PUT of `body` as JSON to `path` under `/api/v1`, with its status and body. */
  put: (
    path: string,
    body: unknown
  ) => Promise<{ status: number; text: string }>
}

async function post(api: string, path: string, body: unknown): Promise<any> {
  const answer = await fetch(`${api}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
  if (!answer.ok)
    expect.fail(`${path} answered ${answer.status} for the world's person`)
  return await answer.json()
}

/** Signs `who` in on the stack at `origin` and reads as them. */
export async function personApi(
  origin: string,
  who: { email: string; password: string }
): Promise<PersonApi> {
  const api = `${origin}/api/v1`
  const parameters = asArgonParameters(
    await post(api, '/auth/password/parameters', { email: who.email })
  )
  const clientHash = asClientHash(
    await nativePasswordKdf(
      who.password,
      parameters,
      async p =>
        await argon2id({
          password: p.password,
          salt: p.salt,
          memorySize: p.memory,
          iterations: p.iterations,
          parallelism: p.parallelism,
          hashLength: p.hashLength,
          outputType: 'binary'
        })
    )
  )
  const { token } = (await post(api, '/auth/password', {
    email: who.email,
    clientHash
  })) as { token: string }
  return {
    get: async path => {
      const answer = await fetch(`${api}${path}`, {
        headers: { authorization: `Bearer ${token}` }
      })
      return { status: answer.status, text: await answer.text() }
    },
    put: async (path, body) => {
      const answer = await fetch(`${api}${path}`, {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify(body)
      })
      return { status: answer.status, text: await answer.text() }
    }
  }
}
