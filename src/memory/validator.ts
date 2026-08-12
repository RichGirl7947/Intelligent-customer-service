import fs from 'node:fs';
import path from 'node:path';
import type { MemoryEntry } from '../memory-store.js';

export type ValidationIssueKind =
  | 'stale_path'
  | 'never_used'
  | 'duplicate_name';

export interface ValidationIssue {
  kind: ValidationIssueKind;
  message: string;
}

export interface MemoryValidationReport {
  entry: MemoryEntry;
  issues: ValidationIssue[];
}

const TTL_BY_TYPE: Record<string, number> = {
  user: 365,
  feedback: 90,
  project: 30,
  reference: 14,
};

function cleanPath(candidate: string): string {
  return candidate
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .replace(/[),;:，。；：！？!?]+$/u, '');
}

function isFilePath(candidate: string): boolean {
  if (!candidate || /^(?:https?|mailto):/i.test(candidate) || candidate.startsWith('#')) {
    return false;
  }
  return path.isAbsolute(candidate)
    || candidate.startsWith('./')
    || candidate.startsWith('../')
    || candidate.includes('/')
    || candidate.includes('\\')
    || /^[\p{L}\p{N}_@-]+(?:\.[\p{L}\p{N}_@-]+)+$/u.test(candidate);
}

function extractPaths(content: string): string[] {
  const paths = new Set<string>();
  const add = (value: string): void => {
    const candidate = cleanPath(value);
    if (isFilePath(candidate)) paths.add(candidate);
  };

  for (const match of content.matchAll(/\]\(([^)]+)\)/g)) {
    add(match[1].split(/\s+["']/)[0]);
  }
  for (const match of content.matchAll(/`([^`\r\n]+)`/g)) {
    add(match[1]);
  }
  for (const match of content.matchAll(
    /[A-Za-z]:[\\/][^\s`"'<>|]+|(?:\.{1,2}[\\/])?[\p{L}\p{N}_@.-]+(?:[\\/][\p{L}\p{N}_@.-]+)+|[\p{L}\p{N}_@-]+(?:\.[\p{L}\p{N}_@-]+)+/gu,
  )) {
    add(match[0]);
  }

  return Array.from(paths);
}

export function validateEntry(
  entry: MemoryEntry,
  baseDir = '.',
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  // 路径过期检测
  const paths = extractPaths(entry.content);
  for (const referencedPath of paths) {
    const absolutePath = path.isAbsolute(referencedPath)
      ? referencedPath
      : path.join(baseDir, referencedPath);
    if (!fs.existsSync(absolutePath)) {
      issues.push({
        kind: 'stale_path',
        message: `引用的路径不存在：${referencedPath}`,
      });
    }
  }

  // 按类型 TTL 判断长期未用
  if (entry.lastReadAt) {
    const staleDays = TTL_BY_TYPE[entry.type] ?? 30;
    const days = (Date.now() - entry.lastReadAt) / (1000 * 60 * 60 * 24);
    if (days > staleDays) {
      issues.push({
        kind: 'never_used',
        message: `已 ${Math.floor(days)} 天没被读过，超过 ${entry.type} 类型的 ${staleDays} 天保质期`,
      });
    }
  }

  return issues;
}

export function lintAll(
  entries: MemoryEntry[],
  baseDir = '.',
): MemoryValidationReport[] {
  const nameCounts = new Map<string, number>();
  for (const entry of entries) {
    const key = entry.name.trim().toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }

  return entries.flatMap(entry => {
    const issues = validateEntry(entry, baseDir);
    const duplicateCount = nameCounts.get(entry.name.trim().toLowerCase()) ?? 0;
    if (duplicateCount > 1) {
      issues.push({
        kind: 'duplicate_name',
        message: `存在 ${duplicateCount} 条同名记忆，可能需要合并`,
      });
    }
    return issues.length > 0 ? [{ entry, issues }] : [];
  });
}
