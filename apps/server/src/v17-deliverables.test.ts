import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer } from './app.js';
import { getProjectWorkspaceDir, listProjectFilesForUser } from './files.js';
import { snapshotProjectDirFiles, syncChangedProjectDirFiles } from './project-sandbox.js';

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

test('Suite 55: Session deliverables persist in chat_messages.attachments_json & syncChangedProjectDirFiles works', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v17-deliverables-'));
  const repoRoot = path.resolve(process.cwd(), '..', '..');
  const { app, appDb } = createServer({ dataDir: tmpDir, repoRoot });
  const srv = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => srv.once('listening', resolve));
  const port = (srv.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: process.env.TEACHCUB_ADMIN_PASSWORD || 'admin123' })
    });
    assert.equal(loginRes.status, 200);
    const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0]!;
    const { user } = (await loginRes.json()) as { user: { id: string; tenantId: string } };

    // Create a project and a session bound to it
    const projRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ name: '交付卡片回归项目', description: '测试会话产出持久化' })
    });
    assert.equal(projRes.status, 201);
    const { project } = (await projRes.json()) as { project: { id: string } };

    // 1. Verify syncChangedProjectDirFiles detects new files and respects deleteBlockedExecutables=false
    const projectDir = getProjectWorkspaceDir(appDb, user.tenantId, project.id);
    const before = snapshotProjectDirFiles(projectDir);
    fs.writeFileSync(path.join(projectDir, 'courses.json'), JSON.stringify({ meta: { grade: 2026 } }), 'utf8');
    fs.writeFileSync(path.join(projectDir, 'helper.bat'), '@echo off\n', 'utf8');
    const syncRes = syncChangedProjectDirFiles({
      appDb,
      tenantId: user.tenantId,
      userId: user.id,
      projectId: project.id,
      projectDir,
      beforeFiles: before,
      note: '测试终端同步',
      deleteBlockedExecutables: false
    });
    assert.equal(syncRes.syncedFiles.length, 1);
    assert.equal(syncRes.syncedFiles[0]?.name, 'courses.json');
    assert.equal(fs.existsSync(path.join(projectDir, 'helper.bat')), true, 'local shell mode must not delete existing executables');
    assert.ok(listProjectFilesForUser(appDb, user.tenantId, user.id, project.id).some((f) => f.name === 'courses.json'));

    // Register deterministic mock provider for session test
    const provRes = await fetch(`${baseUrl}/api/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        name: 'Mock Provider',
        baseUrl: 'mock://teachcub-local',
        apiKey: 'mock-key',
        models: ['mock-teachcub'],
        isDefault: true
      })
    });
    assert.equal(provRes.status, 201);

    // 2. Verify Session turn persists outcome.attachments in SSE done AND GET /api/sessions/:id
    const sessRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        projectId: project.id,
        title: '测试会话产出持久化',
        mode: 'agent',
        permission: 'accept-edits',
        model: 'mock-teachcub'
      })
    });
    assert.equal(sessRes.status, 201);
    const { session } = (await sessRes.json()) as { session: { id: string } };

    // Trigger deterministic mock write_project_file tool path in session
    const msgRes = await fetch(`${baseUrl}/api/sessions/${session.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ content: '请帮我写入文件 方案测试.md' })
    });
    assert.equal(msgRes.status, 200);
    const sseEvents = parseSse(await msgRes.text());
    const doneEvent = sseEvents.find((e) => e.event === 'done');
    assert.ok(doneEvent, 'SSE should emit done event');
    assert.ok(
      Array.isArray(doneEvent.data?.message?.attachments) && doneEvent.data.message.attachments.length > 0,
      `Session done event must include produced attachments, got: ${JSON.stringify(doneEvent.data?.message)}`
    );

    const detailRes = await fetch(`${baseUrl}/api/sessions/${session.id}`, {
      headers: { Cookie: cookie }
    });
    assert.equal(detailRes.status, 200);
    const detail = (await detailRes.json()) as { messages: Array<{ role: string; attachments?: Array<{ name: string; fileId?: string; projectId?: string }> }> };
    const assistantMsg = detail.messages.find((m) => m.role === 'assistant');
    assert.ok(assistantMsg, 'Assistant message must be persisted');
    assert.ok(
      Array.isArray(assistantMsg.attachments) && assistantMsg.attachments.length > 0,
      'GET /api/sessions/:id must return persisted attachments on assistant message'
    );
    assert.equal(assistantMsg.attachments[0]?.projectId, project.id);
    assert.ok(assistantMsg.attachments[0]?.fileId);
  } finally {
    srv.close();
    appDb.db.close();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});
