import { app, safeStorage } from 'electron'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * The user's Anthropic API key.
 *
 * Encrypted with the OS keychain (Keychain on macOS, DPAPI on Windows, libsecret
 * on Linux) and written to the app's own data directory. If the platform can't
 * encrypt, the key is **not stored at all** rather than being written in plain
 * text — a key on disk in the clear is worse than asking for it again.
 *
 * The key never crosses the IPC bridge back to the renderer. The renderer can ask
 * whether one is stored, and can set or clear it, but cannot read it.
 */

function keyPath(): string {
  return join(app.getPath('userData'), 'anthropic-key.bin')
}

export function canStoreKey(): boolean {
  return safeStorage.isEncryptionAvailable()
}

export async function hasKey(): Promise<boolean> {
  return (await loadKey()) !== null
}

export async function loadKey(): Promise<string | null> {
  if (!canStoreKey()) return null

  try {
    const encrypted = await readFile(keyPath())
    const key = safeStorage.decryptString(encrypted).trim()
    return key.length > 0 ? key : null
  } catch {
    // Missing file, or a key encrypted under a different OS user or machine.
    return null
  }
}

export async function saveKey(key: string): Promise<void> {
  const trimmed = key.trim()
  if (trimmed.length === 0) {
    await clearKey()
    return
  }

  if (!canStoreKey()) {
    throw new Error(
      'This system has no secure credential store available, so the key cannot be saved safely.',
    )
  }

  await writeFile(keyPath(), safeStorage.encryptString(trimmed))
}

export async function clearKey(): Promise<void> {
  await rm(keyPath(), { force: true })
}
