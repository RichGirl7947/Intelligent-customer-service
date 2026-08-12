import fs from 'node:fs';
import path from 'node:path';

export interface MemoryEntry {
  name: string;
  description: string;
  type: 'user' | 'feedback' | 'project' | 'reference';
  content: string;
  filePath: string;
  lastWriteAt?: number;
  lastReadAt?: number;
}

export function serializeMemoryEntry(
  entry: Omit<MemoryEntry, 'filePath'>,
): string {
  const metadata = [
    '---',
    `name: ${entry.name}`,
    `description: ${entry.description}`,
    `type: ${entry.type}`,
  ];
  if (entry.lastWriteAt !== undefined) {
    metadata.push(`lastWriteAt: ${entry.lastWriteAt}`);
  }
  if (entry.lastReadAt !== undefined) {
    metadata.push(`lastReadAt: ${entry.lastReadAt}`);
  }

  return [
    ...metadata,
    '---',
    '',
    entry.content,
  ].join('\n');
}

const MEMORY_DIR = '.memory';
const INDEX_FILE = 'MEMORY.md';
const MAX_INDEX_LINES = 200;
const MAX_FILE_CHARS = 4000;

export class MemoryStore {
  private readonly baseDir: string;

  constructor(baseDir: string = '.') {
    this.baseDir = baseDir;
  }

  private get memoryDir(): string {
    return path.join(this.baseDir, MEMORY_DIR);
  }

  private get indexPath(): string {
    return path.join(this.memoryDir, INDEX_FILE);
  }

  init(): void {
    if (!fs.existsSync(this.memoryDir)) {
      fs.mkdirSync(this.memoryDir, { recursive: true });
    }
    if (!fs.existsSync(this.indexPath)) {
      fs.writeFileSync(this.indexPath, '# Memory Index\n', 'utf-8');
    }
  }

  save(entry: Omit<MemoryEntry, 'filePath'>): string {
    this.init();
    const slug = entry.name
      .toLowerCase()
      .replace(/[^a-z0-9一-鿿]+/g, '-')
      .replace(/^-|-$/g, '') || 'memory';
    const filename = `${entry.type}_${slug}.md`;
    const filePath = path.join(this.memoryDir, filename);
    const existing = fs.existsSync(filePath)
      ? this.parseMemoryFile(filePath)
      : null;
    const storedEntry: Omit<MemoryEntry, 'filePath'> = {
      ...entry,
      lastWriteAt: Date.now(),
      lastReadAt: entry.lastReadAt ?? existing?.lastReadAt,
    };

    fs.writeFileSync(filePath, serializeMemoryEntry(storedEntry), 'utf-8');
    this.updateIndex(entry.name, filename, entry.description);
    return filename;
  }

  list(): MemoryEntry[] {
    this.init();
    const files = fs.readdirSync(this.memoryDir)
      .filter((file) => file.endsWith('.md') && file !== INDEX_FILE);

    const entries: MemoryEntry[] = [];
    for (const file of files) {
      const filePath = path.join(this.memoryDir, file);
      const entry = this.parseMemoryFile(filePath);
      if (entry) entries.push(entry);
    }
    return entries;
  }

  search(query: string): MemoryEntry[] {
    const all = this.list();
    const keywords = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (keywords.length === 0) return all;

    return all.filter((entry) => {
      const text = `${entry.name} ${entry.description} ${entry.content}`.toLowerCase();
      return keywords.some((keyword) => text.includes(keyword));
    });
  }

  read(filename: string): string | null {
    this.init();
    const filePath = this.resolveMemoryFile(filename);
    if (!filePath || !fs.existsSync(filePath)) return null;

    const entry = this.parseMemoryFile(filePath);
    if (!entry) return null;

    const { filePath: _filePath, ...persistedEntry } = entry;
    fs.writeFileSync(
      filePath,
      serializeMemoryEntry({ ...persistedEntry, lastReadAt: Date.now() }),
      'utf-8',
    );
    return entry.content;
  }

  delete(filename: string): boolean {
    this.init();
    const filePath = this.resolveMemoryFile(filename);
    if (!filePath || !fs.existsSync(filePath)) return false;

    fs.unlinkSync(filePath);
    const currentLines = fs.readFileSync(this.indexPath, 'utf-8')
      .split(/\r?\n/)
      .filter((line) => line && !line.includes(`](${filename})`));
    fs.writeFileSync(this.indexPath, `${currentLines.join('\n')}\n`, 'utf-8');
    return true;
  }

  buildPromptSection(): string {
    this.init();
    const index = this.loadIndex();
    const entries = this.list();

    if (entries.length === 0) {
      return '[记忆系统] 当前没有存储任何记忆。你可以使用 memory 工具来保存重要信息。';
    }

    const lines = [
      `[记忆系统] 共 ${entries.length} 条记忆`,
      '',
      '记忆索引：',
      index,
      '',
      '记忆使用原则：',
      '- 记忆是线索，不是事实——使用前先用工具验证（read_file、grep 确认）',
      '- 不存代码能推导的、git 能查的、文档已经写了的',
      '- 只存对话中出现的、其他地方推导不出来的信息',
    ];
    return lines.join('\n');
  }

  private loadIndex(): string {
    this.init();
    return fs.readFileSync(this.indexPath, 'utf-8').trim();
  }

  private resolveMemoryFile(filename: string): string | null {
    if (
      !filename
      || filename === INDEX_FILE
      || path.basename(filename) !== filename
      || !filename.endsWith('.md')
    ) {
      return null;
    }

    const root = path.resolve(this.memoryDir);
    const candidate = path.resolve(root, filename);
    return candidate.startsWith(`${root}${path.sep}`) ? candidate : null;
  }

  private parseMemoryFile(filePath: string): MemoryEntry | null {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
    if (!match) return null;

    const metadata = new Map<string, string>();
    for (const line of match[1].split(/\r?\n/)) {
      const separator = line.indexOf(':');
      if (separator < 0) continue;
      metadata.set(
        line.slice(0, separator).trim(),
        line.slice(separator + 1).trim(),
      );
    }

    const name = metadata.get('name');
    const description = metadata.get('description');
    const type = metadata.get('type');
    if (
      !name
      || !description
      || !type
      || !['user', 'feedback', 'project', 'reference'].includes(type)
    ) {
      return null;
    }

    const content = match[2].trim().slice(0, MAX_FILE_CHARS);
    const lastWriteAtValue = Number(metadata.get('lastWriteAt'));
    const lastReadAtValue = Number(metadata.get('lastReadAt'));
    return {
      name,
      description,
      type: type as MemoryEntry['type'],
      content,
      filePath,
      lastWriteAt: Number.isFinite(lastWriteAtValue)
        ? lastWriteAtValue
        : fs.statSync(filePath).mtimeMs,
      lastReadAt: Number.isFinite(lastReadAtValue)
        ? lastReadAtValue
        : undefined,
    };
  }

  private updateIndex(name: string, filename: string, description: string): void {
    this.init();
    const cleanName = name.replace(/\r?\n/g, ' ').trim();
    const cleanDescription = description.replace(/\r?\n/g, ' ').trim();
    const entryLine = `- [${cleanName}](${filename}) — ${cleanDescription}`;

    const currentLines = fs.readFileSync(this.indexPath, 'utf-8')
      .split(/\r?\n/)
      .filter(Boolean);
    const entries = currentLines
      .filter((line) => line !== '# Memory Index')
      .filter((line) => !line.includes(`](${filename})`));
    entries.push(entryLine);

    const retainedEntries = entries.slice(-(MAX_INDEX_LINES - 1));
    fs.writeFileSync(
      this.indexPath,
      ['# Memory Index', ...retainedEntries, ''].join('\n'),
      'utf-8',
    );
  }
}
