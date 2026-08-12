import type { Chunk } from './chunker.js';

export interface StoredChunk extends Chunk {
  embedding: number[];
  addedAt: number;
}

export class VectorStore {
  private readonly chunks = new Map<string, StoredChunk>();

  add(chunk: Chunk, embedding: number[]): void {
    this.chunks.set(chunk.id, {
      ...chunk,
      embedding,
      addedAt: Date.now(),
    });
  }

  addBatch(items: Array<{ chunk: Chunk; embedding: number[] }>): void {
    for (const { chunk, embedding } of items) {
      this.add(chunk, embedding);
    }
  }

  getAll(): StoredChunk[] {
    return Array.from(this.chunks.values());
  }

  size(): number {
    return this.chunks.size;
  }

  sources(): string[] {
    return Array.from(new Set(this.getAll().map(chunk => chunk.source)));
  }
}
