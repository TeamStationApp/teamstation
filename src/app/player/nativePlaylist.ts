/** The API's media playlist of one video, up to its file name. */
const API_MEDIA_PLAYLIST =
  /^([^?#]*\/api\/v1\/videos\/[^/?#]+\/hls\/)index\.m3u8(?=[?#]|$)/

/**
 * What Apple's own HLS player is given to load for a playlist address: the
 * master playlist in front of the API's `index.m3u8`, and any other address
 * as it is.
 *
 * The playback answer names a live video's media playlist, because the page
 * reads that address itself: whether the footage grows, and whether the
 * playlist was closed (`livePlaylistWatch.ts`, `liveRejoin.ts`). The installed
 * apps read the live end from the same address (`livePlaylistEnd.ts`). Safari
 * on iOS 27 given that media playlist bare often asks for one segment over and
 * over and shows nothing (#690); given the master in front of it, which names
 * the codecs, it plays.
 *
 * The token in the query is signed for the video, not for one file, so it
 * holds for both.
 */
export function masterPlaylistUrl(url: string): string {
  return url.replace(API_MEDIA_PLAYLIST, '$1master.m3u8')
}
