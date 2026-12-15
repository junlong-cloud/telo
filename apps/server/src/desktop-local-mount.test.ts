import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createServer } from './app.js';
import { upsertProjectFileForUser } from './files.js';

async function apiReq<T = any>(
  baseUrl: string,
  cookie: string,
  method: string,
  urlPath: string,
  body?: unknown
): Promise<{ status: number; data: T; rawText?: string }> {
  const headers: Record<string, string> = {};
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    const data = (await res.json()) as T;
    return { status: res.status, data };
  }
  const rawText = await res.text();
  return { status: res.status, data: rawText as unknown as T, rawText };
}

test('Suite 40: Desktop local folder mount, bidirectional sync, native path & web isolation', async () => {
  const prevTarget = process.env.TELO_RUNTIME_TARGET;
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v11-data-'));
  const mountedFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-v11-mount-'));

  // Seed real disk files (plus hidden & Office temp lock files that must be ignored)
  fs.writeFileSync(path.join(mountedFolder, '教案原稿.md'), '# 第一章 机器学习概述\n\n原始课程内容。', 'utf8');
  fs.writeFileSync(
    path.join(mountedFolder, 'course.html'),
    '<!doctype html><html><body><h1>课堂演示</h1></body></html>',
    'utf8'
  );
  fs.writeFileSync(path.join(mountedFolder, '.secret-ignore'), 'hidden', 'utf8');
  fs.writeFileSync(path.join(mountedFolder, '~$教案原稿.docx'), 'lock', 'utf8');

  const bundle = createServer({ dataDir: tmpData });
  const srv = await new Promise<import('node:http').Server>((resolve) => {
    const s = bundle.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (srv.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Login as admin
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: process.env.TEACHCUB_ADMIN_PASSWORD || 'admin123' })
    });
    assert.equal(loginRes.status, 200);
    const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0] || '';
    const me = await apiReq<{ user: { id: string; tenantId: string } }>(baseUrl, cookie, 'GET', '/api/auth/me');
    const userId = me.data.user.id;
    const tenantId = me.data.user.tenantId;

    // 1. Web mode isolation checks
    delete process.env.TELO_RUNTIME_TARGET;
    const webHealth = await apiReq<any>(baseUrl, '', 'GET', '/api/health');
    assert.equal(webHealth.status, 200);
    assert.equal(webHealth.data.version, '0.16.0');
    assert.equal(webHealth.data.runtimeTarget, 'web');
    assert.equal(webHealth.data.capabilities.localFolderMount, false);
    assert.equal(webHealth.data.capabilities.nativeOfficeOpen, false);

    const webMountReject = await apiReq<any>(baseUrl, cookie, 'POST', '/api/projects', {
      name: 'Web不应挂载本机',
      localPath: mountedFolder
    });
    assert.equal(webMountReject.status, 400);

    // 2. Desktop mode enabled
    process.env.TELO_RUNTIME_TARGET = 'desktop';
    const deskHealth = await apiReq<any>(baseUrl, '', 'GET', '/api/health');
    assert.equal(deskHealth.status, 200);
    assert.equal(deskHealth.data.runtimeTarget, 'desktop');
    assert.equal(deskHealth.data.capabilities.localFolderMount, true);
    assert.equal(deskHealth.data.capabilities.nativeOfficeOpen, true);

    // Reject invalid paths (relative, non-existent, drive root)
    const relReject = await apiReq<any>(baseUrl, cookie, 'POST', '/api/projects', {
      name: '相对路径',
      localPath: './relative-dir'
    });
    assert.equal(relReject.status, 400);

    const missingReject = await apiReq<any>(baseUrl, cookie, 'POST', '/api/projects', {
      name: '不存在路径',
      localPath: path.join(mountedFolder, 'not-existing-subdir-xyz')
    });
    assert.equal(missingReject.status, 400);

    const rootDir = path.parse(mountedFolder).root;
    const rootReject = await apiReq<any>(baseUrl, cookie, 'POST', '/api/projects', {
      name: '磁盘根路径',
      localPath: rootDir
    });
    assert.equal(rootReject.status, 400);

    // 3. Create desktop project mounted to real local folder
    const created = await apiReq<{ project: { id: string; localPath: string; fileCount: number } }>(
      baseUrl,
      cookie,
      'POST',
      '/api/projects',
      {
        name: '2026春季备课本机目录',
        description: '本机课程文件夹直连测试',
        localPath: mountedFolder
      }
    );
    assert.equal(created.status, 201);
    assert.equal(created.data.project.localPath, path.resolve(mountedFolder));
    assert.equal(created.data.project.fileCount, 2);
    const projectId = created.data.project.id;

    // 4. List synced files (ignores hidden & Office lock files)
    const listed = await apiReq<{ files: Array<{ id: string; name: string }> }>(
      baseUrl,
      cookie,
      'GET',
      `/api/projects/${projectId}/files`
    );
    assert.equal(listed.status, 200);
    const names = listed.data.files.map((f) => f.name).sort();
    assert.deepEqual(names, ['course.html', '教案原稿.md']);

    const mdFile = listed.data.files.find((f) => f.name === '教案原稿.md')!;
    const htmlFile = listed.data.files.find((f) => f.name === 'course.html')!;

    // 5. Read content, HTML raw-preview bridge, and local-path endpoint
    const mdContent = await apiReq<{ content: string; isText: boolean }>(
      baseUrl,
      cookie,
      'GET',
      `/api/projects/${projectId}/files/${mdFile.id}/content`
    );
    assert.equal(mdContent.status, 200);
    assert.ok(mdContent.data.content.includes('原始课程内容'));

    const rawHtml = await apiReq<string>(
      baseUrl,
      cookie,
      'GET',
      `/api/projects/${projectId}/files/${htmlFile.id}/raw-preview`
    );
    assert.equal(rawHtml.status, 200);
    assert.ok((rawHtml.rawText || '').includes('TeloAnnotateBridge'));

    const loc = await apiReq<{ absPath: string; folderPath: string; exists: boolean; mountedLocal: boolean }>(
      baseUrl,
      cookie,
      'GET',
      `/api/projects/${projectId}/files/${mdFile.id}/local-path`
    );
    assert.equal(loc.status, 200);
    assert.equal(loc.data.absPath, path.join(path.resolve(mountedFolder), '教案原稿.md'));
    assert.equal(loc.data.folderPath, path.resolve(mountedFolder));
    assert.equal(loc.data.exists, true);
    assert.equal(loc.data.mountedLocal, true);

    // Reveal artifact also resolves real mounted path
    const rev = await apiReq<{ mode: string; absPath: string; folderPath: string }>(
      baseUrl,
      cookie,
      'POST',
      `/api/library/artifacts/${mdFile.id}/reveal`
    );
    assert.equal(rev.status, 200);
    assert.equal(rev.data.mode, 'desktop');
    assert.equal(rev.data.absPath, path.join(path.resolve(mountedFolder), '教案原稿.md'));

    // 6. AI write directly writes to mounted local disk folder + saves pre-edit snapshot
    upsertProjectFileForUser(
      bundle.appDb,
      tenantId,
      userId,
      projectId,
      '教案原稿.md',
      Buffer.from('# 第一章 机器学习概述\n\nAI 优化后的课程内容。', 'utf8'),
      'text/markdown',
      'AI 桌面直写改稿'
    );
    const diskText = fs.readFileSync(path.join(mountedFolder, '教案原稿.md'), 'utf8');
    assert.ok(diskText.includes('AI 优化后的课程内容'));

    const snaps = await apiReq<{ snapshots: Array<{ fileName: string; beforeContent: string }> }>(
      baseUrl,
      cookie,
      'GET',
      `/api/projects/${projectId}/snapshots`
    );
    assert.equal(snaps.status, 200);
    assert.ok(snaps.data.snapshots.some((s) => s.fileName === '教案原稿.md' && s.beforeContent.includes('原始课程内容')));

    // 7. External file dropped onto disk is auto-discovered, removed file is pruned
    fs.writeFileSync(path.join(mountedFolder, '新增评分表.csv'), '姓名,分数\n张三,95\n', 'utf8');
    const afterDrop = await apiReq<{ files: Array<{ name: string }> }>(
      baseUrl,
      cookie,
      'GET',
      `/api/projects/${projectId}/files`
    );
    assert.ok(afterDrop.data.files.some((f) => f.name === '新增评分表.csv'));

    fs.unlinkSync(path.join(mountedFolder, '新增评分表.csv'));
    const afterRemove = await apiReq<{ files: Array<{ name: string }> }>(
      baseUrl,
      cookie,
      'GET',
      `/api/projects/${projectId}/files`
    );
    assert.ok(!afterRemove.data.files.some((f) => f.name === '新增评分表.csv'));

    // 8. PATCH project can pin, update, and return desktop project folder path
    const patched = await apiReq<{ project: { localPath: string | null; pinned?: boolean } }>(
      baseUrl,
      cookie,
      'PATCH',
      `/api/projects/${projectId}`,
      { name: '已更新项目名', localPath: mountedFolder, pinned: true }
    );
    assert.equal(patched.status, 200);
    assert.equal(patched.data.project.localPath, path.resolve(mountedFolder));
    assert.equal(patched.data.project.pinned, true);

    const projLoc = await apiReq<{ folderPath: string; mountedLocal: boolean; exists: boolean }>(
      baseUrl,
      cookie,
      'GET',
      `/api/projects/${projectId}/local-path`
    );
    assert.equal(projLoc.status, 200);
    assert.equal(projLoc.data.folderPath, path.resolve(mountedFolder));
    assert.equal(projLoc.data.mountedLocal, true);
    assert.equal(projLoc.data.exists, true);

    // 8b. Session pin, archive, and move-to-project (v0.11.1)
    const sCreate = await apiReq<{ session: { id: string; projectId: string | null; pinned?: boolean; archived?: boolean } }>(
      baseUrl,
      cookie,
      'POST',
      '/api/sessions',
      { title: '待移动会话' }
    );
    assert.equal(sCreate.status, 201);
    const sid = sCreate.data.session.id;
    const sMoved = await apiReq<{ session: { projectId: string | null; pinned?: boolean; archived?: boolean } }>(
      baseUrl,
      cookie,
      'PATCH',
      `/api/sessions/${sid}`,
      { projectId, pinned: true, archived: true }
    );
    assert.equal(sMoved.status, 200);
    assert.equal(sMoved.data.session.projectId, projectId);
    assert.equal(sMoved.data.session.pinned, true);
    assert.equal(sMoved.data.session.archived, true);
    const sList = await apiReq<{ sessions: Array<{ id: string; pinned?: boolean; archived?: boolean }> }>(
      baseUrl,
      cookie,
      'GET',
      '/api/sessions'
    );
    assert.equal(sList.data.sessions[0]?.id, sid);
    assert.equal(sList.data.sessions[0]?.pinned, true);
    assert.equal(sList.data.sessions[0]?.archived, true);

    // 8c. Isolated chat_attachments (v0.11.2): upload, preview, raw fetch, zero project_files pollution, cross-user 404
    const attForm = new FormData();
    attForm.append(
      'file',
      new Blob(['# 附件测试\n\n这是仅放在对话上下文里的参考材料，不应进入项目文件列表。'], {
        type: 'text/markdown'
      }),
      '参考材料_仅上下文.md'
    );
    const attUpRes = await fetch(`${baseUrl}/api/attachments/upload`, {
      method: 'POST',
      headers: { Cookie: cookie },
      body: attForm
    });
    assert.equal(attUpRes.status, 201);
    const attUpJson = (await attUpRes.json()) as {
      attachment: { id: string; name: string; ext: string; textLength: number; rawUrl: string };
    };
    assert.equal(attUpJson.attachment.name, '参考材料_仅上下文.md');
    assert.equal(attUpJson.attachment.ext, 'MD');
    assert.ok(attUpJson.attachment.textLength > 10);

    // Must NOT pollute the project's right-sidebar files list!
    const projFilesAfterAtt = await apiReq<{ files: Array<{ name: string }> }>(
      baseUrl,
      cookie,
      'GET',
      `/api/projects/${projectId}/files`
    );
    assert.equal(
      projFilesAfterAtt.data.files.some((f) => f.name === '参考材料_仅上下文.md'),
      false,
      'chat attachment must not appear in project output files'
    );

    // Preview & raw fetch work cleanly for owner
    const attPrev = await apiReq<{ kind: string; content: string; isText: boolean }>(
      baseUrl,
      cookie,
      'GET',
      `/api/attachments/${attUpJson.attachment.id}/preview`
    );
    assert.equal(attPrev.status, 200);
    assert.equal(attPrev.data.kind, 'markdown');
    assert.ok(attPrev.data.content.includes('仅放在对话上下文里的参考材料'));

    const attRaw = await fetch(`${baseUrl}${attUpJson.attachment.rawUrl}`, {
      headers: { Cookie: cookie }
    });
    assert.equal(attRaw.status, 200);
    assert.ok((await attRaw.text()).includes('附件测试'));

    // Cross-user isolation: another user gets 404 on both preview and raw
    const reg2 = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'att_other_user', password: 'password123', displayName: '隔离测试' })
    });
    assert.equal(reg2.status, 201);
    const cookie2 = (reg2.headers.get('set-cookie') || '').split(';')[0] || '';
    const otherPrev = await apiReq<any>(
      baseUrl,
      cookie2,
      'GET',
      `/api/attachments/${attUpJson.attachment.id}/preview`
    );
    assert.equal(otherPrev.status, 404);
    const otherRaw = await fetch(`${baseUrl}${attUpJson.attachment.rawUrl}`, {
      headers: { Cookie: cookie2 }
    });
    assert.equal(otherRaw.status, 404);

    // 9. DELETE project must NEVER delete user's real local disk folder or files!
    const del = await apiReq<{ ok: true }>(baseUrl, cookie, 'DELETE', `/api/projects/${projectId}`);
    assert.equal(del.status, 200);
    assert.equal(fs.existsSync(mountedFolder), true);
    assert.equal(fs.existsSync(path.join(mountedFolder, '教案原稿.md')), true);
    assert.equal(fs.existsSync(path.join(mountedFolder, 'course.html')), true);

    // 10. Web mode rejects local-path endpoint
    delete process.env.TELO_RUNTIME_TARGET;
    const webLocReject = await apiReq<any>(
      baseUrl,
      cookie,
      'GET',
      `/api/projects/${projectId}/files/${mdFile.id}/local-path`
    );
    assert.equal(webLocReject.status, 400);
  } finally {
    if (prevTarget === undefined) delete process.env.TELO_RUNTIME_TARGET;
    else process.env.TELO_RUNTIME_TARGET = prevTarget;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    bundle.close();
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(mountedFolder, { recursive: true, force: true });
  }
});

test('Suite 41 (v0.11.2): Desktop In-App Auto-Updater (semver, local folder, HTTP stream, SHA-256 tamper guard & install trigger)', async () => {
  const crypto = await import('node:crypto');
  const http = await import('node:http');
  const { fileURLToPath } = await import('node:url');
  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const updaterModPath = path.resolve(testDir, '..', '..', 'desktop', 'updater.mjs');
  const { compareSemver, createDesktopUpdater } = (await import(`file:///${updaterModPath.replace(/\\/g, '/')}`)) as {
    compareSemver: (a: string, b: string) => number;
    createDesktopUpdater: (opts: any) => any;
  };

  assert.equal(compareSemver('0.11.2', '0.11.2'), 0);
  assert.equal(compareSemver('0.11.3', '0.11.2'), 1);
  assert.equal(compareSemver('0.11.1', '0.11.2'), -1);
  assert.equal(compareSemver('v1.0.0', '0.99.9'), 1);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-updater-test-'));
  const feedDir = path.join(tmpRoot, 'feed');
  const stagingDir = path.join(tmpRoot, 'staging');
  fs.mkdirSync(feedDir, { recursive: true });

  const fakeInstallerBuf = Buffer.from('MZ-TELO-FAKE-NSIS-PAYLOAD-FOR-TEST-0.11.3'.repeat(64));
  const goodSha = crypto.createHash('sha256').update(fakeInstallerBuf).digest('hex');
  fs.writeFileSync(path.join(feedDir, 'Telo-Setup-0.11.3.exe'), fakeInstallerBuf);
  fs.writeFileSync(
    path.join(feedDir, 'latest.json'),
    JSON.stringify({
      version: '0.11.3',
      releasedAt: new Date().toISOString(),
      installerFile: 'Telo-Setup-0.11.3.exe',
      sizeBytes: fakeInstallerBuf.length,
      sha256: goodSha,
      notes: ['支持应用内一键原地升级', '修复测试缺陷']
    }),
    'utf8'
  );

  let cfg: Record<string, any> = { updateSource: feedDir, autoCheckUpdates: true };
  const launchedEvents: Array<{ installerPath: string; silent: boolean }> = [];
  const updater = createDesktopUpdater({
    currentVersion: '0.11.2',
    getConfig: () => cfg,
    saveConfig: (next: any) => {
      cfg = next;
    },
    stagingDir,
    launchInstaller: async (info: any) => {
      launchedEvents.push(info);
    }
  });

  try {
    // 1. Local folder check + download + SHA-256 pass + install hook
    const st1 = await updater.checkForUpdates();
    assert.equal(st1.status, 'available');
    assert.equal(st1.latestVersion, '0.11.3');
    assert.equal(st1.notes.length, 2);

    const st2 = await updater.downloadUpdate();
    assert.equal(st2.status, 'downloaded');
    assert.equal(st2.progressPercent, 100);
    assert.ok(st2.downloadedPath && fs.existsSync(st2.downloadedPath));

    const instRes = await updater.installUpdate({ silent: true });
    assert.equal(instRes.ok, true);
    const launched = launchedEvents[0];
    assert.ok(launched && launched.silent === true && launched.installerPath.endsWith('Telo-Setup-0.11.3.exe'));

    // 2. SHA-256 tamper rejection
    fs.writeFileSync(
      path.join(feedDir, 'latest.json'),
      JSON.stringify({
        version: '0.11.5',
        installerFile: 'Telo-Setup-0.11.3.exe',
        sizeBytes: fakeInstallerBuf.length,
        sha256: '0'.repeat(64)
      }),
      'utf8'
    );
    const stTamperCheck = await updater.checkForUpdates();
    assert.equal(stTamperCheck.status, 'available');
    const stTamperDl = await updater.downloadUpdate();
    assert.equal(stTamperDl.status, 'error');
    assert.ok(String(stTamperDl.error || '').includes('SHA-256'));

    // 3. Remote HTTP feed check + streaming download + SHA-256 pass
    const httpSrv = http.createServer((req, res) => {
      if (req.url === '/latest.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            version: '0.11.5',
            installerFile: 'Telo-Setup-0.11.5.exe',
            sizeBytes: fakeInstallerBuf.length,
            sha256: goodSha,
            notes: ['HTTP 校内源更新测试']
          })
        );
        return;
      }
      if (req.url === '/Telo-Setup-0.11.5.exe') {
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(fakeInstallerBuf.length)
        });
        res.end(fakeInstallerBuf);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => httpSrv.listen(0, '127.0.0.1', resolve));
    const addr = httpSrv.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    try {
      updater.setUpdateConfig({ updateSource: `http://127.0.0.1:${port}` });
      const hCheck = await updater.checkForUpdates();
      assert.equal(hCheck.status, 'available');
      assert.equal(hCheck.latestVersion, '0.11.5');
      const hDl = await updater.downloadUpdate();
      assert.equal(hDl.status, 'downloaded');
      assert.equal(hDl.progressPercent, 100);
    } finally {
      await new Promise<void>((resolve) => httpSrv.close(() => resolve()));
    }

    // 3b. Regression guard (v0.12.2): main.mjs must NEVER pair detached:true + windowsHide:true on powershell.exe
    const mainMjsText = fs.readFileSync(path.resolve(process.cwd(), '..', '..', 'apps', 'desktop', 'main.mjs'), 'utf8');
    assert.ok(mainMjsText.includes('launch-telo-update.vbs'), 'main.mjs should use wscript VBS detached launcher');
    assert.ok(mainMjsText.includes('waitForHeartbeat'), 'main.mjs must verify updater startup heartbeat before exit');
    assert.ok(
      !/spawn\(\s*'powershell\.exe'[\s\S]{0,260}detached:\s*true[\s\S]{0,80}windowsHide:\s*true/.test(mainMjsText),
      'main.mjs must not combine detached:true and windowsHide:true on powershell.exe'
    );

    // 4. Regression test (v0.11.3): WeChat iLink inbound -> AI reply (with empty thinking='') -> sendmessage succeeds with zero NOT NULL error!
    const wechatTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'telo-wechat-test-'));
    const sentPayloads: Array<any> = [];
    let polledOnce = false;
    const mockILink = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let parsed: any = {};
        try {
          parsed = JSON.parse(raw || '{}');
        } catch {}
        if (req.url === '/ilink/bot/getupdates') {
          if (!polledOnce) {
            polledOnce = true;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                ret: 0,
                get_updates_buf: 'buf_1',
                msgs: [
                  {
                    message_id: 'wx_msg_001',
                    from_user_id: 'wx_owner_001@im.wechat',
                    message_type: 1,
                    context_token: 'ctx_tok_999',
                    item_list: [{ type: 1, text_item: { text: 'Hi' } }]
                  }
                ]
              })
            );
          } else {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ret: 0, get_updates_buf: 'buf_1', msgs: [] }));
          }
          return;
        }
        if (req.url === '/ilink/bot/sendmessage') {
          sentPayloads.push(parsed);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ret: 0, errcode: 0 }));
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });
    await new Promise<void>((resolve) => mockILink.listen(0, '127.0.0.1', resolve));
    const wxAddr = mockILink.address();
    const wxPort = typeof wxAddr === 'object' && wxAddr ? wxAddr.port : 0;
    const { WeChatILinkManager } = await import('./wechat-ilink.js');
    const wxBundle = createServer({ dataDir: wechatTmp });
    try {
      const adminRow = wxBundle.appDb.db
        .prepare("SELECT id, tenant_id FROM users WHERE username = 'admin'")
        .get() as { id: string; tenant_id: string };
      const fakeBotId = 'imbot_wx_test_113';
      const nowIso = new Date().toISOString();
      const credsEnc = wxBundle.appDb.secretBox.encrypt(
        JSON.stringify({
          botToken: 'tok_test_113',
          ilinkBotId: 'test@im.bot',
          ilinkUserId: 'wx_owner_001@im.wechat',
          ilinkBaseUrl: `http://127.0.0.1:${wxPort}`,
          getUpdatesBuf: ''
        })
      );
      wxBundle.appDb.db
        .prepare(
          `INSERT INTO im_bots (id, tenant_id, user_id, platform, name, enabled, status, credentials_enc, webhook_token, model, access_mode, enable_chat, created_at, updated_at)
           VALUES (?, ?, ?, 'wechat', '微信助手', 1, 'connected', ?, 'wh_113', 'deepseek-flash', 'owner_only', 1, ?, ?)`
        )
        .run(fakeBotId, adminRow.tenant_id, adminRow.id, credsEnc, nowIso, nowIso);

      // Stub runtime turn returning empty thinking='' (the exact trigger for the old NOT NULL bug!)
      const fakeRuntime = {
        runSessionTurn: async () => ({
          content: '你好！我是 Telo 微信助手，已收到你的消息。',
          thinking: '',
          model: 'deepseek-flash',
          toolEvents: [],
          tokenStats: { promptTokens: 10, completionTokens: 12, totalTokens: 22 }
        })
      } as any;

      const mgr = new WeChatILinkManager(wxBundle.appDb, fakeRuntime);
      mgr.startPoller(fakeBotId);
      const waitEnd = Date.now() + 5000;
      let okLog: { status: string; reply: string } | undefined;
      while (Date.now() < waitEnd) {
        okLog = wxBundle.appDb.db
          .prepare('SELECT status, reply FROM im_message_logs WHERE bot_id = ? ORDER BY created_at DESC LIMIT 1')
          .get(fakeBotId) as { status: string; reply: string } | undefined;
        if (sentPayloads.length > 0 && okLog?.status === 'ok') break;
        await new Promise((r) => setTimeout(r, 80));
      }
      mgr.stopAll();

      assert.equal(sentPayloads.length, 1, 'WeChat iLink must send AI reply via sendmessage');
      assert.equal(sentPayloads[0]?.msg?.to_user_id, 'wx_owner_001@im.wechat');
      assert.equal(sentPayloads[0]?.msg?.context_token, 'ctx_tok_999');
      assert.ok(
        String(sentPayloads[0]?.msg?.item_list?.[0]?.text_item?.text || '').includes('Telo 微信助手')
      );
      assert.equal(okLog?.status, 'ok');
    } finally {
      await new Promise<void>((resolve) => mockILink.close(() => resolve()));
      wxBundle.close();
      fs.rmSync(wechatTmp, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
