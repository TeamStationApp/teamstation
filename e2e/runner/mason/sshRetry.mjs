// Whether ssh failed before it reached the box, so that asking again is safe. A box
// restarting its services can let ssh time out or be refused before its banner; that
// is safe to try again. A session that was established and then dropped is not,
// since the command may have run.

/**
 * What ssh prints when it fails before the session exists: the TCP connect timing
 * out, refused or unroutable, the server's banner never coming, or the server
 * closing the connection during the identification exchange, before anything of the
 * command was sent. Each is matched at the start of a line, as ssh prints it.
 */
const CONNECT_PHASE = [
  /^ssh: connect to host \S+ port \d+: (Connection timed out|Operation timed out|Connection refused|No route to host)$/m,
  /^Connection timed out during banner exchange$/m,
  /^kex_exchange_identification: (Connection closed by remote host|read: Connection reset by peer)$/m
]

/**
 * Whether ssh failed before it reached the box: it exited 255 with a connect-phase
 * message. A session dropped mid-command (`Read from remote host …: Operation timed
 * out`, `Connection to … closed by remote host`, `client_loop: send disconnect`) is
 * not, because the command may have run.
 */
export const unreached = ({ code, stderr }) =>
  code === 255 && CONNECT_PHASE.some(pattern => pattern.test(stderr))
