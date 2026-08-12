import type { ToolDefinition } from './registry.js';
import type { MemoryEntry, MemoryStore } from '../memory-store.js';
import { lintAll } from '../memory/validator.js';
import path from 'node:path';

export type MemoryType = MemoryEntry['type'];

interface MemoryToolArgs {
  action: 'save' | 'list' | 'search' | 'read' | 'delete' | 'lint';
  name?: string;
  description?: string;
  type?: MemoryType;
  content?: string;
  query?: string;
  filename?: string;
}

export function createMemoryTool(memoryStore: MemoryStore): ToolDefinition {
  return {
    name: 'memory',
    description: '管理跨会话记忆。action: save（保存）| list（列表）| search（搜索）| read（读取）| delete（删除）| lint（体检）',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['save', 'list', 'search', 'read', 'delete', 'lint'] },
        name: { type: 'string', description: '记忆名称（save 时必填）' },
        description: { type: 'string', description: '一句话描述（save 时必填）' },
        type: { type: 'string', enum: ['user', 'feedback', 'project', 'reference'] },
        content: { type: 'string', description: '记忆内容（save 时必填）' },
        query: { type: 'string', description: '搜索关键词（search 时必填）' },
        filename: { type: 'string', description: '文件名（read/delete 时必填）' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    isConcurrencySafe: false,
    isReadOnly: false,
    execute: async (args: MemoryToolArgs) => {
      switch (args.action) {
        case 'save': {
          if (!args.name || !args.type || !args.content) {
            return '保存失败：需要 name、type、content 参数';
          }
          const filename = memoryStore.save({
            name: args.name,
            description: args.description || args.name,
            type: args.type,
            content: args.content,
          });
          return `已保存到记忆: ${filename}`;
        }
        case 'list': {
          const entries = memoryStore.list();
          if (entries.length === 0) return '当前没有存储任何记忆。';
          return `记忆列表（共 ${entries.length} 条记忆）：\n${entries
            .map((entry) => `  [${entry.type}] ${entry.name} — ${entry.description}`)
            .join('\n')}`;
        }
        case 'search': {
          const query = args.query || '';
          const results = memoryStore.search(query);
          if (results.length === 0) return `没有找到与 "${query}" 相关的记忆。`;
          return `搜索结果（${results.length} 条匹配）：\n${results
            .map((entry) => `  [${entry.type}] ${entry.name} — ${entry.description}`)
            .join('\n')}`;
        }
        case 'read': {
          if (!args.filename) return '读取失败：需要 filename 参数';
          const memory = memoryStore.read(args.filename);
          if (memory === null) return `记忆不存在: ${args.filename}`;
          return memory;
        }
        case 'delete': {
          if (!args.filename) return '删除失败：需要 filename 参数';
          return memoryStore.delete(args.filename)
            ? `已删除记忆: ${args.filename}`
            : `记忆不存在: ${args.filename}`;
        }
        case 'lint': {
          const entries = memoryStore.list();
          const reports = lintAll(entries);
          if (reports.length === 0) {
            return `[lint] 记忆库 ${entries.length} 条，未发现问题。`;
          }

          return `[lint] 记忆库 ${reports.length} 条有警告：\n${reports.map(report => {
            const filename = path.basename(report.entry.filePath);
            const preview = report.entry.content.replace(/\s+/g, ' ').slice(0, 200);
            const issueLines = report.issues
              .map(issue => `     • ${issue.kind}: ${issue.message}`)
              .join('\n');
            return `  📁 ${filename}  [${report.entry.type}] ${report.entry.name}\n`
              + `     内容预览: ${preview}\n${issueLines}`;
          }).join('\n')}`;
        }
        default:
          return `不支持的记忆操作: ${String(args.action)}`;
      }
    },
  };
}
