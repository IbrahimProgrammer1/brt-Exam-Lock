import assert from 'node:assert/strict';
import test from 'node:test';
import { isBlockedExamShortcut } from './examLockdown.ts';

test('exam lockdown: blocks browser chrome and devtools shortcuts', () => {
  const blocked = [
    { key: 'c', ctrlKey: true },
    { key: 'C', ctrlKey: true, shiftKey: true },
    { key: 'v', ctrlKey: true },
    { key: 'x', ctrlKey: true },
    { key: 'a', ctrlKey: true },
    { key: 'p', ctrlKey: true },
    { key: 's', ctrlKey: true },
    { key: 'u', ctrlKey: true },
    { key: 'f', ctrlKey: true },
    { key: 't', ctrlKey: true },
    { key: 'n', ctrlKey: true },
    { key: 'w', ctrlKey: true },
    { key: 'i', ctrlKey: true, shiftKey: true },
    { key: 'j', ctrlKey: true, shiftKey: true },
    { key: 'k', ctrlKey: true },
    { key: 'l', ctrlKey: true },
    { key: 'r', ctrlKey: true },
    { key: 'c', metaKey: true },
    { key: 'F11' },
    { key: 'F12' },
  ];

  for (const event of blocked) {
    assert.equal(isBlockedExamShortcut(event), true, `${JSON.stringify(event)} should be blocked`);
  }
});

test('exam lockdown: keeps normal typing, OS-level combos, and text editing working', () => {
  const allowed = [
    { key: 'a' },
    { key: 'Enter' },
    { key: 'Tab' },
    { key: 'z', ctrlKey: true },
    { key: 'y', ctrlKey: true },
    { key: 'Tab', altKey: true },
    { key: 'F4', altKey: true },
    { key: 'c', ctrlKey: true, altKey: true },
    { key: 'Escape' },
  ];

  for (const event of allowed) {
    assert.equal(isBlockedExamShortcut(event), false, `${JSON.stringify(event)} should be allowed`);
  }
});
