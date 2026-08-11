/** Who made a change. The activity feed distinguishes AI and MCP edits from the
 *  user's own, because seeing what the AI did is the basis for trusting it. */
export type CommitSource = 'user' | 'ai' | 'mcp' | 'system'

export interface HistoryEntry {
  id: string
  /** User-facing description, e.g. "Added track Bass" or "Transposed bars 9-16 +2 st". */
  label: string
  source: CommitSource
  at: string
}
