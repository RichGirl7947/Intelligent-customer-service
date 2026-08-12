import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import type { Chunk } from './chunker.js';
import { embed, type EmbeddingFn } from './embedder.js';
import { mmrSelect, type SearchResult } from './search.js';
import type { StoredChunk } from './store.js';

interface ChunkRow {
  id: string;
  text: string;
  source: string;
  chunk_index: number;
  embedding: string;
  updated_at: number;
}

interface VectorRow extends ChunkRow {
  distance: number;
}

interface KeywordRow extends ChunkRow {
  rank: number;
}

export class SqliteVectorStore {
  private readonly db: Database.Database;

  constructor(dbPath: string = 'knowledge.db') {
    this.db = new Database(dbPath);
    sqliteVec.load(this.db);
    this.createTables();
  }

  private createTables(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS chunks (
        id TEXT PRIMARY KEY,
        text TEXT NOT NULL,
        source TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        embedding TEXT NOT NULL,
        model TEXT NOT NULL DEFAULT 'text-embedding-v3',
        updated_at INTEGER NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_vec USING vec0(
        id TEXT PRIMARY KEY,
        embedding FLOAT[128]
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
        text, id UNINDEXED, source UNINDEXED
      );
    `);
  }

  add(chunk: Chunk, embedding: number[]): void {
    const transaction = this.db.transaction(() => {
      this.writeChunk(chunk, embedding);
    });
    transaction();
  }

  addBatch(items: Array<{ chunk: Chunk; embedding: number[] }>): void {
    const transaction = this.db.transaction(() => {
      for (const { chunk, embedding } of items) {
        this.writeChunk(chunk, embedding);
      }
    });
    transaction();
  }

  private writeChunk(chunk: Chunk, embedding: number[]): void {
    if (embedding.length !== 128) {
      throw new Error(`Embedding 维度必须是 128，实际为 ${embedding.length}`);
    }

    const now = Date.now();
    this.db.prepare(`INSERT OR REPLACE INTO chunks
      (id, text, source, chunk_index, embedding, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`)
      .run(
        chunk.id,
        chunk.text,
        chunk.source,
        chunk.index,
        JSON.stringify(embedding),
        now,
      );

    // sqlite-vec 虚拟表不支持普通表的 REPLACE 冲突处理。
    this.db.prepare('DELETE FROM chunks_vec WHERE id = ?').run(chunk.id);
    this.db.prepare(`INSERT INTO chunks_vec (id, embedding)
      VALUES (?, ?)`)
      .run(chunk.id, Buffer.from(new Float32Array(embedding).buffer));

    // FTS5 的业务 id 不是唯一键，更新前先删除旧索引，避免重复导入。
    this.db.prepare('DELETE FROM chunks_fts WHERE id = ?').run(chunk.id);
    this.db.prepare(`INSERT INTO chunks_fts (id, text, source)
      VALUES (?, ?, ?)`)
      .run(chunk.id, chunk.text, chunk.source);
  }

  vectorSearch(
    queryEmbedding: number[],
    topK: number,
  ): Array<{ chunk: StoredChunk; score: number }> {
    if (queryEmbedding.length !== 128) {
      throw new Error(`查询向量维度必须是 128，实际为 ${queryEmbedding.length}`);
    }
    const limit = Math.max(0, Math.floor(topK));
    if (limit === 0) return [];

    const buffer = Buffer.from(new Float32Array(queryEmbedding).buffer);
    const rows = this.db.prepare(`
      SELECT v.id, v.distance, c.text, c.source, c.chunk_index,
             c.embedding, c.updated_at
      FROM chunks_vec v
      JOIN chunks c ON c.id = v.id
      WHERE v.embedding MATCH ? AND k = ?
      ORDER BY v.distance
    `).all(buffer, limit) as VectorRow[];

    return rows.map(row => ({
      chunk: this.toStoredChunk(row),
      score: 1 - row.distance,
    }));
  }

  keywordSearch(
    query: string,
    topK: number,
  ): Array<{ chunk: StoredChunk; score: number }> {
    const limit = Math.max(0, Math.floor(topK));
    const terms = query.trim().split(/\s+/).filter(Boolean);
    if (limit === 0 || terms.length === 0) return [];

    const ftsQuery = terms
      .map(term => `"${term.replace(/"/g, '""')}"`)
      .join(' OR ');
    const rows = this.db.prepare(`
      SELECT f.id, bm25(chunks_fts) AS rank, c.text, c.source,
             c.chunk_index, c.embedding, c.updated_at
      FROM chunks_fts f
      JOIN chunks c ON c.id = f.id
      WHERE chunks_fts MATCH ?
      ORDER BY rank
      LIMIT ?
    `).all(ftsQuery, limit) as KeywordRow[];

    return rows.map(row => ({
      chunk: this.toStoredChunk(row),
      score: row.rank < 0
        ? -row.rank / (1 - row.rank)
        : 1 / (1 + row.rank),
    }));
  }

  size(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM chunks').get() as { n: number }).n;
  }

  clear(): void {
    const transaction = this.db.transaction(() => {
      this.db.exec('DELETE FROM chunks; DELETE FROM chunks_vec; DELETE FROM chunks_fts;');
    });
    transaction();
  }

  sources(): string[] {
    return (this.db.prepare(
      'SELECT DISTINCT source FROM chunks ORDER BY source',
    ).all() as Array<{ source: string }>).map(row => row.source);
  }

  close(): void {
    this.db.close();
  }

  async hybridSearch(
    embedFn: EmbeddingFn,
    query: string,
    topK: number = 5,
  ): Promise<SearchResult[]> {
    const limit = Math.max(0, Math.floor(topK));
    const candidateCount = Math.min(limit * 4, this.size());
    if (candidateCount === 0) return [];

    const [queryVector] = await embed(embedFn, [query]);
    const vectorResults = this.vectorSearch(queryVector, candidateCount);
    const keywordResults = this.keywordSearch(query, candidateCount);

    const vectorScores = normalizeMinMax(vectorResults.map(result => result.score));
    const keywordScores = normalizeMinMax(keywordResults.map(result => result.score));
    const candidates = new Map<string, SearchResult>();

    for (let i = 0; i < vectorResults.length; i++) {
      const id = vectorResults[i].chunk.id;
      candidates.set(id, {
        chunk: vectorResults[i].chunk,
        score: vectorScores[i] * 0.7,
        vectorScore: vectorScores[i],
        keywordScore: 0,
      });
    }

    for (let i = 0; i < keywordResults.length; i++) {
      const id = keywordResults[i].chunk.id;
      const existing = candidates.get(id);
      if (existing) {
        existing.keywordScore = keywordScores[i];
        existing.score += keywordScores[i] * 0.3;
      } else {
        candidates.set(id, {
          chunk: keywordResults[i].chunk,
          score: keywordScores[i] * 0.3,
          vectorScore: 0,
          keywordScore: keywordScores[i],
        });
      }
    }

    const sorted = Array.from(candidates.values())
      .sort((a, b) => b.score - a.score);
    return mmrSelect(sorted, limit);
  }

  private toStoredChunk(row: ChunkRow): StoredChunk {
    return {
      id: row.id,
      text: row.text,
      source: row.source,
      index: row.chunk_index,
      tokenEstimate: Math.ceil(row.text.length / 4),
      embedding: JSON.parse(row.embedding) as number[],
      addedAt: row.updated_at,
    };
  }
}

function normalizeMinMax(scores: number[]): number[] {
  if (scores.length === 0) return [];
  const min = Math.min(...scores);
  const max = Math.max(...scores);
  const range = max - min || 1;
  return scores.map(score => (score - min) / range);
}
