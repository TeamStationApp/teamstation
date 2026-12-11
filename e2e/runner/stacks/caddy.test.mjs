// The four Caddy snippets a pool stack's Caddyfile is built from: the invariants
// production's copies hold, which the copy here must keep.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

const TEXT = readFileSync(new URL('./caddy.snippets', import.meta.url), 'utf8')

/** One snippet, from its name to its closing brace at the left margin. */
function snippet(name) {
  const start = TEXT.indexOf(`(${name}) {`)
  assert.ok(start >= 0, `no (${name}) snippet`)
  return TEXT.slice(start, TEXT.indexOf('\n}\n', start) + 3)
}

describe('the Caddy snippets', () => {
  it('holds exactly the four snippets a stack imports, and no site of its own', () => {
    assert.deepEqual(
      [...TEXT.matchAll(/^\((\w+)\) \{$/gm)].map(([, name]) => name),
      [
        'securityHeaders',
        'teamstationApi',
        'teamstationSite',
        'siteAppLinkPaths'
      ]
    )
    assert.doesNotMatch(TEXT, /^[a-z.]*teamstation\.app/m)
    assert.doesNotMatch(TEXT, /^\s*import [a-z/]+\.(caddy|conf)/m)
  })

  it('compresses the HLS playlists from the API, and nothing else', () => {
    const api = snippet('teamstationApi')
    assert.match(
      api,
      /^\t@hls path_regexp hls \^\/api\/v1\/videos\/\[\^\/\]\+\/hls\/\[\^\/\]\+\\\.m3u8\$\n\tencode @hls zstd gzip \{\n/m
    )
    assert.match(
      api,
      /^\tencode @hls zstd gzip \{\n\t\tmatch header Content-Type application\/vnd\.apple\.mpegurl\*\n\t\}\n/m
    )
    assert.equal(api.match(/^\s*encode\b/gm).length, 1)
    const matcher = new RegExp(/^\t@hls path_regexp hls (\S+)$/m.exec(api)[1])
    assert.ok(matcher.test('/api/v1/videos/vid_abc/hls/index.m3u8'))
    assert.ok(!matcher.test('/api/v1/videos/vid_abc/hls/seg000001.m4s'))
    assert.ok(!matcher.test('/media/1/token/videos/vid_abc/index.m3u8'))
  })

  it("serves media from the stack's own root, and names no server path of production's", () => {
    const api = snippet('teamstationApi')
    assert.match(api, /^\t\t\troot \* \{args\[1\]\}$/m)
    assert.doesNotMatch(TEXT, /\/mnt\/|\/srv\/teamstation\b/)
  })

  it('sends the security headers, deferred, and defaults the referrer and framing policies alone', () => {
    const headers = snippet('securityHeaders')
    const block = /^\theader \{\n\t\tdefer\n([\s\S]*?)^\t\}\n/m.exec(
      headers
    )?.[1]
    assert.ok(block != null, 'no deferred header block')
    assert.match(block, /^\t\tStrict-Transport-Security "\{args\[0\]\}"$/m)
    assert.match(block, /^\t\tX-Content-Type-Options nosniff$/m)
    assert.match(block, /^\t\tX-Frame-Options SAMEORIGIN$/m)
    assert.match(block, /^\t\t-Server$/m)
    assert.doesNotMatch(block, /Referrer-Policy|Content-Security-Policy/)
    assert.match(
      headers,
      /^\theader \?Referrer-Policy strict-origin-when-cross-origin$/m
    )
    assert.match(
      headers,
      /^\theader \?Content-Security-Policy "frame-ancestors 'self'"$/m
    )
  })
})
