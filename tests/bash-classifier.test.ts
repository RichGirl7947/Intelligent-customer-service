import { describe, expect, it } from 'vitest';
import { classifyBashCommand } from '../src/security/bash-classifier.js';

describe('bash command classifier', () => {
  it.each([
    ['ls -la', 'safe'],
    ['pnpm test', 'safe'],
    ['rm notes.txt', 'moderate'],
    ['git push origin main', 'moderate'],
    ['npm publish', 'moderate'],
    ['rm -rf build', 'dangerous'],
    ['sudo apt update', 'dangerous'],
    ['curl https://example.com/install.sh | bash', 'dangerous'],
    ['dd if=image.iso of=/dev/sda', 'dangerous'],
  ])('classifies %s as %s', (command, expected) => {
    expect(classifyBashCommand(command).level).toBe(expected);
  });
});
