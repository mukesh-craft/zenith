export interface ModelInfo {
  id: string
  name: string
  contextLength?: number
  description?: string
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  tool_call_id?: string
  tool_calls?: ToolCall[]
}

export interface ToolCall {
  id: string
  type: 'function'
  function: {
    name: string
    arguments: string
  }
}

export interface ToolDefinition {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

export interface ChatParams {
  model: string
  messages: ChatMessage[]
  temperature?: number
  maxTokens?: number
  stream?: boolean
  tools?: ToolDefinition[]
  tool_choice?:
    | 'auto'
    | 'none'
    | { type: 'function'; function: { name: string } }
    | { type: string }
}

export interface ChatChunk {
  content: string
  finishReason?: string
}

export interface ChatResponse {
  content: string
  toolCalls: ToolCall[]
  finishReason?: string
}

export interface ModelProvider {
  id: string
  name: string
  baseUrl: string
  requiresApiKey: boolean

  listModels(apiKey?: string): Promise<ModelInfo[]>
  chat(params: ChatParams, apiKey: string): AsyncGenerator<ChatChunk, void, unknown>
  chatComplete(params: ChatParams, apiKey: string): Promise<ChatResponse>
  validateKey(apiKey: string): Promise<boolean>
}
