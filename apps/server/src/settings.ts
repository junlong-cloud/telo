import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import type {
  ClearCacheResponse,
  CreateProviderRequest,
  ModelMetaEntryDTO,
  ModelProviderDTO,
  ProviderAuthType,
  ProviderCategory,
  ScannedModelItemDTO,
  ScanProviderModelsRequest,
  ScanProviderModelsResponse,
  StorageInfoDTO,
  UpdateProviderRequest,
  UpdateStoragePathRequest,
  UserSettingsDTO
} from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import {
  DEFAULT_USER_SETTINGS,
  readConfiguredDataDir,
  resolveStorageConfigPath,
  validateStorageTargetDir
} from './db.js';
import type { AuthedRequest } from './auth.js';
import { requireAdmin } from './admin.js';
import { maskApiKey, newId } from './crypto.js';

interface ProviderRow {
  id: string;
  tenant_id: string;
  user_id: string;
  name: string;
  base_url: string;
  api_key_enc: string;
  models_json: string;
  model_meta_json?: string;
  is_default: number;
  status: string;
  auth_type?: string;
  category?: string;
  preset_id?: string;
  subscription_account?: string;
  created_at: string;
}

export interface ResolvedProvider {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  models: string[];
  modelMeta: Record<string, ModelMetaEntryDTO>;
  isDefault: boolean;
  presetId?: string;
}

function parseModelMetaJson(raw?: string | null): Record<string, ModelMetaEntryDTO> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, ModelMetaEntryDTO> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (!v || typeof v !== 'object') continue;
      const obj = v as Record<string, unknown>;
      const cw = typeof obj.contextWindow === 'number' && obj.contextWindow > 0 ? Math.floor(obj.contextWindow) : undefined;
      const mt = typeof obj.maxTokens === 'number' && obj.maxTokens > 0 ? Math.floor(obj.maxTokens) : undefined;
      if (cw || mt) out[k] = { ...(cw ? { contextWindow: cw } : {}), ...(mt ? { maxTokens: mt } : {}) };
    }
    return out;
  } catch {
    return {};
  }
}

export function getUserSettings(appDb: AppDatabase, userId: string): UserSettingsDTO {
  const row = appDb.db
    .prepare('SELECT settings_json FROM user_settings WHERE user_id = ?')
    .get(userId) as { settings_json: string } | undefined;
  if (!row) return { ...DEFAULT_USER_SETTINGS };
  try {
    return { ...DEFAULT_USER_SETTINGS, ...(JSON.parse(row.settings_json) as Partial<UserSettingsDTO>) };
  } catch {
    return { ...DEFAULT_USER_SETTINGS };
  }
}

export function resolveProviderForModel(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  modelId: string
): ResolvedProvider | null {
  const rows = appDb.db
    .prepare(
      `SELECT * FROM model_providers
       WHERE tenant_id = ? AND user_id = ? AND COALESCE(category, 'llm') != 'classifier'
       ORDER BY is_default DESC, created_at ASC`
    )
    .all(tenantId, userId) as unknown as ProviderRow[];

  const parsed = rows.map(r => {
    let models: string[] = [];
    try {
      models = JSON.parse(r.models_json) as string[];
    } catch {
      models = [];
    }
    return {
      id: r.id,
      name: r.name,
      baseUrl: r.base_url.replace(/\/+$/, ''),
      apiKey: appDb.secretBox.decrypt(r.api_key_enc),
      models,
      modelMeta: parseModelMetaJson(r.model_meta_json),
      isDefault: Boolean(r.is_default),
      presetId: r.preset_id || ''
    };
  });

  const isReady = (p: ResolvedProvider) =>
    p.apiKey.length > 0 || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?|^mock:\/\//i.test(p.baseUrl);
  const exactReady = parsed.find(p => p.models.includes(modelId) && isReady(p));
  if (exactReady) return exactReady;
  const defaultReady = parsed.find(p => p.isDefault && isReady(p));
  if (defaultReady) return defaultReady;
  const exact = parsed.find(p => p.models.includes(modelId));
  return exact ?? parsed.find(isReady) ?? parsed[0] ?? null;
}

function toProviderDTO(appDb: AppDatabase, row: ProviderRow): ModelProviderDTO {
  const plainKey = appDb.secretBox.decrypt(row.api_key_enc);
  let models: string[] = [];
  try {
    models = JSON.parse(row.models_json) as string[];
  } catch {
    models = [];
  }
  const authType: ProviderAuthType = row.auth_type === 'subscription' ? 'subscription' : 'api-key';
  const category: ProviderCategory = row.category === 'classifier' ? 'classifier' : 'llm';
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.base_url,
    apiKeyMasked: maskApiKey(plainKey),
    hasApiKey: plainKey.length > 0,
    models,
    modelMeta: parseModelMetaJson(row.model_meta_json),
    isDefault: Boolean(row.is_default),
    status: row.status,
    authType,
    category,
    presetId: row.preset_id || undefined,
    subscriptionAccount: row.subscription_account || undefined,
    createdAt: row.created_at
  };
}

function measureDirectory(dirPath: string): { bytes: number; count: number } {
  if (!fs.existsSync(dirPath)) return { bytes: 0, count: 0 };
  let bytes = 0;
  let count = 0;
  const stack = [dirPath];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      try {
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (entry.isFile()) {
          bytes += fs.statSync(full).size;
          count += 1;
        }
      } catch {
        // ignore unreadable transient entry
      }
    }
  }
  return { bytes, count };
}

function getStorageInfo(appDb: AppDatabase): StorageInfoDTO {
  const configured = readConfiguredDataDir(appDb.repoRoot) || appDb.dataDir;
  const cacheStats = measureDirectory(appDb.cacheDir);
  const uploadStats = measureDirectory(appDb.uploadsDir);
  let dbBytes = 0;
  for (const name of ['teachcub.db', 'teachcub.db-wal', 'teachcub.db-shm']) {
    const p = path.join(appDb.dataDir, name);
    if (fs.existsSync(p)) {
      try {
        dbBytes += fs.statSync(p).size;
      } catch {
        // ignore
      }
    }
  }
  return {
    dataDir: path.resolve(appDb.dataDir),
    configuredDataDir: path.resolve(configured),
    pendingRestart: path.resolve(configured) !== path.resolve(appDb.dataDir),
    cacheBytes: cacheStats.bytes,
    cacheItemCount: cacheStats.count,
    dbBytes,
    uploadsBytes: uploadStats.bytes
  };
}

export function createSettingsRouter(appDb: AppDatabase): Router {
  const router = Router();

  router.get('/settings', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    res.json({ settings: getUserSettings(appDb, user.id) });
  });

  router.patch('/settings', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const current = getUserSettings(appDb, user.id);
    const patch = (req.body || {}) as Partial<UserSettingsDTO>;
    const next: UserSettingsDTO = { ...current, ...patch };
    const now = new Date().toISOString();
    appDb.db
      .prepare(
        `INSERT INTO user_settings (user_id, tenant_id, settings_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at`
      )
      .run(user.id, user.tenantId, JSON.stringify(next), now);
    res.json({ settings: next });
  });

  router.post('/settings/reset-instructions', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const current = getUserSettings(appDb, user.id);
    const next: UserSettingsDTO = { ...current, globalInstructions: appDb.defaultAgentPrompt };
    const now = new Date().toISOString();
    appDb.db
      .prepare(
        `INSERT INTO user_settings (user_id, tenant_id, settings_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at`
      )
      .run(user.id, user.tenantId, JSON.stringify(next), now);
    res.json({ settings: next });
  });

  router.get('/providers', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const rows = appDb.db
      .prepare(
        'SELECT * FROM model_providers WHERE tenant_id = ? AND user_id = ? ORDER BY is_default DESC, created_at ASC'
      )
      .all(user.tenantId, user.id) as unknown as ProviderRow[];
    res.json({ providers: rows.map(r => toProviderDTO(appDb, r)) });
  });

  // v0.7.0: Mira-style Model Scanner (input Base URL + API Key -> scan available models live)
  router.post('/providers/scan', async (req: AuthedRequest, res) => {
    const body = (req.body || {}) as Partial<ScanProviderModelsRequest>;
    const rawUrl = (body.baseUrl || '').trim().replace(/\/+$/, '');
    const apiKey = (body.apiKey || '').trim();
    const presetId = (body.presetId || '').trim().toLowerCase();
    if (!rawUrl) {
      res.status(400).json({ error: '请先填写接口地址（Base URL）' });
      return;
    }

    const started = Date.now();
    const inferSuggestedName = (): string => {
      const u = rawUrl.toLowerCase();
      if (presetId === 'deepseek' || u.includes('deepseek.com')) return 'DeepSeek';
      if (presetId === 'kimi' || u.includes('moonshot.cn') || u.includes('kimi.com')) return '月之暗面 Kimi';
      if (presetId === 'zhipu' || u.includes('bigmodel.cn')) return '智谱 GLM';
      if (presetId === 'bailian') return '阿里百炼';
      if (presetId === 'qwen' || u.includes('dashscope.aliyuncs.com')) return '通义千问 Qwen';
      if (presetId === 'minimax' || u.includes('minimax')) return 'MiniMax';
      if (presetId === 'volcengine' || presetId === 'ark' || u.includes('volces.com')) return '火山方舟';
      if (presetId === 'openrouter' || u.includes('openrouter.ai')) return 'OpenRouter';
      if (presetId === 'siliconflow' || u.includes('siliconflow.cn')) return 'SiliconFlow';
      if (presetId === 'ollama' || u.includes('11434') || u.includes('127.0.0.1') || u.includes('localhost')) return '本机模型服务';
      try {
        return new URL(rawUrl).hostname.replace(/^api\./, '');
      } catch {
        return '自定义模型服务';
      }
    };

    const suggestedName = inferSuggestedName();
    const isAnthropic = presetId === 'anthropic' || /anthropic\.com/i.test(rawUrl);

    if (rawUrl.startsWith('mock://')) {
      const payload: ScanProviderModelsResponse = {
        ok: true,
        latencyMs: Math.max(12, Date.now() - started),
        detectedProtocol: 'mock',
        suggestedName: suggestedName === '自定义模型服务' ? 'Telo 模拟服务' : suggestedName,
        models: [
          { id: 'deepseek-flash', label: '轻量快速 · 日常问答与小任务', recommended: true },
          { id: 'deepseek-reasoner', label: '深度推理 · 方案规划与审校', recommended: true },
          { id: 'qwen3-max', label: '通义旗舰 · 长文档撰写', recommended: true },
          { id: 'glm-4.5', label: '中文学术优化' }
        ],
        message: '扫描成功，共发现 4 个可用模型（本地模拟测试模式）'
      };
      res.json(payload);
      return;
    }

    const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(rawUrl);
    if (!apiKey && !isLocal) {
      res.status(400).json({ error: '请输入 API Key 后再扫描可用模型（本机地址可留空）' });
      return;
    }

    const RECOMMENDED_HINTS = [
      /deepseek-flash|deepseek-chat|deepseek-reasoner|deepseek-v3|deepseek-r1/i,
      /kimi-k2|moonshot-v1/i,
      /glm-4\.5|glm-4-plus|glm-4-air|glm-z1/i,
      /qwen3|qwen-max|qwen-plus|qwen-turbo|qwen2\.5-72b/i,
      /doubao-seed|doubao-1\.5|ep-/i,
      /claude-(?:opus|sonnet|3\.7|4)/i,
      /gpt-5|gpt-4\.1|gpt-4o|o3|o4-mini/i,
      /minimax|abab/i
    ];
    const NOISE_RE = /(?:embedding|rerank|whisper|tts|dall-e|moderation|realtime|audio|transcribe|bge-|text-similarity)/i;

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 9000);
      const modelsUrl = isAnthropic
        ? rawUrl.endsWith('/v1')
          ? `${rawUrl}/models`
          : `${rawUrl}/v1/models`
        : `${rawUrl}/models`;
      const headers: Record<string, string> = isAnthropic
        ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
        : apiKey
          ? { Authorization: `Bearer ${apiKey}` }
          : {};

      const resp = await fetch(modelsUrl, { headers, signal: controller.signal });
      clearTimeout(timer);
      const latencyMs = Date.now() - started;

      if (!resp.ok) {
        res.json({
          ok: false,
          latencyMs,
          detectedProtocol: isAnthropic ? 'anthropic' : 'openai',
          suggestedName,
          models: [],
          message: `接口返回 HTTP ${resp.status}，请确认接口地址与 API Key 是否有效`
        } satisfies ScanProviderModelsResponse);
        return;
      }

      const data = (await resp.json().catch(() => ({}))) as {
        data?: Array<Record<string, unknown>>;
        models?: Array<Record<string, unknown>>;
      };
      const rawItems = Array.isArray(data.data)
        ? data.data
        : Array.isArray(data.models)
          ? data.models
          : [];
      const metaById = new Map<string, { contextWindow?: number; maxTokens?: number }>();
      const uniqueIds: string[] = [];
      const seen = new Set<string>();
      for (const rawItem of rawItems) {
        const id = String(rawItem.id || rawItem.name || '').trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        uniqueIds.push(id);
        const topProvider =
          rawItem.top_provider && typeof rawItem.top_provider === 'object'
            ? (rawItem.top_provider as Record<string, unknown>)
            : null;
        const cwCandidate =
          rawItem.context_length ??
          rawItem.context_window ??
          rawItem.max_context_length ??
          rawItem.max_model_len ??
          topProvider?.context_length;
        const mtCandidate =
          rawItem.max_output_tokens ??
          rawItem.max_completion_tokens ??
          rawItem.max_tokens ??
          topProvider?.max_completion_tokens;
        const contextWindow = typeof cwCandidate === 'number' && cwCandidate > 0 ? Math.floor(cwCandidate) : undefined;
        const maxTokens = typeof mtCandidate === 'number' && mtCandidate > 0 ? Math.floor(mtCandidate) : undefined;
        if (contextWindow || maxTokens) {
          metaById.set(id, { ...(contextWindow ? { contextWindow } : {}), ...(maxTokens ? { maxTokens } : {}) });
        }
      }
      const chatOnly = uniqueIds.filter((id) => !NOISE_RE.test(id));
      const pool = chatOnly.length > 0 ? chatOnly : uniqueIds;

      const mapped: ScannedModelItemDTO[] = pool
        .map((id) => {
          const meta = metaById.get(id);
          return {
            id,
            recommended: RECOMMENDED_HINTS.some((re) => re.test(id)),
            ...(meta?.contextWindow ? { contextWindow: meta.contextWindow } : {}),
            ...(meta?.maxTokens ? { maxTokens: meta.maxTokens } : {})
          };
        })
        .sort((a, b) => Number(Boolean(b.recommended)) - Number(Boolean(a.recommended)) || a.id.localeCompare(b.id))
        .slice(0, 60);

      if (mapped.length > 0 && !mapped.some((m) => m.recommended)) {
        mapped.slice(0, Math.min(3, mapped.length)).forEach((m) => {
          m.recommended = true;
        });
      }

      res.json({
        ok: mapped.length > 0,
        latencyMs,
        detectedProtocol: isAnthropic ? 'anthropic' : 'openai',
        suggestedName,
        models: mapped,
        message:
          mapped.length > 0
            ? `扫描完成（${latencyMs}ms），共发现 ${mapped.length} 个可用模型`
            : '接口连通正常，但未返回模型清单，可在下方手动补充模型名称'
      } satisfies ScanProviderModelsResponse);
    } catch (err) {
      res.json({
        ok: false,
        latencyMs: Date.now() - started,
        detectedProtocol: isAnthropic ? 'anthropic' : 'openai',
        suggestedName,
        models: [],
        message: `无法连接 ${rawUrl}（${err instanceof Error ? err.message : '网络异常'}）`
      } satisfies ScanProviderModelsResponse);
    }
  });

  router.post('/providers', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body || {}) as Partial<CreateProviderRequest>;
    const name = (body.name || '').trim();
    const baseUrl = (body.baseUrl || '').trim().replace(/\/+$/, '');
    const apiKey = (body.apiKey || '').trim();
    const models = Array.isArray(body.models)
      ? body.models.map(m => String(m).trim()).filter(Boolean)
      : [];

    if (!name || !baseUrl) {
      res.status(400).json({ error: '请填写服务商名称和接口地址' });
      return;
    }
    if (!models.length) {
      res.status(400).json({ error: '请至少填写一个模型名称' });
      return;
    }

    const id = newId('prov');
    const now = new Date().toISOString();
    const authType: ProviderAuthType = body.authType === 'subscription' ? 'subscription' : 'api-key';
    const category: ProviderCategory = body.category === 'classifier' ? 'classifier' : 'llm';
    const presetId = (body.presetId || '').trim();
    const subscriptionAccount = (body.subscriptionAccount || '').trim();
    const isDefault = body.isDefault && category !== 'classifier' ? 1 : 0;
    if (isDefault) {
      appDb.db
        .prepare('UPDATE model_providers SET is_default = 0 WHERE tenant_id = ? AND user_id = ?')
        .run(user.tenantId, user.id);
    }

    const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(baseUrl) || baseUrl.startsWith('mock://');
    const status =
      authType === 'subscription'
        ? apiKey || subscriptionAccount
          ? '已授权'
          : '待登录'
        : apiKey || isLocal
          ? '已配置'
          : '待填密钥';

    const modelMetaJson = JSON.stringify(
      body.modelMeta && typeof body.modelMeta === 'object' ? body.modelMeta : {}
    );
    appDb.db
      .prepare(
        `INSERT INTO model_providers (id, tenant_id, user_id, name, base_url, api_key_enc, models_json, model_meta_json, is_default, status, auth_type, category, preset_id, subscription_account, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        user.tenantId,
        user.id,
        name,
        baseUrl,
        appDb.secretBox.encrypt(apiKey),
        JSON.stringify(models),
        modelMetaJson,
        isDefault,
        status,
        authType,
        category,
        presetId,
        subscriptionAccount,
        now
      );

    const row = appDb.db.prepare('SELECT * FROM model_providers WHERE id = ?').get(id) as unknown as ProviderRow;
    res.status(201).json({ provider: toProviderDTO(appDb, row) });
  });

  router.patch('/providers/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = appDb.db
      .prepare('SELECT * FROM model_providers WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.id, user.tenantId, user.id) as ProviderRow | undefined;

    if (!existing) {
      res.status(404).json({ error: '未找到该模型服务商' });
      return;
    }

    const body = (req.body || {}) as Partial<UpdateProviderRequest>;
    const name = body.name !== undefined ? body.name.trim() || existing.name : existing.name;
    const baseUrl =
      body.baseUrl !== undefined ? body.baseUrl.trim().replace(/\/+$/, '') || existing.base_url : existing.base_url;
    const apiKeyEnc =
      body.apiKey !== undefined ? appDb.secretBox.encrypt(body.apiKey.trim()) : existing.api_key_enc;
    const modelsJson =
      body.models !== undefined
        ? JSON.stringify(body.models.map(m => String(m).trim()).filter(Boolean))
        : existing.models_json;
    const authType: ProviderAuthType =
      body.authType === 'subscription' || body.authType === 'api-key'
        ? body.authType
        : existing.auth_type === 'subscription'
          ? 'subscription'
          : 'api-key';
    const category: ProviderCategory =
      body.category === 'classifier' || body.category === 'llm'
        ? body.category
        : existing.category === 'classifier'
          ? 'classifier'
          : 'llm';
    const presetId = body.presetId !== undefined ? body.presetId.trim() : existing.preset_id || '';
    const subscriptionAccount =
      body.subscriptionAccount !== undefined
        ? body.subscriptionAccount.trim()
        : existing.subscription_account || '';
    const isDefault =
      category === 'classifier'
        ? 0
        : body.isDefault !== undefined
          ? body.isDefault
            ? 1
            : 0
          : existing.is_default;

    if (isDefault) {
      appDb.db
        .prepare('UPDATE model_providers SET is_default = 0 WHERE tenant_id = ? AND user_id = ?')
        .run(user.tenantId, user.id);
    }

    const plainKey = appDb.secretBox.decrypt(apiKeyEnc);
    const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(baseUrl) || baseUrl.startsWith('mock://');
    const status =
      authType === 'subscription'
        ? plainKey || subscriptionAccount
          ? '已授权'
          : '待登录'
        : plainKey || isLocal
          ? '已配置'
          : '待填密钥';

    const modelMetaJson =
      body.modelMeta !== undefined
        ? JSON.stringify(body.modelMeta && typeof body.modelMeta === 'object' ? body.modelMeta : {})
        : existing.model_meta_json || '{}';
    appDb.db
      .prepare(
        `UPDATE model_providers
         SET name = ?, base_url = ?, api_key_enc = ?, models_json = ?, model_meta_json = ?, is_default = ?, status = ?, auth_type = ?, category = ?, preset_id = ?, subscription_account = ?
         WHERE id = ?`
      )
      .run(
        name,
        baseUrl,
        apiKeyEnc,
        modelsJson,
        modelMetaJson,
        isDefault,
        status,
        authType,
        category,
        presetId,
        subscriptionAccount,
        existing.id
      );

    const updated = appDb.db.prepare('SELECT * FROM model_providers WHERE id = ?').get(existing.id) as unknown as ProviderRow;
    res.json({ provider: toProviderDTO(appDb, updated) });
  });

  router.delete('/providers/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const info = appDb.db
      .prepare('DELETE FROM model_providers WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .run(req.params.id, user.tenantId, user.id);
    if (!info.changes) {
      res.status(404).json({ error: '未找到该模型服务商' });
      return;
    }
    res.json({ ok: true });
  });

  router.post('/providers/:id/test', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const row = appDb.db
      .prepare('SELECT * FROM model_providers WHERE id = ? AND tenant_id = ? AND user_id = ?')
      .get(req.params.id, user.tenantId, user.id) as ProviderRow | undefined;

    if (!row) {
      res.status(404).json({ error: '未找到该模型服务商' });
      return;
    }

    const started = Date.now();
    const baseUrl = row.base_url.replace(/\/+$/, '');
    const apiKey = appDb.secretBox.decrypt(row.api_key_enc);

    if (baseUrl.startsWith('mock://')) {
      appDb.db.prepare('UPDATE model_providers SET status = ? WHERE id = ?').run('已连接', row.id);
      res.json({ ok: true, latencyMs: Date.now() - started, message: '本地模拟测试服务连通正常' });
      return;
    }

    if (row.auth_type === 'subscription' && !apiKey) {
      res.json({
        ok: false,
        latencyMs: Date.now() - started,
        message: '请先在订阅配置中粘贴或完成账号授权凭证后再检测连接'
      });
      return;
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const probeUrl = row.category === 'classifier' ? baseUrl : `${baseUrl}/models`;
      const resp = await fetch(probeUrl, {
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
        signal: controller.signal
      });
      clearTimeout(timer);
      const latencyMs = Date.now() - started;

      if (resp.ok || (row.category === 'classifier' && resp.status < 500 && resp.status !== 401 && resp.status !== 403)) {
        appDb.db.prepare('UPDATE model_providers SET status = ? WHERE id = ?').run('已连接', row.id);
        res.json({ ok: true, latencyMs, message: `连接成功（HTTP ${resp.status}，耗时 ${latencyMs}ms）` });
      } else {
        appDb.db.prepare('UPDATE model_providers SET status = ? WHERE id = ?').run('连接异常', row.id);
        res.json({
          ok: false,
          latencyMs,
          message: `接口返回 HTTP ${resp.status}，请检查密钥或地址是否正确`
        });
      }
    } catch (err) {
      const latencyMs = Date.now() - started;
      appDb.db.prepare('UPDATE model_providers SET status = ? WHERE id = ?').run('未连通', row.id);
      res.json({
        ok: false,
        latencyMs,
        message: `无法连接到 ${baseUrl}（${err instanceof Error ? err.message : '网络异常'}）`
      });
    }
  });

  // Storage management endpoints (Admin-only; path change restricted to desktop mode + allow-listed directories)
  router.get('/system/storage', requireAdmin, (_req: AuthedRequest, res) => {
    res.json({ storage: getStorageInfo(appDb) });
  });

  router.patch('/system/storage/path', requireAdmin, (req: AuthedRequest, res) => {
    if (process.env.TELO_RUNTIME_TARGET !== 'desktop') {
      res.status(403).json({
        error: '仅桌面端本机模式支持修改数据保存路径，服务端部署请通过环境变量 TEACHCUB_DATA_DIR 配置'
      });
      return;
    }
    const body = (req.body || {}) as Partial<UpdateStoragePathRequest>;
    const checked = validateStorageTargetDir(body.dataDir || '', {
      repoRoot: appDb.repoRoot,
      dataDir: appDb.dataDir
    });
    if (!checked.ok) {
      res.status(400).json({ error: checked.error });
      return;
    }
    const resolved = checked.resolved;
    try {
      fs.mkdirSync(resolved, { recursive: true });
      const probeFile = path.join(resolved, `.teachcub_write_check_${Date.now()}`);
      fs.writeFileSync(probeFile, 'ok');
      fs.unlinkSync(probeFile);
    } catch (err) {
      console.error(
        '[Telo Storage] Failed to verify target data directory:',
        err instanceof Error ? (err as NodeJS.ErrnoException).code || err.name : 'unknown'
      );
      res.status(400).json({
        error: '目标路径不可写或无法创建，请检查目录权限后重试'
      });
      return;
    }

    try {
      const cfgPath = resolveStorageConfigPath(appDb.repoRoot);
      fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
      fs.writeFileSync(
        cfgPath,
        JSON.stringify(
          {
            dataDir: resolved,
            initializedFromExisting: true,
            updatedAt: new Date().toISOString()
          },
          null,
          2
        ),
        'utf8'
      );
    } catch (err) {
      console.error(
        '[Telo Storage] Failed to persist storage-path config:',
        err instanceof Error ? (err as NodeJS.ErrnoException).code || err.name : 'unknown'
      );
      res.status(500).json({ error: '保存存储路径配置失败，请检查应用配置目录权限' });
      return;
    }
    res.json({ storage: getStorageInfo(appDb) });
  });

  router.post('/system/storage/clear-cache', requireAdmin, (_req: AuthedRequest, res) => {
    const before = measureDirectory(appDb.cacheDir).bytes;
    if (fs.existsSync(appDb.cacheDir)) {
      for (const entry of fs.readdirSync(appDb.cacheDir)) {
        try {
          fs.rmSync(path.join(appDb.cacheDir, entry), { recursive: true, force: true });
        } catch {
          // ignore locked entry
        }
      }
    }
    const after = measureDirectory(appDb.cacheDir).bytes;
    const payload: ClearCacheResponse = {
      ok: true,
      freedBytes: Math.max(0, before - after),
      storage: getStorageInfo(appDb)
    };
    res.json(payload);
  });

  return router;
}
