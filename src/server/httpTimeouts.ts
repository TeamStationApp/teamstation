import type { Server } from 'node:http'

/**
 * How long the server leaves an idle keep-alive connection open.
 *
 * A reverse proxy keeps its idle connections to the server for its next
 * request, commonly for two minutes, and Node closes one after five seconds.
 * A server that closes first can reset a request already on its way, and a
 * proxy does not send a POST again, so the person's save fails. Outlasting
 * the proxy means that, while the server runs, the proxy is the one that
 * closes; a stop still closes them itself (`stopWorker`). Both clocks start as
 * an answer ends, so the thirty seconds over two minutes are for a proxy that
 * is late to close.
 */
export const KEEP_ALIVE_TIMEOUT_MS = 150_000

/**
 * How long a request's headers may take to arrive. It is above the idle time by
 * convention, for Node versions that count idle time against it; Node 24 does
 * not. The cost is that a client connecting without the proxy may take this
 * long over its headers, where Node allows a minute. It stays under Node's own
 * limit on the whole request (five minutes), which is unchanged.
 */
export const HEADERS_TIMEOUT_MS = 160_000

/** Sets both on `server`. Called before it accepts a connection. */
export function setHttpTimeouts(
  server: Pick<Server, 'keepAliveTimeout' | 'headersTimeout'>
): void {
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS
  server.headersTimeout = HEADERS_TIMEOUT_MS
}
