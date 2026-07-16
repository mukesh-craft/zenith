export interface SearchResult {
  title: string
  url: string
  snippet: string
}

export interface FetchResult {
  title: string
  url: string
  text: string
  excerpt: string
}

export interface ToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
}

export interface ToolResult {
  toolCallId: string
  name: string
  content: string
}

export interface AgentTool {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute: (args: Record<string, unknown>) => Promise<string>
}
