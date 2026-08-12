import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import type { ToolDefinition } from './registry.js';

const MAX_RESULTS = 100;
const MAX_MATCHES = 50;
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git']);

function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, '/');
  let source = '^';

  for (let index = 0; index < normalized.length; index++) {
    const character = normalized[index];
    if (character === '*') {
      if (normalized[index + 1] === '*') {
        index++;
        if (normalized[index + 1] === '/') {
          index++;
          source += '(?:.*/)?';
        } else {
          source += '.*';
        }
      } else {
        source += '[^/]*';
      }
      continue;
    }
    source += /[\\^$.*+?()[\]{}|]/.test(character) ? `\\${character}` : character;
  }

  return new RegExp(`${source}$`);
}

export const globTool: ToolDefinition = {
  name: 'glob',
  description: '按模式搜索文件。支持 * 和 ** 通配符，如 "src/**/*.ts" 匹配 src 下所有 TypeScript 文件',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: '搜索模式，如 "**/*.ts"、"src/*.json"' },
      path: { type: 'string', description: '搜索起始目录，默认当前目录' },
    },
    required: ['pattern'],
    additionalProperties: false,
  },
  isConcurrencySafe: true,
  isReadOnly: true,
  execute: async ({ pattern, path = '.' }: { pattern: string; path?: string }) => {
    const root = resolve(path);
    if (!existsSync(root)) return `目录不存在: ${path}`;
    if (!statSync(root).isDirectory()) return `不是目录: ${path}`;

    const matcher = globToRegExp(pattern);
    const matches: string[] = [];

    function walk(directory: string): void {
      if (matches.length >= MAX_RESULTS) return;
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (matches.length >= MAX_RESULTS) return;
        if (entry.isDirectory() && SKIPPED_DIRECTORIES.has(entry.name)) continue;

        const absolutePath = join(directory, entry.name);
        const relativePath = relative(root, absolutePath).replace(/\\/g, '/');
        if (entry.isDirectory()) {
          walk(absolutePath);
        } else if (entry.isFile() && matcher.test(relativePath)) {
          matches.push(relativePath);
        }
      }
    }

    walk(root);
    return matches.length > 0 ? matches.join('\n') : '未找到匹配文件';
  },
};

function isBinaryFile(path: string): boolean {
  const buffer = readFileSync(path);
  const sample = buffer.subarray(0, Math.min(buffer.length, 8192));
  return sample.includes(0);
}

export const grepTool: ToolDefinition = {
  name: 'grep',
  description: '在文件中搜索匹配指定模式的内容。返回匹配的行号和内容',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: '搜索模式（正则表达式）' },
      path: { type: 'string', description: '搜索路径（文件或目录），默认当前目录' },
    },
    required: ['pattern'],
    additionalProperties: false,
  },
  isConcurrencySafe: true,
  isReadOnly: true,
  maxResultChars: 3000,
  execute: async ({ pattern, path = '.' }: { pattern: string; path?: string }) => {
    let matcher: RegExp;
    try {
      matcher = new RegExp(pattern);
    } catch (error) {
      return `无效的正则表达式: ${error instanceof Error ? error.message : String(error)}`;
    }

    const target = resolve(path);
    if (!existsSync(target)) return `路径不存在: ${path}`;

    const targetStat = statSync(target);
    const root = targetStat.isDirectory() ? target : resolve(target, '..');
    const matches: string[] = [];

    function searchFile(filePath: string): void {
      if (matches.length >= MAX_MATCHES || isBinaryFile(filePath)) return;
      const content = readFileSync(filePath, 'utf-8');
      const lines = content.split(/\r?\n/);
      const displayPath = relative(root, filePath).replace(/\\/g, '/') || basename(filePath);

      for (let index = 0; index < lines.length && matches.length < MAX_MATCHES; index++) {
        matcher.lastIndex = 0;
        if (matcher.test(lines[index])) {
          matches.push(`${displayPath}:${index + 1}: ${lines[index]}`);
        }
      }
    }

    function walk(currentPath: string): void {
      if (matches.length >= MAX_MATCHES) return;
      const stat = statSync(currentPath);
      if (stat.isFile()) {
        searchFile(currentPath);
        return;
      }
      if (!stat.isDirectory()) return;

      for (const entry of readdirSync(currentPath, { withFileTypes: true })) {
        if (matches.length >= MAX_MATCHES) return;
        if (entry.isDirectory() && SKIPPED_DIRECTORIES.has(entry.name)) continue;
        if (!entry.isDirectory() && !entry.isFile()) continue;
        walk(join(currentPath, entry.name));
      }
    }

    walk(target);
    return matches.length > 0 ? matches.join('\n') : '未找到匹配内容';
  },
};

