import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from './app.js';

interface ParsedSseEvent {
  event: string;
  data: any;
}

function makeOpenAiSseChunks(opts: {
  text?: string;
  toolCall?: { id: string; name: string; arguments: Record<string, unknown> };
}): string {
  const chunks: string[] = [];
  const base = { id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1700000000, model: 'test-orch-v1' };
  if (opts.text) {
    chunks.push(
      `data: ${JSON.stringify({
        ...base,
        choices: [{ index: 0, delta: { role: 'assistant', content: opts.text }, finish_reason: null }]
      })}\n\n`
    );
  }
  if (opts.toolCall) {
    chunks.push(
      `data: ${JSON.stringify({
        ...base,
        choices: [
          {
            index: 0,
            delta: {
              role: 'assistant',
              tool_calls: [
                {
                  index: 0,
                  id: opts.toolCall.id,
                  type: 'function',
                  function: {
                    name: opts.toolCall.name,
                    arguments: JSON.stringify(opts.toolCall.arguments)
                  }
                }
              ]
            },
            finish_reason: null
          }
        ]
      })}\n\n`
    );
    chunks.push(
      `data: ${JSON.stringify({
        ...base,
        choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }]
      })}\n\n`
    );
  } else {
    chunks.push(
      `data: ${JSON.stringify({
        ...base,
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }]
      })}\n\n`
    );
  }
  chunks.push('data: [DONE]\n\n');
  return chunks.join('');
}

async function consumeSseStream(
  res: Response,
  onEvent?: (ev: ParsedSseEvent) => void | Promise<void>
): Promise<ParsedSseEvent[]> {
  assert.ok(res.body, 'SSE response must have body');
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  const events: ParsedSseEvent[] = [];

  const handleBlock = async (block: string) => {
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (!dataLines.length) return;
    let parsed: any;
    try {
      parsed = JSON.parse(dataLines.join('\n'));
    } catch {
      parsed = dataLines.join('\n');
    }
    const ev = { event: eventName, data: parsed };
    events.push(ev);
    if (onEvent) await onEvent(ev);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let match = buffer.match(/\r?\n\r?\n/);
    while (match && match.index !== undefined) {
      const blk = buffer.slice(0, match.index);
      buffer = buffer.slice(match.index + match[0].length);
      await handleBlock(blk);
      match = buffer.match(/\r?\n\r?\n/);
    }
  }
  if (buffer.trim()) {
    await handleBlock(buffer.trim());
  }
  return events;
}

test('Suite 42: Telo Bot Chief Orchestration — Same-Turn Enable+Delegate, Visible DM/Group Sync, Bidirectional Specialist Clarity/Approval Relay & IM Safety', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-orch-suite42-'));
  const observedRequests: Array<{ system: string; toolNames: string[]; messages: any[] }> = [];

  // Scripted OpenAI-compatible mock server reacting deterministically to Telo Bot & Specialist prompts
  const llmServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString('utf8');
    });
    req.on('end', () => {
      const payload = JSON.parse(body || '{}');
      const messages = Array.isArray(payload.messages) ? payload.messages : [];
      const tools = Array.isArray(payload.tools) ? payload.tools : [];
      const toolNames: string[] = tools.map((t: any) => String(t?.function?.name || ''));
      const extractText = (c: any): string =>
        typeof c === 'string'
          ? c
          : Array.isArray(c)
            ? c.map((p: any) => (typeof p === 'string' ? p : String(p?.text || ''))).join('\n')
            : JSON.stringify(c || '');
      const sysMsg = messages.find((m: any) => m.role === 'system' || m.role === 'developer');
      const systemText = extractText(sysMsg?.content);
      observedRequests.push({ system: systemText, toolNames, messages });

      const userMsgs = messages.filter((m: any) => m.role === 'user');
      const lastUserIdx = messages.map((m: any) => m.role).lastIndexOf('user');
      const turnToolMsgs = messages.slice(lastUserIdx >= 0 ? lastUserIdx + 1 : 0).filter((m: any) => m.role === 'tool');
      const latestUserText = extractText(userMsgs[userMsgs.length - 1]?.content);
      const isTeloBot = systemText.includes('成员「Telo Bot」');
      const isTeachingExpert = systemText.includes('成员「教研专家」');
      const isResearchExpert = systemText.includes('成员「科研专家」');
      const isReviewer = systemText.includes('成员「审核助手」');

      let sse = makeOpenAiSseChunks({ text: '已完成任务处理。' });

      // Scenario A: Same-turn create_or_update_bot -> delegate_to_bot -> specialist ask_clarification -> write file -> Telo Bot summary
      if (latestUserText.includes('SCENARIO_A_SAME_TURN_CLARITY')) {
        if (isTeloBot) {
          if (turnToolMsgs.length === 0) {
            sse = makeOpenAiSseChunks({
              text: '我先启用教研专家并立刻把人培方案任务派给它。',
              toolCall: {
                id: 'tc_a_enable',
                name: 'create_or_update_bot',
                arguments: {
                  name: '教研专家',
                  updateExistingSlug: 'teaching-expert',
                  shortTitle: '人培教研'
                }
              }
            });
          } else if (turnToolMsgs.length === 1) {
            sse = makeOpenAiSseChunks({
              toolCall: {
                id: 'tc_a_delegate',
                name: 'delegate_to_bot',
                arguments: {
                  targetBot: 'teaching-expert',
                  task: 'SCENARIO_A_SAME_TURN_CLARITY 请搭建高职专科三年制人工智能专业人培方案框架并写入文件。'
                }
              }
            });
          } else {
            sse = makeOpenAiSseChunks({
              text: '教研专家已根据你确认的口径完成了人培方案框架并写入项目文件，请查收。'
            });
          }
        } else if (isTeachingExpert) {
          if (turnToolMsgs.length === 0) {
            sse = makeOpenAiSseChunks({
              toolCall: {
                id: 'tc_a_sub_clarity',
                name: 'ask_clarification',
                arguments: {
                  title: '人培方案核心方向确认',
                  subtitle: '请确认重点培养岗位群，我将据此生成框架稿',
                  questions: [
                    {
                      id: 'q_track',
                      question: '优先聚焦哪个岗位方向？',
                      multiSelect: false,
                      allowCustom: true,
                      options: [
                        { value: 'AI应用开发', label: 'AI应用开发', recommended: true },
                        { value: '智能数据运维', label: '智能数据运维' }
                      ]
                    }
                  ]
                }
              }
            });
          } else if (turnToolMsgs.length === 1) {
            const clarifyText = extractText(turnToolMsgs[0]?.content);
            sse = makeOpenAiSseChunks({
              toolCall: {
                id: 'tc_a_sub_write',
                name: 'write_project_file',
                arguments: {
                  name: '人培框架-专家产出.md',
                  content: `# 人才培养方案框架\n\n- 确认依据：${clarifyText}\n- 状态：由教研专家独立交付`
                }
              }
            });
          } else {
            sse = makeOpenAiSseChunks({
              text: '已按「AI应用开发」方向完成人培框架并保存为 `人培框架-专家产出.md`。'
            });
          }
        }
      }

      // Scenario B: Direct delegate_to_bot to an UNINSTALLED built-in specialist (research-expert) -> auto-installs!
      else if (latestUserText.includes('SCENARIO_B_AUTO_ENABLE')) {
        if (isTeloBot) {
          if (turnToolMsgs.length === 0) {
            sse = makeOpenAiSseChunks({
              toolCall: {
                id: 'tc_b_del',
                name: 'delegate_to_bot',
                arguments: {
                  targetBot: 'research-expert',
                  task: 'SCENARIO_B_AUTO_ENABLE 梳理省教改课题申报书立项依据骨架。'
                }
              }
            });
          } else {
            sse = makeOpenAiSseChunks({
              text: '科研专家已完成课题申报骨架梳理并同步到私聊记录。'
            });
          }
        } else if (isResearchExpert) {
          sse = makeOpenAiSseChunks({
            text: '科研专家汇报：已完成省教改课题申报书立项依据四段式骨架（含【待补充】实证清单）。'
          });
        }
      }

      // Scenario C: Expert Team Group creation + sequential multi-expert handoff sharing group context
      else if (latestUserText.includes('SCENARIO_C_TEAM_GROUP')) {
        if (isTeloBot) {
          if (turnToolMsgs.length === 0) {
            sse = makeOpenAiSseChunks({
              toolCall: {
                id: 'tc_c_grp',
                name: 'create_team_group',
                arguments: {
                  name: '人培课程专家团',
                  teamSlug: 'teaching-team'
                }
              }
            });
          } else if (turnToolMsgs.length === 1) {
            const grpOut = extractText(turnToolMsgs[0]?.content);
            const idMatch = grpOut.match(/chn_[a-zA-Z0-9]+/);
            const groupChannelId = idMatch ? idMatch[0] : '';
            sse = makeOpenAiSseChunks({
              toolCall: {
                id: 'tc_c_step1',
                name: 'delegate_to_bot',
                arguments: {
                  targetBot: 'teaching-expert',
                  channelId: groupChannelId,
                  task: 'SCENARIO_C_TEAM_GROUP 请先在群内输出核心课程结构初稿（标记代号 ALPHA-COURSE-99）。'
                }
              }
            });
          } else if (turnToolMsgs.length === 2) {
            const grpOut = extractText(turnToolMsgs[0]?.content);
            const idMatch = grpOut.match(/chn_[a-zA-Z0-9]+/);
            const groupChannelId = idMatch ? idMatch[0] : '';
            sse = makeOpenAiSseChunks({
              toolCall: {
                id: 'tc_c_step2',
                name: 'delegate_to_bot',
                arguments: {
                  targetBot: 'reviewer',
                  channelId: groupChannelId,
                  task: 'SCENARIO_C_TEAM_GROUP 请基于教研专家刚在群里发出的初稿进行合规审核并给出结论。'
                }
              }
            });
          } else {
            sse = makeOpenAiSseChunks({
              text: '专家团已完成接力：教研专家完成了初稿，审核助手已复核前序产出并给出终审意见。'
            });
          }
        } else if (isTeachingExpert) {
          sse = makeOpenAiSseChunks({
            text: '教研专家初稿完成：课程结构代号 ALPHA-COURSE-99，总学时 2600，实践占比 52%。'
          });
        } else if (isReviewer) {
          const sawPrevious = systemText.includes('ALPHA-COURSE-99');
          sse = makeOpenAiSseChunks({
            text: sawPrevious
              ? '审核助手复核通过：已读取群内教研专家初稿 ALPHA-COURSE-99，学时与实践占比符合规范。'
              : '审核助手提示：未看到前序专家产出。'
          });
        }
      }

      // Scenario D: Delegated tool approval relay when permission === 'ask'
      else if (latestUserText.includes('SCENARIO_D_APPROVAL')) {
        if (isTeloBot) {
          if (turnToolMsgs.length === 0) {
            sse = makeOpenAiSseChunks({
              toolCall: {
                id: 'tc_d_del',
                name: 'delegate_to_bot',
                arguments: {
                  targetBot: 'teaching-expert',
                  task: 'SCENARIO_D_APPROVAL 写入文件「权限验收稿.md」。'
                }
              }
            });
          } else {
            sse = makeOpenAiSseChunks({
              text: '教研专家已在你授权后完成文件写入。'
            });
          }
        } else if (isTeachingExpert) {
          if (turnToolMsgs.length === 0) {
            sse = makeOpenAiSseChunks({
              toolCall: {
                id: 'tc_d_write',
                name: 'write_project_file',
                arguments: {
                  name: '权限验收稿.md',
                  content: '# 权限验收通过'
                }
              }
            });
          } else {
            sse = makeOpenAiSseChunks({
              text: '已获用户授权并写入「权限验收稿.md」。'
            });
          }
        }
      }

      // Scenario E: Non-interactive IM mode must suppress ask_clarification
      else if (latestUserText.includes('SCENARIO_E_IM_SAFE')) {
        if (isTeloBot && turnToolMsgs.length === 0) {
          sse = makeOpenAiSseChunks({
            toolCall: {
              id: 'tc_e_del',
              name: 'delegate_to_bot',
              arguments: {
                targetBot: 'teaching-expert',
                task: 'SCENARIO_E_IM_SAFE 直接在默认假设下输出简要建议。'
              }
            }
          });
        } else {
          sse = makeOpenAiSseChunks({ text: '已按非交互模式安全完成回复。' });
        }
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache'
      });
      res.end(sse);
    });
  });

  await new Promise<void>((resolve) => llmServer.listen(0, '127.0.0.1', resolve));
  const llmPort = (llmServer.address() as AddressInfo).port;
  const llmBaseUrl = `http://127.0.0.1:${llmPort}/v1`;

  const bundle = createServer({
    dataDir: tmpDir,
    repoRoot: path.resolve(process.cwd(), '../..')
  });
  const server = http.createServer(bundle.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;

  const api = async (
    p: string,
    opts?: { method?: string; cookie?: string; body?: unknown }
  ): Promise<{ status: number; json: any; headers: Headers }> => {
    const headers: Record<string, string> = {};
    if (opts?.cookie) headers.Cookie = opts.cookie;
    if (opts?.body !== undefined) headers['Content-Type'] = 'application/json';
    const r = await fetch(`${base}${p}`, {
      method: opts?.method || 'GET',
      headers,
      body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined
    });
    const text = await r.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: r.status, json, headers: r.headers };
  };

  try {
    // 1. Login as default admin and configure our scripted OpenAI-compatible provider
    const loginRes = await api('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: process.env.TEACHCUB_ADMIN_PASSWORD || 'admin123' }
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie')?.split(';')[0] || '';
    assert.ok(cookie, 'admin login should set cookie');

    const provRes = await api('/api/providers', {
      method: 'POST',
      cookie,
      body: {
        name: 'Scripted Test LLM',
        kind: 'openai-compatible',
        baseUrl: llmBaseUrl,
        apiKey: 'sk-test-local',
        models: ['test-orch-v1'],
        enabled: true
      }
    });
    assert.equal(provRes.status, 201);

    const setRes = await api('/api/settings', {
      method: 'PATCH',
      cookie,
      body: { defaultModel: 'test-orch-v1' }
    });
    assert.equal(setRes.status, 200);

    // Confirm teaching-expert and research-expert start UNINSTALLED (exact default Personal Edition state!)
    const botsInit = await api('/api/bots', { cookie });
    const teachBefore = botsInit.json.bots.find((b: any) => b.slug === 'teaching-expert');
    const resBefore = botsInit.json.bots.find((b: any) => b.slug === 'research-expert');
    assert.equal(teachBefore.installed, false, 'teaching-expert should start uninstalled');
    assert.equal(resBefore.installed, false, 'research-expert should start uninstalled');

    const chansInit = await api('/api/channels', { cookie });
    const teloDm = chansInit.json.channels.find((c: any) => c.kind === 'dm' && c.name === 'Telo Bot');
    assert.ok(teloDm, 'Telo Bot DM channel must exist');

    // =========================================================================
    // Scenario A: Same-turn enable + delegate + specialist clarity relay + file write + visible DM channel log
    // =========================================================================
    let relayedClarityId = '';
    let relayedClarityBot = '';
    const sawProgressSteps: string[] = [];

    const respA = await fetch(`${base}/api/channels/${teloDm.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        content: 'SCENARIO_A_SAME_TURN_CLARITY 帮我起草高职人工智能专业人培方案框架',
        permission: 'accept-edits'
      })
    });
    assert.equal(respA.status, 200);

    const eventsA = await consumeSseStream(respA, async (ev) => {
      if (ev.event === 'delegate_progress') {
        sawProgressSteps.push(String(ev.data?.step || ''));
      }
      if (ev.event === 'clarity_required') {
        relayedClarityId = String(ev.data?.id || '');
        relayedClarityBot = String(ev.data?.requestedByBotName || '');
        // Simulate user clicking「AI应用开发」and「确认并继续」inside Telo Bot's conversation!
        const r = await api(`/api/clarity/${relayedClarityId}/resolve`, {
          method: 'POST',
          cookie,
          body: { answers: { q_track: ['AI应用开发'] } }
        });
        assert.equal(r.status, 200, 'Resolving specialist clarity from Telo Bot chat should succeed');
      }
    });

    assert.ok(relayedClarityId, 'Specialist ask_clarification must bubble clarity_required to Telo Bot SSE');
    assert.equal(relayedClarityBot, '教研专家', 'Relayed clarity card must attribute requestedByBotName=教研专家');
    assert.ok(
      eventsA.some((e) => e.event === 'clarity_resolved' && e.data?.clarityId === relayedClarityId),
      'clarity_resolved must propagate back to Telo Bot SSE'
    );
    assert.ok(sawProgressSteps.length >= 2, 'Telo Bot SSE should receive live delegate_progress updates');

    const botDoneA = eventsA.find((e) => e.event === 'bot_done');
    assert.ok(botDoneA, 'Scenario A should finish with bot_done');
    assert.equal(botDoneA.data.delegateTraces.length, 1, 'Same-turn delegation to newly enabled bot must succeed');
    assert.equal(botDoneA.data.delegateTraces[0].status, 'done');
    assert.equal(botDoneA.data.delegateTraces[0].botName, '教研专家');
    const teachDmId = botDoneA.data.delegateTraces[0].channelId;
    assert.ok(teachDmId, 'Delegate trace must carry target channelId for direct jump');
    assert.ok(
      botDoneA.data.attachments.some((a: any) => a.name === '人培框架-专家产出.md'),
      'Deliverable created by specialist must bubble up into Telo Bot reply attachments'
    );
    assert.ok(
      String(botDoneA.data.content).includes('已确认口径（教研专家 · 人培方案核心方向确认）'),
      'Telo Bot final message should include specialist clarity confirmation receipt'
    );

    // Inspect 教研专家's DM channel: MUST NOT be empty "已开始与 教研专家 对话"!
    const teachMsgsRes = await api(`/api/channels/${teachDmId}/messages`, { cookie });
    assert.equal(teachMsgsRes.status, 200);
    const teachMsgs = teachMsgsRes.json.messages as any[];
    assert.ok(
      teachMsgs.some((m) => m.senderName === 'Telo Bot' && String(m.content).includes('【任务派发')),
      'Specialist DM must contain Telo Bot dispatch message'
    );
    assert.ok(
      teachMsgs.some((m) => m.senderType === 'system' && String(m.content).includes('AI应用开发')),
      'Specialist DM must contain user confirmation receipt'
    );
    assert.ok(
      teachMsgs.some(
        (m) =>
          m.senderName === '教研专家' &&
          String(m.content).includes('人培框架-专家产出.md') &&
          Array.isArray(m.attachments) &&
          m.attachments.some((a: any) => a.name === '人培框架-专家产出.md')
      ),
      'Specialist DM must contain specialist execution reply and deliverable attachment'
    );
    assert.ok(
      String(teachMsgsRes.json.channel.lastMessagePreview).startsWith('教研专家：'),
      'Specialist DM preview must update from stub to real specialist reply'
    );

    // =========================================================================
    // Scenario B: Direct delegate_to_bot on UNINSTALLED built-in specialist -> auto-enables!
    // =========================================================================
    const respB = await fetch(`${base}/api/channels/${teloDm.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        content: 'SCENARIO_B_AUTO_ENABLE 请找科研专家梳理省教改课题骨架',
        permission: 'accept-edits'
      })
    });
    const eventsB = await consumeSseStream(respB);
    const botDoneB = eventsB.find((e) => e.event === 'bot_done');
    assert.ok(botDoneB);
    assert.equal(botDoneB.data.delegateTraces.length, 1);
    assert.equal(botDoneB.data.delegateTraces[0].botName, '科研专家');
    assert.equal(botDoneB.data.delegateTraces[0].status, 'done');

    const botsAfterB = await api('/api/bots', { cookie });
    const resAfter = botsAfterB.json.bots.find((b: any) => b.slug === 'research-expert');
    assert.equal(resAfter.installed, true, 'research-expert should be auto-installed upon delegation');

    // =========================================================================
    // Scenario C: Expert Team Group creation + sequential multi-expert handoff inside the group!
    // =========================================================================
    const respC = await fetch(`${base}/api/channels/${teloDm.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        content: 'SCENARIO_C_TEAM_GROUP 组建教研专家团先出初稿再审核',
        permission: 'accept-edits'
      })
    });
    const eventsC = await consumeSseStream(respC);
    const botDoneC = eventsC.find((e) => e.event === 'bot_done');
    assert.ok(botDoneC);
    assert.equal(botDoneC.data.delegateTraces.length, 2, 'Expert team should run both 教研专家 and 审核助手');
    assert.equal(botDoneC.data.delegateTraces[0].botName, '教研专家');
    assert.equal(botDoneC.data.delegateTraces[1].botName, '审核助手');
    const teamChannelId = botDoneC.data.delegateTraces[0].channelId;
    assert.ok(teamChannelId && teamChannelId === botDoneC.data.delegateTraces[1].channelId, 'Both experts must share the same team group channelId');
    assert.ok(
      botDoneC.data.delegateTraces[1].summary.includes('ALPHA-COURSE-99'),
      'Second expert (审核助手) must see first expert output from group context!'
    );

    const teamMsgsRes = await api(`/api/channels/${teamChannelId}/messages`, { cookie });
    assert.equal(teamMsgsRes.status, 200);
    assert.equal(teamMsgsRes.json.channel.kind, 'group');
    assert.ok(
      teamMsgsRes.json.messages.some((m: any) => m.senderName === '教研专家' && String(m.content).includes('ALPHA-COURSE-99')),
      'Team group must record first expert output'
    );
    assert.ok(
      teamMsgsRes.json.messages.some((m: any) => m.senderName === '审核助手' && String(m.content).includes('复核通过')),
      'Team group must record second expert review'
    );
    assert.ok(
      String(teamMsgsRes.json.channel.groupSummary).includes('教研专家') &&
        String(teamMsgsRes.json.channel.groupSummary).includes('审核助手'),
      'Team group rolling summary should capture both experts'
    );

    // =========================================================================
    // Scenario D: Delegated specialist approval_required relay when permission === 'ask'
    // =========================================================================
    let relayedApprovalId = '';
    let relayedApprovalBot = '';
    const respD = await fetch(`${base}/api/channels/${teloDm.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        content: 'SCENARIO_D_APPROVAL 请教研专家写一份需要确认权限的文档',
        permission: 'ask'
      })
    });
    const eventsD = await consumeSseStream(respD, async (ev) => {
      if (ev.event === 'approval_required') {
        relayedApprovalId = String(ev.data?.id || '');
        relayedApprovalBot = String(ev.data?.requestedByBotName || '');
        const r = await api(`/api/approvals/${relayedApprovalId}/resolve`, {
          method: 'POST',
          cookie,
          body: { decision: 'approved' }
        });
        assert.equal(r.status, 200, 'Resolving delegated approval from Telo Bot chat should succeed');
      }
    });
    assert.ok(relayedApprovalId, 'Specialist write under ask permission must bubble approval_required to Telo Bot SSE');
    assert.equal(relayedApprovalBot, '教研专家', 'Relayed approval must attribute requestedByBotName=教研专家');
    const botDoneD = eventsD.find((e) => e.event === 'bot_done');
    assert.ok(botDoneD && botDoneD.data.delegateTraces[0]?.status === 'done');

    // =========================================================================
    // Scenario E: Non-interactive IM mode suppresses ask_clarification across delegation
    // =========================================================================
    const reqCountBeforeE = observedRequests.length;
    const adminUserRow = bundle.appDb.db
      .prepare('SELECT id, tenant_id, username, display_name, role, created_at FROM users WHERE username = ? LIMIT 1')
      .get('admin') as any;
    const teloBotRow = botsAfterB.json.bots.find((b: any) => b.slug === 'telo-bot');
    await bundle.runtime.runSessionTurn({
      user: {
        id: adminUserRow.id,
        tenantId: adminUserRow.tenant_id,
        username: adminUserRow.username,
        displayName: adminUserRow.display_name,
        role: adminUserRow.role,
        authSource: 'local',
        createdAt: adminUserRow.created_at
      },
      sessionId: 'im-test-safe',
      projectId: null,
      selectedExpertId: null,
      selectedKbIds: [],
      mode: 'agent',
      permission: 'accept-edits',
      modelId: 'test-orch-v1',
      thinkingLevel: 'default',
      history: [],
      userContent: 'SCENARIO_E_IM_SAFE 帮我简单出个大纲',
      emit: () => {},
      bot: teloBotRow,
      sourceType: 'im',
      sourceTitle: '微信助手'
    });
    const reqsE = observedRequests.slice(reqCountBeforeE);
    assert.ok(reqsE.length >= 2, 'IM turn should call both Telo Bot and delegated specialist');
    for (const r of reqsE) {
      assert.equal(
        r.toolNames.includes('ask_clarification'),
        false,
        'Non-interactive IM runs (and their delegated specialists) must NOT expose ask_clarification'
      );
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => llmServer.close(() => resolve()));
    bundle.appDb.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
