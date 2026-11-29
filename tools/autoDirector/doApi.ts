/**
 * The few DigitalOcean API calls the auto-director tools make.
 *
 * The token comes from the environment and nowhere else, and no message this
 * module builds can contain it: an error names the method, the path, the
 * status and what DigitalOcean said, which is all anybody needs to act on it.
 */

const BASE = 'https://api.digitalocean.com/v2'

export interface DoApi {
  get: <T>(path: string) => Promise<T>
  post: <T>(path: string, body: unknown) => Promise<T>
  put: <T>(path: string, body: unknown) => Promise<T>
  del: (path: string, body?: unknown) => Promise<void>
}

/** `DIGITALOCEAN_TOKEN`, which the caller sets in memory from the vault. */
export function tokenFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const token = (env.DIGITALOCEAN_TOKEN ?? '').trim()
  if (token === '') throw new Error('DIGITALOCEAN_TOKEN is not set')
  return token
}

export function doApi(token: string, fetcher: typeof fetch = fetch): DoApi {
  async function call(
    method: string,
    path: string,
    body?: unknown
  ): Promise<unknown> {
    const response = await fetcher(`${BASE}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json'
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    const text = await response.text()
    if (!response.ok) {
      let said = text.slice(0, 300)
      try {
        const parsed = JSON.parse(text) as { message?: string; id?: string }
        said = parsed.message ?? parsed.id ?? said
      } catch {}
      throw new Error(`${method} ${path} answered ${response.status}: ${said}`)
    }
    return text === '' ? undefined : JSON.parse(text)
  }

  return {
    get: async <T>(path: string) => (await call('GET', path)) as T,
    post: async <T>(path: string, body: unknown) =>
      (await call('POST', path, body)) as T,
    put: async <T>(path: string, body: unknown) =>
      (await call('PUT', path, body)) as T,
    del: async (path: string, body?: unknown) => {
      await call('DELETE', path, body)
    }
  }
}
