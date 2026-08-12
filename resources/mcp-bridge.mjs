/**
 * stdio-to-HTTP bridge for Claude Desktop.
 *
 * Claude Desktop launches MCP servers itself and talks to them over stdio, but
 * DreamStudio is a running application, not a process Claude Desktop can spawn. This
 * script is what Claude Desktop actually launches: it forwards each JSON-RPC message
 * to the local MCP endpoint the app is already serving, and writes the reply back.
 *
 * Deliberately dependency-free and run through Electron's bundled Node
 * (ELECTRON_RUN_AS_NODE=1), so a user never has to install a toolchain to connect.
 */

const PORT = process.env.DREAMSTUDIO_MCP_PORT || '4477'
const ENDPOINT = `http://127.0.0.1:${PORT}/mcp`

/** JSON-RPC id used for errors we synthesize before knowing the real one. */
const UNKNOWN_ID = null

function write(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function errorFor(id, code, message) {
  return { jsonrpc: '2.0', id: id ?? UNKNOWN_ID, error: { code, message } }
}

async function forward(message) {
  let response
  try {
    response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify(message),
    })
  } catch {
    // The app isn't running. Say so in the reply rather than dying, so Claude
    // Desktop shows a usable message instead of a dead server.
    if (message.id !== undefined) {
      write(
        errorFor(
          message.id,
          -32000,
          'DreamStudio is not running. Open the app and try again.',
        ),
      )
    }
    return
  }

  // Notifications get 202 with no body; there is nothing to send back.
  if (response.status === 202) return

  const text = await response.text()
  if (text.length === 0) return

  // The endpoint may answer as JSON or as a single SSE frame depending on the
  // request; unwrap the SSE form so the client always sees plain JSON-RPC.
  for (const payload of extractPayloads(text)) {
    process.stdout.write(`${payload}\n`)
  }
}

function extractPayloads(text) {
  const trimmed = text.trim()
  if (!trimmed.startsWith('event:') && !trimmed.startsWith('data:')) return [trimmed]

  return trimmed
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .filter((line) => line.length > 0)
}

// Newline-delimited JSON, which is the MCP stdio framing.
let buffer = ''
process.stdin.setEncoding('utf8')

process.stdin.on('data', (chunk) => {
  buffer += chunk

  let newline = buffer.indexOf('\n')
  while (newline !== -1) {
    const line = buffer.slice(0, newline).trim()
    buffer = buffer.slice(newline + 1)

    if (line.length > 0) {
      let message
      try {
        message = JSON.parse(line)
      } catch {
        write(errorFor(UNKNOWN_ID, -32700, 'Parse error'))
        newline = buffer.indexOf('\n')
        continue
      }
      void forward(message)
    }

    newline = buffer.indexOf('\n')
  }
})

process.stdin.on('end', () => process.exit(0))
