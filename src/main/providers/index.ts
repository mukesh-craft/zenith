import { ModelProvider } from './ModelProvider'
import { OpenAICompatibleProvider } from './openai'
import { AnthropicProvider } from './anthropic'
import { NIM_MODELS } from '../../shared/providerModels'

const DEFAULT_PROVIDERS: ModelProvider[] = [
  new OpenAICompatibleProvider('openai', 'OpenAI', 'https://api.openai.com/v1', true),
  new AnthropicProvider(),
  new OpenAICompatibleProvider('google', 'Google Gemini', 'https://generativelanguage.googleapis.com/v1beta/openai', true),
  new OpenAICompatibleProvider('groq', 'Groq', 'https://api.groq.com/openai/v1', true),
  new OpenAICompatibleProvider('openrouter', 'OpenRouter', 'https://openrouter.ai/api/v1', true),
  new OpenAICompatibleProvider('mistral', 'Mistral AI', 'https://api.mistral.ai/v1', true),
  new OpenAICompatibleProvider('deepseek', 'DeepSeek', 'https://api.deepseek.com/v1', true),
  new OpenAICompatibleProvider('cohere', 'Cohere', 'https://api.cohere.com/compatibility/v1', true),
  new OpenAICompatibleProvider('nim', 'NVIDIA NIM', 'https://integrate.api.nvidia.com/v1', true),
  new OpenAICompatibleProvider('ollama', 'Ollama (Local)', 'http://localhost:11434/v1', false),
  new OpenAICompatibleProvider('lmstudio', 'LM Studio (Local)', 'http://localhost:1234/v1', false),
  new OpenAICompatibleProvider('custom', 'Custom OpenAI-Compatible', '', true),
]

const providerMap = new Map<string, ModelProvider>()
for (const p of DEFAULT_PROVIDERS) {
  providerMap.set(p.id, p)
}

export function getProvider(id: string): ModelProvider | undefined {
  return providerMap.get(id)
}

export function getAllProviders(): ModelProvider[] {
  return Array.from(providerMap.values())
}

export function getProviderForChat(providerId: string, baseUrl?: string): ModelProvider {
  const provider = providerMap.get(providerId)
  if (provider) {
    if (providerId === 'custom' && baseUrl) {
      return new OpenAICompatibleProvider('custom', 'Custom', baseUrl, true)
    }
    return provider
  }
  return new OpenAICompatibleProvider(providerId, providerId, baseUrl || '', true)
}

export const NIM_MODEL = 'nvidia/nemotron-3-super-120b-a12b'
