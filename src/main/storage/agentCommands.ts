import { randomUUID } from 'crypto'
import { getDb } from './db'

export interface AgentCommandRow {
  id: string
  command: string
  response: string
  model: string
  provider: string
  tool_calls: number
  created_at: string
}

export function addAgentCommand(input: {
  command: string
  response: string
  model?: string
  provider?: string
  toolCalls?: number
}): void {
  const db = getDb()
  db.prepare(
    `INSERT INTO agent_commands (id, command, response, model, provider, tool_calls, created_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`,
  ).run(
    randomUUID(),
    input.command,
    input.response,
    input.model || '',
    input.provider || '',
    input.toolCalls || 0,
  )
}

export function getAgentCommands(limit = 50): AgentCommandRow[] {
  const db = getDb()
  return db
    .prepare('SELECT * FROM agent_commands ORDER BY created_at DESC, rowid DESC LIMIT ?')
    .all(limit) as AgentCommandRow[]
}

export function clearAgentCommands(): void {
  const db = getDb()
  db.prepare('DELETE FROM agent_commands').run()
}
