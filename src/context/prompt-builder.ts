import type { PromptContext } from '../prompt-builder.js';

export {
  coreRules,
  customerServiceContext,
  PromptBuilder,
  sessionContext,
  toolGuide,
  type PromptContext,
} from '../prompt-builder.js';

export type PipeFn = (context: PromptContext) => string | null;

export function deferredTools(): PipeFn {
  return (context) => context.deferredToolSummary || null;
}
