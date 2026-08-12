import {
  cosineSimilarity,
  embed,
  type EmbeddingFn,
} from './embedder.js';
import type { StoredChunk, VectorStore } from './store.js';

const VECTOR_WEIGHT = 0.7;
const KEYWORD_WEIGHT = 0.3;
const CANDIDATE_MULTIPLIER = 4;
const BM25_K1 = 1.5;
const BM25_B = 0.75;

export interface SearchResult {
  chunk: StoredChunk;
  score: number;
  vectorScore?: number;
  keywordScore?: number;
}

function tokenize(text: string): string[] {
  const normalized = text.toLowerCase().normalize('NFKC');
  const units = normalized.match(/[\p{Script=Han}]+|[\p{L}\p{N}_-]+/gu) ?? [];
  const terms: string[] = [];

  for (const unit of units) {
    if (/^\p{Script=Han}+$/u.test(unit)) {
      const chars = Array.from(unit);
      terms.push(...chars);
      for (let i = 0; i < chars.length - 1; i++) {
        terms.push(chars[i] + chars[i + 1]);
      }
    } else {
      terms.push(unit);
    }
  }

  return terms;
}

function bm25Score(
  queryTerms: string[],
  documentTerms: string[],
  documentFrequencies: Map<string, number>,
  documentCount: number,
  averageDocumentLength: number,
): number {
  if (queryTerms.length === 0 || documentTerms.length === 0) return 0;

  const termFrequencies = new Map<string, number>();
  for (const term of documentTerms) {
    termFrequencies.set(term, (termFrequencies.get(term) ?? 0) + 1);
  }

  let score = 0;
  for (const term of new Set(queryTerms)) {
    const frequency = termFrequencies.get(term) ?? 0;
    if (frequency === 0) continue;

    const documentFrequency = documentFrequencies.get(term) ?? 0;
    const inverseDocumentFrequency = Math.log(
      1 + (documentCount - documentFrequency + 0.5) / (documentFrequency + 0.5),
    );
    const lengthNormalization = frequency + BM25_K1 * (
      1 - BM25_B + BM25_B * documentTerms.length / (averageDocumentLength || 1)
    );
    score += inverseDocumentFrequency * frequency * (BM25_K1 + 1) / lengthNormalization;
  }

  return score;
}

function normalizeMinMax(scores: number[]): number[] {
  if (scores.length === 0) return [];
  const min = Math.min(...scores);
  const max = Math.max(...scores);
  const range = max - min || 1;
  return scores.map(score => (score - min) / range);
}

function jaccardSimilarity(a: string, b: string): number {
  const termsA = new Set(tokenize(a));
  const termsB = new Set(tokenize(b));
  const union = new Set([...termsA, ...termsB]);
  if (union.size === 0) return 0;

  let intersectionSize = 0;
  for (const term of termsA) {
    if (termsB.has(term)) intersectionSize++;
  }
  return intersectionSize / union.size;
}

const MMR_LAMBDA = 0.7;

export function mmrSelect(results: SearchResult[], topK: number): SearchResult[] {
  const limit = Math.max(0, Math.floor(topK));
  if (results.length === 0 || limit === 0) return [];

  const selected: SearchResult[] = [results[0]];
  const remaining = results.slice(1);

  while (selected.length < limit && remaining.length > 0) {
    let bestIndex = 0;
    let bestMmr = -Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const relevance = remaining[i].score;
      const maxSimilarity = Math.max(...selected.map(item =>
        jaccardSimilarity(item.chunk.text, remaining[i].chunk.text),
      ));
      const mmr = MMR_LAMBDA * relevance - (1 - MMR_LAMBDA) * maxSimilarity;
      if (mmr > bestMmr) {
        bestMmr = mmr;
        bestIndex = i;
      }
    }

    selected.push(remaining[bestIndex]);
    remaining.splice(bestIndex, 1);
  }

  return selected;
}

export async function hybridSearch(
  store: VectorStore,
  embedFn: EmbeddingFn,
  query: string,
  topK: number = 5,
): Promise<SearchResult[]> {
  const all = store.getAll();
  const limit = Math.max(0, Math.floor(topK));
  if (all.length === 0 || limit === 0) return [];

  const candidateCount = Math.min(limit * CANDIDATE_MULTIPLIER, all.length);

  // 路径 1: 向量搜索
  const [queryVec] = await embed(embedFn, [query]);
  const vectorResults = all
    .map(chunk => ({ chunk, score: cosineSimilarity(queryVec, chunk.embedding) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, candidateCount);

  // 路径 2: 关键词搜索 (BM25)
  const queryTerms = tokenize(query);
  const tokenizedDocuments = all.map(chunk => tokenize(chunk.text));
  const documentFrequencies = new Map<string, number>();
  for (const terms of tokenizedDocuments) {
    for (const term of new Set(terms)) {
      documentFrequencies.set(term, (documentFrequencies.get(term) ?? 0) + 1);
    }
  }
  const averageDocumentLength = tokenizedDocuments.reduce(
    (sum, terms) => sum + terms.length,
    0,
  ) / tokenizedDocuments.length;
  const keywordResults = all
    .map((chunk, index) => ({
      chunk,
      score: bm25Score(
        queryTerms,
        tokenizedDocuments[index],
        documentFrequencies,
        all.length,
        averageDocumentLength,
      ),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, candidateCount);

  // 两种分数先分别归一化，再按权重合并。
  const normalizedVectorScores = normalizeMinMax(vectorResults.map(result => result.score));
  const normalizedKeywordScores = normalizeMinMax(keywordResults.map(result => result.score));
  const merged = new Map<string, SearchResult>();

  vectorResults.forEach((result, index) => {
    merged.set(result.chunk.id, {
      chunk: result.chunk,
      score: normalizedVectorScores[index] * VECTOR_WEIGHT,
    });
  });

  keywordResults.forEach((result, index) => {
    const existing = merged.get(result.chunk.id);
    const keywordScore = normalizedKeywordScores[index] * KEYWORD_WEIGHT;
    if (existing) {
      existing.score += keywordScore;
    } else {
      merged.set(result.chunk.id, { chunk: result.chunk, score: keywordScore });
    }
  });

  return Array.from(merged.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
