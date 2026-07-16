import { ModelProvider, ModelInfo, ChatParams, ChatChunk, ChatResponse, ToolCall } from './ModelProvider'

export class OpenAICompatibleProvider implements ModelProvider {
  id: string
  name: string
  baseUrl: string
  requiresApiKey: boolean
  private defaultHeaders: Record<string, string>

  constructor(
    id: string,
    name: string,
    baseUrl: string,
    requiresApiKey: boolean = true,
    defaultHeaders: Record<string, string> = {}
  ) {
    this.id = id
    this.name = name
    this.baseUrl = baseUrl
    this.requiresApiKey = requiresApiKey
    this.defaultHeaders = defaultHeaders
  }

  async listModels(apiKey?: string): Promise<ModelInfo[]> {
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...this.defaultHeaders,
      }
      if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`

      const response = await fetch(`${this.baseUrl}/models`, { headers })
      if (!response.ok) {
        console.error(`Failed to list models for ${this.name}: ${response.status}`)
        return []
      }

      const data = await response.json() as any
      const models = data.data || data.models || []

      return models.map((m: any) => ({
        id: m.id,
        name: m.id,
        contextLength: m.context_length || m.max_model_len,
        description: m.description || '',
      }))
    } catch (err) {
      console.error(`Error listing models for ${this.name}:`, err)
      return []
    }
  }

  async *chat(params: ChatParams, apiKey: string): AsyncGenerator<ChatChunk, void, unknown> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...this.defaultHeaders,
    }
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`

    const body: any = {
      model: params.model,
      messages: params.messages,
      temperature: params.temperature ?? 0.7,
      stream: true,
    }
    if (params.maxTokens) body.max_tokens = params.maxTokens
    if (params.tools) body.tools = params.tools
    if (params.tool_choice) body.tool_choice = params.tool_choice

    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`${this.name} API error ${response.status}: ${errorText}`)
    }

    const reader = response.body?.getReader()
    if (!reader) throw new Error('No response body')

    const decoder = new TextDecoder()
    let buffer = ''

    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''

      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed || !trimmed.startsWith('data: ')) continue

        const data = trimmed.slice(6)
        if (data === '[DONE]') return

        try {
          const parsed = JSON.parse(data) as any
          const choice = parsed.choices?.[0]
          if (choice?.delta?.content) {
            yield { content: choice.delta.content, finishReason: choice.finish_reason || undefined }
          }
        } catch {
          // skip malformed lines
        }
      }
    }
  }

  async chatComplete(params: ChatParams, apiKey: string): Promise<ChatResponse> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...this.defaultHeaders,
    }
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`

    const body: any = {
      model: params.model,
      messages: params.messages,
      temperature: params.temperature ?? 0.7,
      stream: false,
    }
    if (params.maxTokens) body.max_tokens = params.maxTokens
    if (params.tools) body.tools = params.tools
    if (params.tool_choice) body.tool_choice = params.tool_choice

    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`${this.name} API error ${response.status}: ${errorText}`)
    }

    const data = await response.json() as any
    const choice = data.choices?.[0]
    const message = choice?.message

    return {
      content: message?.content || '',
      toolCalls: message?.tool_calls || [],
      finishReason: choice?.finish_reason,
    }
  }

  async validateKey(apiKey: string): Promise<boolean> {
    try {
      const models = await this.listModels(apiKey)
      return models.length > 0
    } catch {
      return false
    }
  }
}
