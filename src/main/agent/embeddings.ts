import { getDb } from '../storage/db'

export async function embedText(
  text: string,
  providerBaseUrl: string,
  apiKey: string,
  model: string = 'text-embedding-3-small'
): Promise<number[] | null> {
  try {
    const cleanText = text.replace(/\n/g, ' ').substring(0, 8000)

    const res = await fetch(`${providerBaseUrl}/v1/embeddings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model, input: cleanText }),
    })

    if (!res.ok) return null

    const data = await res.json() as { data?: { embedding: number[] }[] }
    return data?.data?.[0]?.embedding ?? null
  } catch {
    return null
  }
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0
  let dot = 0, normA = 0, normB = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    normA += a[i] * a[i]
    normB += b[i] * b[i]
  }
  return normA === 0 || normB === 0 ? 0 : dot / (Math.sqrt(normA) * Math.sqrt(normB))
}

export async function embedWithFallback(
  text: string,
  providerBaseUrl?: string,
  apiKey?: string,
  model?: string
): Promise<number[] | null> {
  if (providerBaseUrl && apiKey) {
    return embedText(text, providerBaseUrl, apiKey, model)
  }
  return null
}
