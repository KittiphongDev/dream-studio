import { app } from 'electron'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { DEFAULT_MCP_PORT } from './server'

/**
 * Registering DreamStudio with Claude Desktop.
 *
 * Claude Desktop is configured by a JSON file on disk; the alternative to writing it
 * here is a tutorial asking a musician to hand-edit JSON, which is where most people
 * would stop. The file is merged rather than replaced — other MCP servers the user has
 * configured must survive.
 */

const SERVER_KEY = 'dreamstudio'

interface ClaudeConfig {
  mcpServers?: Record<string, unknown>
  [key: string]: unknown
}

/** Where Claude Desktop keeps its configuration, per platform. */
export function claudeConfigPath(): string | null {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA
    return appData ? join(appData, 'Claude', 'claude_desktop_config.json') : null
  }
  if (process.platform === 'darwin') {
    return join(app.getPath('home'), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
  }
  // Claude Desktop does not ship for Linux; there is nothing to write.
  return null
}

/** The bridge script, whether running from source or from a packaged app. */
function bridgePath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'mcp-bridge.mjs')
    : join(app.getAppPath(), 'resources', 'mcp-bridge.mjs')
}

export interface ConnectResult {
  ok: boolean
  message: string
  configPath?: string
}

export async function connectToClaudeDesktop(port = DEFAULT_MCP_PORT): Promise<ConnectResult> {
  const configPath = claudeConfigPath()
  if (!configPath) {
    return { ok: false, message: 'Claude Desktop is not available on this platform.' }
  }

  let config: ClaudeConfig = {}
  try {
    config = JSON.parse(await readFile(configPath, 'utf8')) as ClaudeConfig
  } catch {
    // No config yet, or an unreadable one. Starting from an empty object is right for
    // the first case; for the second, overwriting a file we could not parse would
    // destroy the user's other servers, so bail out instead.
    try {
      await readFile(configPath)
      return {
        ok: false,
        message: `Could not read ${configPath} — it may be malformed. Fix or remove it and try again.`,
      }
    } catch {
      config = {}
    }
  }

  config.mcpServers = {
    ...config.mcpServers,
    [SERVER_KEY]: {
      // Electron's own binary, run as plain Node. Saves the user installing a
      // toolchain just to connect an app they already have.
      command: process.execPath,
      args: [bridgePath()],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        DREAMSTUDIO_MCP_PORT: String(port),
      },
    },
  }

  try {
    await mkdir(dirname(configPath), { recursive: true })
    await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
  } catch (error) {
    return {
      ok: false,
      message: `Could not write ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
    }
  }

  return {
    ok: true,
    configPath,
    message: 'Connected. Restart Claude Desktop and DreamStudio will appear in its tools.',
  }
}

export async function isConnectedToClaudeDesktop(): Promise<boolean> {
  const configPath = claudeConfigPath()
  if (!configPath) return false

  try {
    const config = JSON.parse(await readFile(configPath, 'utf8')) as ClaudeConfig
    return config.mcpServers !== undefined && SERVER_KEY in config.mcpServers
  } catch {
    return false
  }
}
