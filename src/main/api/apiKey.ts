import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { ApiProviderId } from '@shared/apiProviders'

// The user's API keys, one for each service, encrypted with the Windows account's key in one file.
// A key is only ever sent to its own service's address (apiAgent, apiModels), never logged, never
// shown back (Settings sees the last four characters), and never reachable over Remote access.

function keyFile(): string {
  return join(app.getPath('userData'), 'api-keys.bin')
}

function readAll(): Partial<Record<ApiProviderId, string>> {
  const file = keyFile()
  if (!existsSync(file)) return {}
  try {
    const parsed = JSON.parse(safeStorage.decryptString(readFileSync(file))) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Partial<Record<ApiProviderId, string>>) : {}
  } catch {
    return {} // saved on another computer or Windows account: enter them again
  }
}

export function apiKey(provider: ApiProviderId): string | null {
  return readAll()[provider]?.trim() || null
}

export function setApiKey(provider: ApiProviderId, key: string | null): void {
  const all = readAll()
  const value = key?.trim()
  if (value) all[provider] = value
  else delete all[provider]
  if (!safeStorage.isEncryptionAvailable()) throw new Error("This computer can't encrypt keys right now, so the key wasn't saved.")
  writeFileSync(keyFile(), safeStorage.encryptString(JSON.stringify(all)))
}

/** What Settings shows: whether a key is saved, and its last four characters. */
export function apiKeyStatus(provider: ApiProviderId): { saved: boolean; hint?: string } {
  const key = apiKey(provider)
  return key ? { saved: true, hint: `••••${key.slice(-4)}` } : { saved: false }
}
