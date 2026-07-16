import { ModelProvider, ModelInfo, ChatParams, ChatChunk, ChatResponse, ToolCall } from './ModelProvider'

export class AnthropicProvider implements ModelProvider {
  id = 'anthropic'
  name = 'Anthropic'
  baseUrl = 'https://api.anthropic.com/v1'
  requiresApiKey = true

  async listModels(apiKey?: string): Promise<ModelInfo[]> {
    return [
      { id: 'claude-fable-5', name: 'Claude Fable 5', contextLength: 200000 },
      { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', contextLength: 200000 },
      { id: 'claude-opus-4.8', name: 'Claude Opus 4.8', contextLength: 200000 },
      { id: 'claude-opus-4.7', name: 'Claude Opus 4.7', contextLength: 200000 },
      { id: 'claude-sonnet-4.6', name: 'Claude Sonnet 4.6', contextLength: 200000 },
      { id: 'claude-3-7-sonnet-20250219', name: 'Claude 3.7 Sonnet', contextLength: 200000 },
      { id: 'claude-3-5-haiku-20241022', name: 'Claude 3.5 Haiku', contextLength: 200000 },
    ]
  }

  async *chat(params: ChatParams, apiKey: string): AsyncGenerator<ChatChunk, void, unknown> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    }

    const systemMsg = params.messages.find((m) => m.role === 'system')
    const nonSystemMsgs = params.messages.filter((m) => m.role !== 'system')

    const body: any = {
      model: params.model,
      messages: nonSystemMsgs.map((m) => ({ role: m.role, content: m.content })),
      max_tokens: params.maxTokens || 4096,
      stream: true,
    }
    if (systemMsg) body.system = systemMsg.content

    const response = await fetch(`${this.baseUrl}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`Anthropic API error ${response.status}: ${errorText}`)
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
          if (parsed.type === 'content_block_delta' && parsed.delta?.text) {
            yield { content: parsed.delta.text }
          } else if (parsed.type === 'message_stop') {
            return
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
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    }

    const systemMsg = params.messages.find((m) => m.role === 'system')
    const nonSystemMsgs = params.messages.filter((m) => m.role !== 'system')

    const body: any = {
      model: params.model,
      messages: nonSystemMsgs.map((m) => ({ role: m.role, content: m.content })),
      max_tokens: params.maxTokens || 4096,
      stream: false,
    }
    if (systemMsg) body.system = systemMsg.content

    if (params.tools) {
      body.tools = params.tools.map(t => ({
        name: t.function.name,
        description: t.function.description,
        input_schema: t.function.parameters,
      }))
    }

    const response = await fetch(`${this.baseUrl}/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`Anthropic API error ${response.status}: ${errorText}`)
    }

    const data = await response.json() as any
    const contentBlocks = data.content || []
    let text = ''
    const toolCalls: ToolCall[] = []

    for (const block of contentBlocks) {
      if (block.type === 'text') {
        text += block.text
      } else if (block.type === 'tool_use') {
        toolCalls.push({
          id: block.id,
          type: 'function',
          function: {
            name: block.name,
            arguments: JSON.stringify(block.input),
          }
        })
      }
    }

    return {
      content: text,
      toolCalls,
      finishReason: data.stop_reason,
    }
  }

  async validateKey(apiKey: string): Promise<boolean> {
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      }
      const response = await fetch(`${this.baseUrl}/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: 'claude-3-5-haiku-20241022',
          messages: [{ role: 'user', content: 'hi' }],
          max_tokens: 1,
        }),
      })
      return response.status !== 401
    } catch {
      return false
    }
  }
}
