export type EmbeddingFn = (texts: string[]) => Promise<number[][]>;

const MOCK_DIMENSIONS = 128;
const embedCache = new Map<string, number[]>();

export async function embed(fn: EmbeddingFn, texts: string[]): Promise<number[][]> {
  const results: number[][] = new Array(texts.length);
  const uncached: { idx: number; text: string }[] = [];

  for (let i = 0; i < texts.length; i++) {
    const cached = embedCache.get(texts[i]);
    if (cached) {
      results[i] = cached;
    } else {
      uncached.push({ idx: i, text: texts[i] });
    }
  }

  if (uncached.length > 0) {
    const vectors = await fn(uncached.map(item => item.text));
    for (let i = 0; i < uncached.length; i++) {
      results[uncached[i].idx] = vectors[i];
      embedCache.set(uncached[i].text, vectors[i]);
    }
  }

  return results;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB) || 1);
}

function hashFeature(feature: string): number {
  let hash = 2166136261;
  for (const char of feature) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mockEmbed(text: string): number[] {
  const vector = new Array<number>(MOCK_DIMENSIONS).fill(0);
  const normalized = text.toLowerCase().normalize('NFKC').replace(/\s+/g, ' ').trim();

  // 字符二元组让包含相同词语的文本得到相近的确定性向量。
  const chars = Array.from(normalized);
  const features = chars.length > 1
    ? chars.slice(0, -1).map((char, index) => char + chars[index + 1])
    : chars;

  for (const feature of features) {
    const hash = hashFeature(feature);
    const dimension = hash % MOCK_DIMENSIONS;
    const sign = (hash & 0x100) === 0 ? 1 : -1;
    vector[dimension] += sign;
  }

  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return norm === 0 ? vector : vector.map(value => value / norm);
}

export function createMockEmbedder(): EmbeddingFn {
  return async (texts: string[]) => texts.map(mockEmbed);
}

export function createDashScopeEmbedder(apiKey: string): EmbeddingFn {
  return async (texts: string[]) => {
    if (texts.length === 0) return [];

    const resp = await fetch(
      'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'text-embedding-v3',
          input: texts,
          dimensions: 128,
        }),
      },
    );

    if (!resp.ok) {
      const detail = await resp.text();
      throw new Error(`DashScope embedding 请求失败 (${resp.status}): ${detail}`);
    }

    const data = await resp.json() as {
      data?: Array<{ embedding?: number[]; index?: number }>;
    };
    if (!Array.isArray(data.data) || data.data.length !== texts.length) {
      throw new Error('DashScope embedding 响应格式无效');
    }

    return data.data
      .slice()
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .map(item => {
        if (!Array.isArray(item.embedding)) {
          throw new Error('DashScope embedding 响应缺少向量数据');
        }
        return item.embedding;
      });
  };
}
