import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http'

import { describeSong } from '../../shared/song'
import { toolsAsJsonSchema } from '../../shared/tools/definitions'
import type { SongStore } from '../song/store'
import { executeTool } from '../tools/registry'

/**
 * The MCP server.
 *
 * Exposes the same tool surface the in-app assistant uses, so Claude Desktop can drive
 * the studio directly. The low-level `Server` is used rather than `McpServer` because
 * the tool schemas are already generated from Zod in `shared/tools` — handing those
 * exact schemas over keeps the contract identical for both consumers, which is the
 * whole point of defining the surface once.
 *
 * Bound to 127.0.0.1 only. This is a local bridge, never a network service.
 */

export const DEFAULT_MCP_PORT = 4477

const SERVER_INFO = { name: 'dreamstudio', version: '0.1.0' } as const

export class McpBridge {
  private http: HttpServer | null = null
  private boundPort: number | null = null

  constructor(private readonly store: SongStore) {}

  get isRunning(): boolean {
    return this.http !== null
  }

  get port(): number | null {
    return this.boundPort
  }

  async start(port: number = DEFAULT_MCP_PORT): Promise<number> {
    if (this.http) return this.boundPort ?? port

    const http = createServer((request, response) => {
      void this.handle(request, response)
    })

    await new Promise<void>((resolve, reject) => {
      http.once('error', reject)
      // Loopback only — an MCP server reachable from the network would let anything
      // on the LAN rewrite the user's song.
      http.listen(port, '127.0.0.1', () => {
        http.removeListener('error', reject)
        resolve()
      })
    })

    this.http = http
    this.boundPort = port
    return port
  }

  async stop(): Promise<void> {
    const http = this.http
    if (!http) return

    this.http = null
    this.boundPort = null
    await new Promise<void>((resolve) => http.close(() => resolve()))
  }

  /**
   * Each request gets its own server and transport.
   *
   * That is the stateless Streamable HTTP pattern: there is no session to keep, and a
   * per-request pair means a client that disconnects mid-call can't leave a
   * half-open transport behind.
   */
  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!request.url?.startsWith('/mcp')) {
      response.writeHead(404).end()
      return
    }

    let body: unknown
    try {
      body = await readJson(request)
    } catch {
      response.writeHead(400, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'Malformed JSON' }))
      return
    }

    const server = this.createServer()
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })

    response.on('close', () => {
      void transport.close()
      void server.close()
    })

    await server.connect(transport)
    await transport.handleRequest(request, response, body)
  }

  private createServer(): Server {
    const server = new Server(SERVER_INFO, { capabilities: { tools: {}, resources: {} } })

    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: toolsAsJsonSchema().map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
      })),
    }))

    server.setRequestHandler(CallToolRequestSchema, (request) => {
      const result = executeTool(request.params.name, request.params.arguments ?? {}, {
        store: this.store,
        source: 'mcp',
      })

      // A failed tool comes back as an error *result* rather than a protocol error, so
      // the model can read what went wrong and recover on its next turn.
      return {
        content: [{ type: 'text' as const, text: result.text }],
        isError: !result.ok,
      }
    })

    return server
  }

  /** The current song as text, for callers that want it without a tool call. */
  describe(): string {
    return describeSong(this.store.getSong(), 'outline')
  }
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)

  const raw = Buffer.concat(chunks).toString('utf8')
  return raw.length === 0 ? undefined : JSON.parse(raw)
}
