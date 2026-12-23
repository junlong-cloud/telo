import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOutlineEntries } from '../src/components/ChatOutlineNav';
import {
  loadPersistedPromptQueue,
  savePersistedPromptQueue
} from '../src/utils/promptQueueStorage';
import type { QueuedPromptItem } from '../src/components/PromptQueueBar';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    }
  };
}

test('buildOutlineEntries strips attachment markers, truncates long prompts and falls back to attachment names', () => {
  const entries = buildOutlineEntries([
    {
      id: 'm1',
      content:
        '<!--TELO_ATT:[{"id":"a1","name":"2025培养方案.docx","ext":"DOCX","isImage":false,"sizeBytes":1024}]-->\n帮我比对 2025 级和 2026 级培养方案学分与实践学时占比，并生成完整修订对照表和正式编制说明文档'
    },
    {
      id: 'm2',
      content:
        '<!--TELO_ATT:[{"id":"a2","name":"课程表.xlsx","ext":"XLSX","isImage":false,"sizeBytes":2048},{"id":"a3","name":"大纲.pdf","ext":"PDF","isImage":false,"sizeBytes":4096}]-->'
    },
    {
      id: 'm1',
      content: '重复 ID 应该被去重'
    }
  ]);

  assert.equal(entries.length, 2);
  assert.equal(entries[0]!.turnIndex, 1);
  assert.equal(entries[0]!.attachmentCount, 1);
  assert.ok(!entries[0]!.label.includes('TELO_ATT'));
  assert.ok(entries[0]!.label.endsWith('…'));
  assert.equal(entries[1]!.turnIndex, 2);
  assert.equal(entries[1]!.label, '2 个附件');
  assert.equal(entries[1]!.attachmentCount, 2);
});

test('promptQueueStorage isolates per user, survives reload, prunes stale entries and cleans empty keys', () => {
  const store = createMemoryStorage();
  const now = 1_700_000_000_000;
  const freshItem: QueuedPromptItem = {
    id: 'q1',
    text: '一会儿再帮我导出汇总表格',
    attachments: [],
    createdAt: now - 5_000
  };
  const expiredItem: QueuedPromptItem = {
    id: 'q-old',
    text: '三天前的陈旧消息',
    attachments: [],
    createdAt: now - 72 * 60 * 60 * 1000
  };

  savePersistedPromptQueue('usr_a', 'sessions', { sess_1: [freshItem, expiredItem] }, store);
  savePersistedPromptQueue('usr_b', 'sessions', { sess_1: [{ ...freshItem, id: 'qb', text: 'B 的排队消息' }] }, store);

  const loadedA = loadPersistedPromptQueue('usr_a', 'sessions', store, now);
  assert.equal(loadedA.sess_1?.length, 1);
  assert.equal(loadedA.sess_1?.[0]?.id, 'q1');

  const loadedB = loadPersistedPromptQueue('usr_b', 'sessions', store, now);
  assert.equal(loadedB.sess_1?.[0]?.text, 'B 的排队消息');

  // Empty map removes key cleanly
  savePersistedPromptQueue('usr_a', 'sessions', {}, store);
  assert.deepEqual(loadPersistedPromptQueue('usr_a', 'sessions', store, now), {});
});
