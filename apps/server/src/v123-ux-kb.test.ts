import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from './app.js';
import { DEFAULT_HARNESS_BUDGET } from './harness.js';
import {
  isTeloProductUsageQuery,
  quickLocalSearchAccessibleKbs,
  searchKnowledgeBasesForUser
} from './kb.js';

function parseSse(raw: string): Array<{ event: string; data: any }> {
  const out: Array<{ event: string; data: any }> = [];
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let ev = 'message';
    const dataLines: string[] = [];
    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith('event:')) ev = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (!dataLines.length) continue;
    const joined = dataLines.join('\n');
    try {
      out.push({ event: ev, data: JSON.parse(joined) });
    } catch {
      out.push({ event: ev, data: joined });
    }
  }
  return out;
}

test('Suite 49: Telo v0.12.3 KB Low-Relevance Filter, maxTurns=24 & In-Place Regenerate (Session + Channel)', async () => {
  // 1. Standalone session default harness turn limit bumped from 12 -> 24
  assert.equal(DEFAULT_HARNESS_BUDGET.maxTurns, 24);

  // 2. Telo usage query detector distinguishes product help vs domain tasks
  assert.equal(isTeloProductUsageQuery('Telo 怎么绑定微信扫码'), true);
  assert.equal(isTeloProductUsageQuery('免费领取知识库检索与视觉模型额度'), true);
  assert.equal(isTeloProductUsageQuery('高职 人工智能技术应用 人才培养方案 模板 学时 学分 结构'), false);
  assert.equal(isTeloProductUsageQuery('帮我筹备新学期高职《人工智能技术应用》专业人才培养方案，需要产出正式 Word 框架稿和 8 页 PPT'), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v123-test-'));
  const repoRoot = path.resolve(process.cwd(), '..', '..');
  const { app, appDb } = createServer({ dataDir: tmpDir, repoRoot });
  const srv = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => srv.once('listening', resolve));
  const port = (srv.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Login as seeded admin
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: process.env.TEACHCUB_ADMIN_PASSWORD || 'admin123' })
    });
    assert.equal(loginRes.status, 200);
    const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0]!;
    const loginData = (await loginRes.json()) as { user: { id: string; tenantId: string } };
    const { id: userId, tenantId } = loginData.user;

    // Verify official KB exists & off-topic business queries NEVER pollute hits / 参考来源
    const kbListRes = await fetch(`${baseUrl}/api/knowledge-bases`, { headers: { Cookie: cookie } });
    assert.equal(kbListRes.status, 200);
    const kbListData = (await kbListRes.json()) as { knowledgeBases: Array<{ id: string; name: string }> };
    const officialKb = kbListData.knowledgeBases.find((k) => k.id.startsWith('kb_official_'));
    assert.ok(officialKb, 'Official docs KB should be seeded');

    const offTopicPrompt =
      '帮我筹备新学期高职《人工智能技术应用》专业人才培养方案，需要产出正式 Word 框架稿、一份 8 页用于专业建设汇报的 PPT，并在交付前做一次学时学分和合规性把关';
    const autoHitsOffTopic = quickLocalSearchAccessibleKbs(appDb, tenantId, userId, offTopicPrompt, 4, 5.6);
    assert.equal(
      autoHitsOffTopic.filter((h) => h.kbId.startsWith('kb_official_')).length,
      0,
      'quickLocalSearchAccessibleKbs must NOT return 官方使用说明 for off-topic business prompt'
    );

    const searchOffTopic = await searchKnowledgeBasesForUser(
      appDb,
      tenantId,
      userId,
      [officialKb.id],
      '高职 人才培养方案 模板 学时 学分 结构',
      6
    );
    assert.equal(
      searchOffTopic.length,
      0,
      'searchKnowledgeBasesForUser must NOT return low-relevance or fake score=0.5 官方使用说明 chunks for off-topic query'
    );

    // Genuine Telo product help query SHOULD still retrieve 官方使用说明
    const searchTeloHelp = await searchKnowledgeBasesForUser(
      appDb,
      tenantId,
      userId,
      [officialKb.id],
      'Telo 怎么绑定微信扫码',
      6
    );
    assert.ok(
      searchTeloHelp.length > 0 && searchTeloHelp.some((h) => /IM助手扫码绑定说明/.test(h.fileName)),
      'Genuine Telo help query should still hit IM助手扫码绑定说明'
    );

    // 3. True in-place regenerate in standalone Session (no duplicate user bubble!)
    const createSessRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: '原地重试测试会话', model: 'mock-teachcub' })
    });
    assert.equal(createSessRes.status, 201);
    const { session } = (await createSessRes.json()) as { session: { id: string } };

    // First normal send
    const send1Res = await fetch(`${baseUrl}/api/sessions/${session.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ content: '帮我列三条课程思政融入要点' })
    });
    assert.equal(send1Res.status, 200);
    const send1Events = parseSse(await send1Res.text());
    const done1 = send1Events.find((e) => e.event === 'done');
    assert.ok(done1?.data?.message?.id, 'First session send should complete with assistant message');
    const oldAssistantId = done1!.data.message.id as string;

    const beforeRegenSess = (await (
      await fetch(`${baseUrl}/api/sessions/${session.id}`, { headers: { Cookie: cookie } })
    ).json()) as { messages: Array<{ id: string; role: string; content: string }> };
    assert.equal(beforeRegenSess.messages.filter((m) => m.role === 'user').length, 1);
    assert.equal(beforeRegenSess.messages.filter((m) => m.role === 'assistant').length, 1);

    // In-place regenerate
    const regenSessRes = await fetch(`${baseUrl}/api/sessions/${session.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ content: '', regenerate: true })
    });
    assert.equal(regenSessRes.status, 200);
    const regenSessEvents = parseSse(await regenSessRes.text());
    const replacedEv = regenSessEvents.find((e) => e.event === 'messages_replaced');
    assert.ok(replacedEv, 'Session regenerate must emit messages_replaced SSE event');
    assert.deepEqual(replacedEv!.data.removedIds, [oldAssistantId]);
    assert.equal(
      regenSessEvents.some((e) => e.event === 'user_message'),
      false,
      'Session regenerate must NOT emit a duplicate user_message event'
    );
    const done2 = regenSessEvents.find((e) => e.event === 'done');
    assert.ok(done2?.data?.message?.id && done2.data.message.id !== oldAssistantId);

    const afterRegenSess = (await (
      await fetch(`${baseUrl}/api/sessions/${session.id}`, { headers: { Cookie: cookie } })
    ).json()) as { messages: Array<{ id: string; role: string; content: string }> };
    assert.equal(afterRegenSess.messages.filter((m) => m.role === 'user').length, 1, 'User message count must stay 1');
    assert.equal(afterRegenSess.messages.filter((m) => m.role === 'assistant').length, 1, 'Assistant message count must stay 1');
    assert.equal(afterRegenSess.messages.some((m) => m.id === oldAssistantId), false, 'Old assistant reply must be removed');

    // 4. True in-place regenerate in Messages Channel (no duplicate user bubble!)
    const chListRes = await fetch(`${baseUrl}/api/channels`, { headers: { Cookie: cookie } });
    assert.equal(chListRes.status, 200);
    const chListData = (await chListRes.json()) as { channels: Array<{ id: string; kind: string }> };
    const dmChannel = chListData.channels.find((c) => c.kind === 'dm') || chListData.channels[0]!;
    assert.ok(dmChannel, 'Default DM channel should exist');

    // Switch default model to mock-teachcub so channel replies deterministically offline
    await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ defaultModel: 'mock-teachcub' })
    });
    // Also clear bot model override on target bot if needed by updating channel bots? mock-teachcub is fallback when no live key exists.

    const chSend1 = await fetch(`${baseUrl}/api/channels/${dmChannel.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ content: '帮我写一段 2 句话的实训课开场白' })
    });
    assert.equal(chSend1.status, 200);
    const chEvents1 = parseSse(await chSend1.text());
    const botDone1 = chEvents1.find((e) => e.event === 'bot_done');
    assert.ok(botDone1?.data?.id, 'First channel send should complete with bot_done');
    const oldBotMsgId = botDone1!.data.id as string;

    const chMsgsBefore = (await (
      await fetch(`${baseUrl}/api/channels/${dmChannel.id}/messages`, { headers: { Cookie: cookie } })
    ).json()) as { messages: Array<{ id: string; senderType: string }> };
    const userCountBefore = chMsgsBefore.messages.filter((m) => m.senderType === 'user').length;
    const botCountBefore = chMsgsBefore.messages.filter((m) => m.senderType === 'bot').length;

    const chRegen = await fetch(`${baseUrl}/api/channels/${dmChannel.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ content: '', regenerate: true })
    });
    assert.equal(chRegen.status, 200);
    const chRegenEvents = parseSse(await chRegen.text());
    const chReplaced = chRegenEvents.find((e) => e.event === 'messages_replaced');
    assert.ok(chReplaced, 'Channel regenerate must emit messages_replaced SSE event');
    assert.ok((chReplaced!.data.removedIds as string[]).includes(oldBotMsgId));
    assert.equal(
      chRegenEvents.some((e) => e.event === 'user_message'),
      false,
      'Channel regenerate must NOT emit a duplicate user_message event'
    );
    const botDone2 = chRegenEvents.find((e) => e.event === 'bot_done');
    assert.ok(botDone2?.data?.id && botDone2.data.id !== oldBotMsgId);

    const chMsgsAfter = (await (
      await fetch(`${baseUrl}/api/channels/${dmChannel.id}/messages`, { headers: { Cookie: cookie } })
    ).json()) as { messages: Array<{ id: string; senderType: string }> };
    assert.equal(
      chMsgsAfter.messages.filter((m) => m.senderType === 'user').length,
      userCountBefore,
      'Channel user message count must NOT increase after regenerate'
    );
    assert.equal(
      chMsgsAfter.messages.filter((m) => m.senderType === 'bot').length,
      botCountBefore,
      'Channel bot message count must stay constant after in-place regenerate'
    );
    assert.equal(
      chMsgsAfter.messages.some((m) => m.id === oldBotMsgId),
      false,
      'Old bot reply must be deleted from DB on regenerate'
    );
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    try {
      appDb.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
