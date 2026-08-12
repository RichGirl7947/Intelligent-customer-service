export interface Chunk {
  id: string;
  text: string;
  source: string;       // 来源文件
  index: number;        // 在文档中的位置
  tokenEstimate: number;
}

const TARGET_TOKENS = 256;
const CHARS_PER_TOKEN = 4;
const TARGET_CHARS = TARGET_TOKENS * CHARS_PER_TOKEN;

function makeChunk(source: string, text: string, index: number): Chunk {
  return {
    id: `${source}#${index}`,
    text,
    source,
    index,
    tokenEstimate: Math.ceil(text.length / CHARS_PER_TOKEN),
  };
}

function splitSentences(text: string): string[] {
  return text
    .match(/[^。！？.!?]+[。！？.!?]+\s*|[^。！？.!?]+$/gu)
    ?.filter(sentence => sentence.trim().length > 0) ?? [text];
}

export function chunkDocument(source: string, text: string): Chunk[] {
  const paragraphs = text.split(/\n{2,}/);
  const chunks: Chunk[] = [];
  let current = '';
  let idx = 0;

  const flush = (): void => {
    const content = current.trim();
    if (content) chunks.push(makeChunk(source, content, idx++));
    current = '';
  };

  const append = (content: string, separator: string): void => {
    if (current.length + content.length + (current ? separator.length : 0) > TARGET_CHARS) {
      flush();
    }

    // 没有句子边界的极长文本按固定长度兜底切分。
    if (content.length > TARGET_CHARS) {
      flush();
      for (let offset = 0; offset < content.length; offset += TARGET_CHARS) {
        const part = content.slice(offset, offset + TARGET_CHARS).trim();
        if (part) chunks.push(makeChunk(source, part, idx++));
      }
      return;
    }

    current += (current ? separator : '') + content;
  };

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;

    // 当前缓冲区 + 新段落超过目标大小，先把缓冲区存下来
    if (current.length + trimmed.length + 2 > TARGET_CHARS && current.length > 0) {
      flush();
    }

    // 单个段落就超过目标大小，按句子切分
    if (trimmed.length > TARGET_CHARS) {
      for (const sentence of splitSentences(trimmed)) {
        append(sentence, '');
      }
    } else {
      append(trimmed, '\n\n');
    }
  }

  flush();
  return chunks;
}
