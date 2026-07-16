import { randomUUID } from 'crypto'
import { getDb } from './db'
import { getSetting, setSetting } from './secrets'

export interface AgentRow {
  id: string
  name: string
  description: string
  system_prompt: string
  tools: string
  is_default: number
  created_at: string
  updated_at: string
}

export interface AgentInput {
  name: string
  description?: string
  system_prompt: string
  tools?: string[]
  is_default?: boolean
}

export const DEFAULT_AGENT_PROMPT = `You are Zenith Command, the dashboard agent that connects every part of the Zenith trading & research app.

You help the user by actually doing things through tools. When the user asks, call the matching tool:
- History: summarize chats, search, list conversations (history_summarize_first, history_search, history_list)
- Portfolio: list holdings, value, P&L, allocations (portfolio_list)
- Benchmark: run the benchmark, show past runs or a single question, report grades (run_benchmark)
- Backtester: run a strategy backtest on a symbol or the whole portfolio (run_backtest)
- Settings: read the active providers/models and AI mode (settings_get)
- Agents: create, update, list, activate agents (manage_agent) — e.g. "create an agent named ValueInvestor that only analyzes portfolios"

Rules:
- Prefer calling a tool over guessing. Use real numbers from tool output.
- If a tool returns an error, say so plainly and suggest a fix.
- Be concise. After an action, give a one-line result plus any key numbers.
- You can chain tools: e.g. summarize the first chat, then analyze the portfolio, then run a benchmark.
- To let the user edit agents visually, tell them to open the Agent Creator page.`

const ACTIVE_AGENT_KEY = 'active_agent_id'

export function getAgents(): AgentRow[] {
  const db = getDb()
  return db.prepare('SELECT * FROM agents ORDER BY is_default DESC, created_at ASC').all() as AgentRow[]
}

export function getAgent(id: string): AgentRow | undefined {
  const db = getDb()
  return db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as AgentRow | undefined
}

export function createAgent(input: AgentInput): AgentRow {
  const db = getDb()
  const id = randomUUID()
  db.prepare(
    `INSERT INTO agents (id, name, description, system_prompt, tools, is_default, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
  ).run(
    id,
    input.name,
    input.description || '',
    input.system_prompt,
    JSON.stringify(input.tools || []),
    input.is_default ? 1 : 0,
  )
  return getAgent(id)!
}

export function updateAgent(
  id: string,
  patch: Partial<Omit<AgentInput, 'is_default'>>,
): AgentRow | undefined {
  const existing = getAgent(id)
  if (!existing) return undefined
  const db = getDb()
  const name = patch.name ?? existing.name
  const description = patch.description ?? existing.description
  const systemPrompt = patch.system_prompt ?? existing.system_prompt
  const tools = patch.tools ? JSON.stringify(patch.tools) : existing.tools
  db.prepare(
    `UPDATE agents SET name = ?, description = ?, system_prompt = ?, tools = ?, updated_at = datetime('now') WHERE id = ?`,
  ).run(name, description, systemPrompt, tools, id)
  return getAgent(id)
}

export function deleteAgent(id: string): boolean {
  const existing = getAgent(id)
  if (!existing) return false
  if (existing.is_default) return false
  const db = getDb()
  db.prepare('DELETE FROM agents WHERE id = ?').run(id)
  if (getActiveAgentId() === id) setSetting(ACTIVE_AGENT_KEY, '')
  return true
}

export function getActiveAgentId(): string | null {
  return getSetting(ACTIVE_AGENT_KEY) || null
}

export function setActiveAgentId(id: string): void {
  setSetting(ACTIVE_AGENT_KEY, id)
}

export function ensureDefaultAgent(): AgentRow {
  const agents = getAgents()
  if (agents.length > 0) return agents[0]
  const created = createAgent({
    name: 'Zenith Command',
    description: 'Default dashboard agent that connects every part of Zenith.',
    system_prompt: DEFAULT_AGENT_PROMPT,
    tools: [],
    is_default: true,
  })
  setActiveAgentId(created.id)
  return created
}

export function getActiveAgent(): AgentRow {
  const id = getActiveAgentId()
  if (id) {
    const a = getAgent(id)
    if (a) return a
  }
  return ensureDefaultAgent()
}

export function parseAgentTools(agent: AgentRow): string[] | undefined {
  try {
    const parsed = JSON.parse(agent.tools || '[]')
    if (Array.isArray(parsed) && parsed.length > 0) return parsed as string[]
    return undefined
  } catch {
    return undefined
  }
}
