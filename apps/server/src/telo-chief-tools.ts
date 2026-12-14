import type { AgentTool } from '@earendil-works/pi-agent-core';
import {
  synthesizeBotAvatarFromText,
  type AgentRunDTO,
  type BotAvatarStyle,
  type BotDTO,
  type ScheduleConfigDTO,
  type UserDTO,
  type WorkspaceUpdateScope
} from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import { newId } from './crypto.js';
import { ensureTenantDefaultBots, getBotByIdOrSlug, listBotsForUser, listBotTeamsForUser } from './bots.js';
import { listAccessibleKbIdsForUser } from './kb.js';
import { getUserSettings } from './settings.js';
import {
  computeNextRunHint,
  computeNextRunHintFromConfig,
  describeSchedule,
  formatScheduleLabel,
  isValidFiveFieldCron,
  normalizeScheduleConfig,
  resolveTaskScheduleConfig,
  scheduleConfigToCronExpr
} from './scheduled.js';
import { makeSummary, makeWikiSlug, saveWikiRevision, stripMarkdownToPlain } from './library.js';
import type { HarnessGuard } from './harness.js';

export const TELO_CHIEF_TOOL_NAMES = [
  'list_workspace_resources',
  'create_or_update_bot',
  'create_team_group',
  'manage_scheduled_task',
  'search_personal_memory',
  'save_personal_memory'
] as const;

export type TeloChiefToolName = (typeof TELO_CHIEF_TOOL_NAMES)[number];

export interface BuildTeloChiefToolsOptions {
  appDb: AppDatabase;
  user: UserDTO;
  sessionId: string;
  sourceType: AgentRunDTO['sourceType'];
  sourceTitle: string;
  defaultProjectId?: string | null;
  emit: (event: string, data: unknown) => void;
  guard: HarnessGuard;
  allowTool: (toolName: TeloChiefToolName) => boolean;
  activeBot?: BotDTO | null;
}

function parseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((x) => String(x)).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function sanitizePlainLine(raw: string, maxLen = 160): string {
  const plain = stripMarkdownToPlain(String(raw || ''))
    .replace(/^[-*•\d.)、]+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return '';
  return plain.length > maxLen ? `${plain.slice(0, maxLen - 1)}…` : plain;
}

function filterAccessibleKbIds(appDb: AppDatabase, user: UserDTO, requested?: string[]): string[] {
  if (!Array.isArray(requested) || requested.length === 0) return [];
  const accessibleIds = listAccessibleKbIdsForUser(appDb, user.tenantId, user.id);
  if (accessibleIds.length === 0) return [];
  const accessibleSet = new Set(accessibleIds);

  const kbRows = appDb.db
    .prepare(
      `SELECT id, name FROM knowledge_bases
       WHERE tenant_id = ? AND id IN (${accessibleIds.map(() => '?').join(', ')})`
    )
    .all(user.tenantId, ...accessibleIds) as unknown as Array<{ id: string; name: string }>;

  const resolved: string[] = [];
  for (const raw of requested) {
    const token = String(raw || '').trim();
    if (!token) continue;
    if (accessibleSet.has(token)) {
      if (!resolved.includes(token)) resolved.push(token);
      continue;
    }
    const byName = kbRows.find((k) => k.name.toLowerCase() === token.toLowerCase() || k.name.includes(token));
    if (byName && !resolved.includes(byName.id)) {
      resolved.push(byName.id);
    }
  }
  return resolved;
}

function resolveUserProjectId(appDb: AppDatabase, user: UserDTO, rawProject?: string | null): string | null {
  const token = String(rawProject || '').trim();
  if (!token) return null;
  const row = appDb.db
    .prepare(
      `SELECT id FROM projects
       WHERE tenant_id = ? AND user_id = ? AND (id = ? OR LOWER(name) = LOWER(?))
       LIMIT 1`
    )
    .get(user.tenantId, user.id, token, token) as { id: string } | undefined;
  return row?.id ?? null;
}

export function ensureBotDmChannel(
  appDb: AppDatabase,
  user: UserDTO,
  bot: BotDTO,
  projectId?: string | null
): { channelId: string; channelName: string; created: boolean } {
  const existing = appDb.db
    .prepare(
      `SELECT id, name, project_id FROM chat_channels
       WHERE tenant_id = ? AND user_id = ? AND kind = 'dm' AND member_bot_ids_json = ?
       LIMIT 1`
    )
    .get(user.tenantId, user.id, JSON.stringify([bot.id])) as
    | { id: string; name: string; project_id: string | null }
    | undefined;

  const now = new Date().toISOString();
  if (existing) {
    const nextProjectId = existing.project_id || projectId || bot.defaultProjectId || null;
    if (existing.name !== bot.name || nextProjectId !== existing.project_id) {
      appDb.db
        .prepare(
          `UPDATE chat_channels
           SET name = ?, description = ?, avatar_style = ?, avatar_text = ?, project_id = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          bot.name,
          bot.shortTitle || bot.duty.slice(0, 42),
          bot.avatarStyle,
          bot.avatarText,
          nextProjectId,
          now,
          existing.id
        );
    }
    return { channelId: existing.id, channelName: bot.name, created: false };
  }

  const channelId = newId('chn');
  appDb.db
    .prepare(
      `INSERT INTO chat_channels (
        id, tenant_id, user_id, kind, name, description, avatar_style, avatar_text,
        member_bot_ids_json, project_id, kb_ids_json, group_summary,
        last_message_preview, last_message_at, created_at, updated_at
      ) VALUES (?, ?, ?, 'dm', ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)`
    )
    .run(
      channelId,
      user.tenantId,
      user.id,
      bot.name,
      bot.shortTitle || bot.duty.slice(0, 42),
      bot.avatarStyle,
      bot.avatarText,
      JSON.stringify([bot.id]),
      projectId || bot.defaultProjectId || null,
      JSON.stringify(bot.kbIds || []),
      `已开始与 ${bot.name} 对话`,
      now,
      now,
      now
    );

  return { channelId, channelName: bot.name, created: true };
}

function emitWorkspaceUpdated(
  emit: (event: string, data: unknown) => void,
  scopes: WorkspaceUpdateScope[],
  extra?: Record<string, unknown>
): void {
  emit('workspace_updated', { scopes, ...(extra || {}) });
}

export function buildTeloChiefTools(opts: BuildTeloChiefToolsOptions): AgentTool<any>[] {
  const { appDb, user, sessionId, sourceType, sourceTitle, defaultProjectId = null, emit, guard, allowTool, activeBot } = opts;
  const tools: AgentTool<any>[] = [];

  // 1. list_workspace_resources
  if (allowTool('list_workspace_resources')) {
    tools.push({
      name: 'list_workspace_resources',
      label: '查看空间资源概览',
      description:
        '只读查看当前 Telo 空间的全部助手（含已安装/未安装、名称、slug、职责）、4 个专家团模板、项目列表、知识库列表、定时任务与消息群聊。',
      parameters: {
        type: 'object',
        properties: {
          scope: {
            type: 'string',
            enum: ['all', 'bots', 'teams', 'projects', 'kbs', 'scheduled', 'channels'],
            description: '可选：只查看某一类资源，默认 all 返回完整概览'
          }
        },
        additionalProperties: false
      },
      execute: async (_id, params: { scope?: string }) => {
        const scope = String(params?.scope || 'all').trim();
        const include = (key: string) => scope === 'all' || scope === key;
        const sections: string[] = [];
        const details: Record<string, unknown> = { scope };

        if (include('bots')) {
          const allBots = listBotsForUser(appDb, user);
          details.bots = allBots.map((b) => ({
            id: b.id,
            slug: b.slug,
            name: b.name,
            shortTitle: b.shortTitle,
            roleType: b.roleType,
            installed: b.installed,
            enabled: b.enabled,
            duty: b.duty
          }));
          const installed = allBots.filter((b) => b.installed);
          const uninstalled = allBots.filter((b) => !b.installed);
          sections.push(
            `### 空间助手（共 ${allBots.length} 位：已安装 ${installed.length} 位，未安装 ${uninstalled.length} 位）\n` +
              allBots
                .map(
                  (b) =>
                    `- ${b.name}（slug: \`${b.slug}\`，${b.installed ? (b.enabled ? '已安装·启用' : '已安装·停用') : '未安装'}，${b.shortTitle || '专职助手'}）：${b.duty.slice(0, 60)}`
                )
                .join('\n')
          );
        }

        if (include('teams')) {
          const teams = listBotTeamsForUser(appDb, user);
          details.teams = teams.map((t) => ({
            slug: t.slug,
            name: t.name,
            category: t.category,
            installedCount: t.installedCount,
            totalMembers: t.members.length,
            members: t.members.map((m) => ({ name: m.name, slug: m.botSlug, installed: m.installed }))
          }));
          sections.push(
            `### 专家团模板（共 ${teams.length} 个）\n` +
              teams
                .map(
                  (t) =>
                    `- ${t.name}（slug: \`${t.slug}\`，已装 ${t.installedCount}/${t.members.length}）：${t.summary}｜成员：${t.members.map((m) => `${m.name}${m.installed ? '' : '(未装)'}`).join('、')}`
                )
                .join('\n')
          );
        }

        if (include('projects')) {
          const projects = appDb.db
            .prepare(
              `SELECT p.id, p.name, p.description, p.created_at,
                      (SELECT COUNT(*) FROM project_files f WHERE f.project_id = p.id) AS file_count
               FROM projects p
               WHERE p.tenant_id = ? AND p.user_id = ?
               ORDER BY p.created_at DESC
               LIMIT 30`
            )
            .all(user.tenantId, user.id) as unknown as Array<{
            id: string;
            name: string;
            description: string;
            created_at: string;
            file_count: number;
          }>;
          details.projects = projects;
          sections.push(
            `### 项目工作区（共 ${projects.length} 个）\n` +
              (projects.length > 0
                ? projects
                    .map(
                      (p) =>
                        `- ${p.name}（id: \`${p.id}\`，${p.file_count} 个文件）${p.description ? `：${p.description.slice(0, 60)}` : ''}`
                    )
                    .join('\n')
                : '（暂无项目）')
          );
        }

        if (include('kbs')) {
          const kbIds = listAccessibleKbIdsForUser(appDb, user.tenantId, user.id);
          const kbs =
            kbIds.length > 0
              ? (appDb.db
                  .prepare(
                    `SELECT kb.id, kb.name, kb.description, kb.scope,
                            (SELECT COUNT(*) FROM kb_files f WHERE f.kb_id = kb.id) AS file_count
                     FROM knowledge_bases kb
                     WHERE kb.tenant_id = ? AND kb.id IN (${kbIds.map(() => '?').join(', ')})
                     ORDER BY kb.updated_at DESC`
                  )
                  .all(user.tenantId, ...kbIds) as unknown as Array<{
                  id: string;
                  name: string;
                  description: string;
                  scope: string;
                  file_count: number;
                }>)
              : [];
          details.knowledgeBases = kbs;
          sections.push(
            `### 可用知识库（共 ${kbs.length} 个）\n` +
              (kbs.length > 0
                ? kbs
                    .map(
                      (k) =>
                        `- ${k.name}（id: \`${k.id}\`，${k.scope === 'shared' ? '空间共享' : '个人库'}，${k.file_count} 份资料）${k.description ? `：${k.description.slice(0, 60)}` : ''}`
                    )
                    .join('\n')
                : '（暂无可用知识库）')
          );
        }

        if (include('scheduled')) {
          const tasks = appDb.db
            .prepare(
              `SELECT id, name, cron_expr, schedule_label, enabled, last_status, last_run_at
               FROM scheduled_tasks
               WHERE tenant_id = ? AND user_id = ?
               ORDER BY updated_at DESC
               LIMIT 30`
            )
            .all(user.tenantId, user.id) as unknown as Array<{
            id: string;
            name: string;
            cron_expr: string;
            schedule_label: string;
            enabled: number;
            last_status: string;
            last_run_at: string | null;
          }>;
          details.scheduledTasks = tasks;
          sections.push(
            `### 定时任务（共 ${tasks.length} 条）\n` +
              (tasks.length > 0
                ? tasks
                    .map(
                      (t) =>
                        `- ${t.name}（id: \`${t.id}\`，${describeSchedule(t.cron_expr, t.schedule_label)}，cron: \`${t.cron_expr}\`，${t.enabled ? '已启用' : '已暂停'}，上次状态：${t.last_status}）`
                    )
                    .join('\n')
                : '（暂无定时任务）')
          );
        }

        if (include('channels')) {
          const channels = appDb.db
            .prepare(
              `SELECT id, kind, name, description, member_bot_ids_json, project_id, updated_at
               FROM chat_channels
               WHERE tenant_id = ? AND user_id = ?
               ORDER BY pinned DESC, last_message_at DESC
               LIMIT 30`
            )
            .all(user.tenantId, user.id) as unknown as Array<{
            id: string;
            kind: string;
            name: string;
            description: string;
            member_bot_ids_json: string;
            project_id: string | null;
            updated_at: string;
          }>;
          const allBots = listBotsForUser(appDb, user);
          const botNameById = new Map(allBots.map((b) => [b.id, b.name]));
          details.channels = channels.map((c) => {
            const mIds = parseJsonArray(c.member_bot_ids_json);
            return {
              id: c.id,
              kind: c.kind,
              name: c.name,
              description: c.description,
              memberBotIds: mIds,
              memberNames: mIds.map((id) => botNameById.get(id) || id),
              projectId: c.project_id
            };
          });
          sections.push(
            `### 消息对话与群聊（共 ${channels.length} 个）\n` +
              (channels.length > 0
                ? channels
                    .map((c) => {
                      const mNames = parseJsonArray(c.member_bot_ids_json)
                        .map((id) => botNameById.get(id) || id)
                        .join('、');
                      return `- [${c.kind === 'group' ? '群聊' : '私聊'}] ${c.name}（id: \`${c.id}\`，成员：${mNames || '无'}）`;
                    })
                    .join('\n')
                : '（暂无消息对话）')
          );
        }

        return {
          content: [{ type: 'text', text: guard.truncateToolText(sections.join('\n\n')) }],
          details
        };
      }
    });
  }

  // 2. create_or_update_bot
  if (allowTool('create_or_update_bot')) {
    tools.push({
      name: 'create_or_update_bot',
      label: '新建或更新专职助手',
      description:
        '根据用户需求创建新的专职助手（自动匹配小猩猩形象、启用并建立私聊入口），或按 updateExistingSlug 更新已有助手的职责、知识库、技能、模型或工具配置。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '助手名称（建议 2-12 字，如「英语论文润色」）' },
          shortTitle: { type: 'string', description: '简短岗位头衔（2-8 字，如「英文润色」）' },
          duty: { type: 'string', description: '核心职责说明与输出边界' },
          requiredPremises: { type: 'string', description: '可选：开工必查的关键前提（缺了会跑偏才问，备忘已有就不问）' },
          doneMeans: { type: 'string', description: '可选：完工验收定义（做到什么才准交差）' },
          backgroundNotes: { type: 'string', description: '可选：工作铁律、红线或风格偏好' },
          workflowHint: { type: 'string', description: '可选：推荐执行步骤提示' },
          kbIds: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：绑定的知识库 ID（或知识库名称）列表'
          },
          skillIds: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：绑定的技能 ID 列表'
          },
          model: { type: 'string', description: '可选：指定模型 ID，留空则跟随空间默认模型' },
          toolIds: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：限定启用的工具 ID 列表；不传则新助手默认开放常用读写与检索能力'
          },
          updateExistingSlug: {
            type: 'string',
            description: '可选：更新已有助手时填写该助手的 slug（也支持 ID 或精确中文名）'
          }
        },
        required: ['name'],
        additionalProperties: false
      },
      execute: async (
        _id,
        params: {
          name: string;
          shortTitle?: string;
          duty?: string;
          requiredPremises?: string;
          doneMeans?: string;
          backgroundNotes?: string;
          workflowHint?: string;
          kbIds?: string[];
          skillIds?: string[];
          model?: string;
          toolIds?: string[];
          updateExistingSlug?: string;
        }
      ) => {
        ensureTenantDefaultBots(appDb, user.tenantId);
        const now = new Date().toISOString();
        const targetSlugOrKey = String(params.updateExistingSlug || '').trim();

        // Update existing Bot branch
        if (targetSlugOrKey) {
          const allBots = listBotsForUser(appDb, user);
          const existing =
            getBotByIdOrSlug(appDb, user.tenantId, targetSlugOrKey) ||
            allBots.find((b) => b.name === targetSlugOrKey || b.slug.toLowerCase() === targetSlugOrKey.toLowerCase());
          if (!existing) {
            return {
              content: [
                {
                  type: 'text',
                  text: `未找到标识为「${targetSlugOrKey}」的已有助手。当前空间助手：${allBots.map((b) => `${b.name}(${b.slug})`).join('、')}`
                }
              ],
              details: { ok: false },
              isError: true
            };
          }

          const nextName =
            params.name !== undefined && String(params.name).trim()
              ? String(params.name).trim().slice(0, 24)
              : existing.name;
          const nextShort =
            params.shortTitle !== undefined ? String(params.shortTitle).trim().slice(0, 16) : existing.shortTitle;
          const nextDuty =
            params.duty !== undefined && String(params.duty).trim()
              ? String(params.duty).trim().slice(0, 2000)
              : existing.duty;
          const nextPremises =
            params.requiredPremises !== undefined
              ? String(params.requiredPremises).trim().slice(0, 1000)
              : existing.requiredPremises || '';
          const nextDoneMeans =
            params.doneMeans !== undefined
              ? String(params.doneMeans).trim().slice(0, 1000)
              : existing.doneMeans || '';
          const nextBg =
            params.backgroundNotes !== undefined
              ? String(params.backgroundNotes).trim().slice(0, 2000)
              : existing.backgroundNotes;
          const nextWorkflow =
            params.workflowHint !== undefined
              ? String(params.workflowHint).trim().slice(0, 1000)
              : existing.workflowHint;
          const nextModel = params.model !== undefined ? String(params.model).trim() : existing.model;
          const nextSkills =
            Array.isArray(params.skillIds)
              ? Array.from(new Set(params.skillIds.map((s) => String(s).trim()).filter(Boolean)))
              : existing.skillIds;
          const nextKbs =
            Array.isArray(params.kbIds)
              ? filterAccessibleKbIds(appDb, user, params.kbIds)
              : existing.kbIds;
          const nextToolIds =
            Array.isArray(params.toolIds)
              ? Array.from(new Set(params.toolIds.map((t) => String(t).trim()).filter(Boolean)))
              : existing.toolIds;
          const nextToolMode = Array.isArray(params.toolIds)
            ? nextToolIds.length > 0
              ? 'selected'
              : 'all'
            : existing.toolMode;

          appDb.db
            .prepare(
              `UPDATE bots
               SET name = ?, short_title = ?, duty = ?, required_premises = ?, done_means = ?, background_notes = ?, workflow_hint = ?,
                   model = ?, skill_ids_json = ?, kb_ids_json = ?, tool_mode = ?, tool_ids_json = ?,
                   installed = 1, enabled = 1, updated_at = ?
               WHERE id = ? AND tenant_id = ?`
            )
            .run(
              nextName,
              nextShort,
              nextDuty,
              nextPremises,
              nextDoneMeans,
              nextBg,
              nextWorkflow,
              nextModel,
              JSON.stringify(nextSkills),
              JSON.stringify(nextKbs),
              nextToolMode,
              JSON.stringify(nextToolIds),
              now,
              existing.id,
              user.tenantId
            );

          const updated = getBotByIdOrSlug(appDb, user.tenantId, existing.id)!;
          const dm = ensureBotDmChannel(appDb, user, updated, defaultProjectId);
          emitWorkspaceUpdated(emit, ['bots', 'channels'], {
            action: 'bot_updated',
            botId: updated.id,
            botName: updated.name,
            channelId: dm.channelId
          });

          return {
            content: [
              {
                type: 'text',
                text: `已启用并更新助手「${updated.name}」（slug: \`${updated.slug}\`，ID: \`${updated.id}\`），私聊通道已就绪（通道 ID: \`${dm.channelId}\`）。\n- 岗位头衔：${updated.shortTitle}\n- 核心职责：${updated.duty}\n- 提示：该助手已实时加入当前轮次可委派名单，如需立即安排执行请直接调用 \`delegate_to_bot\`（targetBot: "${updated.slug}"）。`
              }
            ],
            details: { action: 'updated', bot: updated, dmChannelId: dm.channelId }
          };
        }

        // Create new Bot branch
        const name = String(params.name || '').trim().slice(0, 24);
        const duty = String(params.duty || '').trim().slice(0, 2000);
        if (!name || !duty) {
          return {
            content: [{ type: 'text', text: '新建助手至少需要提供名称（name）和核心职责说明（duty）。' }],
            details: { ok: false },
            isError: true
          };
        }

        const shortTitle = String(params.shortTitle || '专职助手').trim().slice(0, 16) || '专职助手';
        const requiredPremises = String(params.requiredPremises || '任务目标、口径与参考资料（备忘或项目已有则不重复问）。')
          .trim()
          .slice(0, 1000);
        const doneMeans = String(params.doneMeans || '核心数据与规范已核对无误，涉及文件交付时已落盘并给出简明结论。')
          .trim()
          .slice(0, 1000);
        const backgroundNotes = String(params.backgroundNotes || '').trim().slice(0, 2000);
        const workflowHint = String(params.workflowHint || '').trim().slice(0, 1000);
        const model = String(params.model || '').trim();
        const skillIds = Array.isArray(params.skillIds)
          ? Array.from(new Set(params.skillIds.map((s) => String(s).trim()).filter(Boolean)))
          : [];
        const kbIds = filterAccessibleKbIds(appDb, user, params.kbIds);
        const explicitTools = Array.isArray(params.toolIds)
          ? Array.from(new Set(params.toolIds.map((t) => String(t).trim()).filter(Boolean)))
          : [];
        const toolMode: 'all' | 'selected' = explicitTools.length > 0 ? 'selected' : 'all';

        const synthesizedAvatar = synthesizeBotAvatarFromText(`${name} ${shortTitle} ${duty}`);
        const botId = newId('bot');
        const slug = `custom-${botId.slice(-8)}`;
        const avatarText = name.slice(0, 1) || '助';

        appDb.db
          .prepare(
            `INSERT INTO bots (
              id, tenant_id, slug, name, short_title, avatar_style, avatar_text, avatar_config_json,
              role_type, duty, required_premises, done_means, background_notes, workflow_hint, model, thinking_level,
              credit_source, visibility, default_project_id, allowed_delegate_ids_json,
              skill_ids_json, tool_mode, tool_ids_json, kb_ids_json, validator_name,
              role_asset_slug, max_turns, enabled, installed, is_builtin, created_by,
              created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'specialist', ?, ?, ?, ?, ?, ?, 'default', 'auto', 'all', NULL, '[]', ?, ?, ?, ?, NULL, NULL, 18, 1, 1, 0, ?, ?, ?)`
          )
          .run(
            botId,
            user.tenantId,
            slug,
            name,
            shortTitle,
            synthesizedAvatar.avatarStyle,
            avatarText,
            JSON.stringify(synthesizedAvatar.avatarConfig),
            duty,
            requiredPremises,
            doneMeans,
            backgroundNotes,
            workflowHint,
            model,
            JSON.stringify(skillIds),
            toolMode,
            JSON.stringify(explicitTools),
            JSON.stringify(kbIds),
            user.id,
            now,
            now
          );

        const created = getBotByIdOrSlug(appDb, user.tenantId, botId)!;
        const dm = ensureBotDmChannel(appDb, user, created, defaultProjectId);
        emitWorkspaceUpdated(emit, ['bots', 'channels'], {
          action: 'bot_created',
          botId: created.id,
          botName: created.name,
          channelId: dm.channelId
        });

        return {
          content: [
            {
              type: 'text',
              text:
                `已新建并启用专职助手「${created.name}」（slug: \`${created.slug}\`，ID: \`${created.id}\`），已自动生成专属小猩猩形象并创建私聊入口（通道 ID: \`${dm.channelId}\`）。\n` +
                `- 岗位头衔：${created.shortTitle}\n` +
                `- 核心职责：${created.duty}\n` +
                `- 形象配色：${created.avatarStyle}（造型 ${synthesizedAvatar.avatarConfig.shape}/${synthesizedAvatar.avatarConfig.prop}）\n` +
                `- 提示：该助手已实时加入当前轮次可委派名单，如需立即派活请直接调用 \`delegate_to_bot\`（targetBot: "${created.slug}"）。`
            }
          ],
          details: { action: 'created', bot: created, dmChannelId: dm.channelId }
        };
      }
    });
  }

  // 3. create_team_group
  if (allowTool('create_team_group')) {
    tools.push({
      name: 'create_team_group',
      label: '创建多助手协作群',
      description:
        '根据协作目标一键创建多 Bot 工作群/专家团（支持传入内置专家团 teamSlug 或成员中文名/slug/ID，未安装的内置专家会自动启用），写入消息频道并实时通知前端刷新。建群后应紧接着调用 delegate_to_bot（传入该群 channelId）让群内专家按序执行任务。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '工作群名称（建议 2-24 字，如「人才培养方案专家团」）' },
          description: { type: 'string', description: '可选：群聊目标与协作分工说明' },
          teamSlug: {
            type: 'string',
            description:
              '可选：内置专家团模板 slug（teaching-team / research-team / office-dept / student-dept / deep-report-team / brand-campaign-team / product-dev-team / commerce-compliance-team），传入后自动拉入该团全部专家'
          },
          memberBotIdsOrSlugs: {
            type: 'array',
            items: { type: 'string' },
            description: '成员助手列表（支持中文名、slug 或 ID，如 ["teaching-expert", "slide-designer", "reviewer"]；未安装的内置专家会自动启用）'
          },
          projectId: { type: 'string', description: '可选：绑定项目工作区 ID 或项目名称；留空则自动继承当前任务项目工作区' },
          kbIds: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：群共享知识库 ID 或名称列表'
          }
        },
        required: ['name'],
        additionalProperties: false
      },
      execute: async (
        _id,
        params: {
          name: string;
          description?: string;
          teamSlug?: string;
          memberBotIdsOrSlugs?: string[];
          projectId?: string;
          kbIds?: string[];
        }
      ) => {
        ensureTenantDefaultBots(appDb, user.tenantId);
        const groupName = String(params.name || '').trim().slice(0, 40);
        const rawMembers: string[] = Array.isArray(params.memberBotIdsOrSlugs)
          ? params.memberBotIdsOrSlugs.map((x) => String(x || '').trim()).filter(Boolean)
          : [];

        if (params.teamSlug && String(params.teamSlug).trim()) {
          const teamKey = String(params.teamSlug).trim().toLowerCase();
          const teams = listBotTeamsForUser(appDb, user);
          const matchedTeam = teams.find(
            (t) => t.slug.toLowerCase() === teamKey || t.name.toLowerCase() === teamKey || t.name.includes(params.teamSlug!)
          );
          if (matchedTeam) {
            for (const m of matchedTeam.members) {
              if (!rawMembers.includes(m.botSlug)) rawMembers.push(m.botSlug);
            }
          }
        }

        if (!groupName) {
          return {
            content: [{ type: 'text', text: '请填写要创建的群聊名称（name）。' }],
            details: { ok: false },
            isError: true
          };
        }
        if (rawMembers.length === 0) {
          return {
            content: [{ type: 'text', text: '请至少指定 1 位助手加入工作群（memberBotIdsOrSlugs 或 teamSlug）。' }],
            details: { ok: false },
            isError: true
          };
        }

        const allBots = listBotsForUser(appDb, user);
        const installedBots = allBots.filter((b) => b.installed && b.enabled);
        const matched: BotDTO[] = [];
        const autoInstalled: string[] = [];
        const unmatched: string[] = [];
        const now = new Date().toISOString();

        const findBot = (token: string, pool: BotDTO[]): BotDTO | undefined => {
          const low = token.toLowerCase();
          return (
            pool.find((b) => b.id === token || b.slug.toLowerCase() === low || b.name.toLowerCase() === low) ||
            pool.find((b) => b.name.includes(token) || token.includes(b.name))
          );
        };

        for (const token of rawMembers) {
          let hit = findBot(token, installedBots);
          if (!hit) {
            const uninstalledHit = findBot(token, allBots);
            if (uninstalledHit) {
              appDb.db
                .prepare('UPDATE bots SET installed = 1, enabled = 1, updated_at = ? WHERE id = ? AND tenant_id = ?')
                .run(now, uninstalledHit.id, user.tenantId);
              hit = getBotByIdOrSlug(appDb, user.tenantId, uninstalledHit.id) || {
                ...uninstalledHit,
                installed: true,
                enabled: true
              };
              autoInstalled.push(hit.name);
            }
          }
          if (hit) {
            if (!matched.some((m) => m.id === hit!.id)) matched.push(hit);
          } else {
            unmatched.push(token);
          }
        }

        if (matched.length === 0) {
          return {
            content: [
              {
                type: 'text',
                text: `未能匹配到「${rawMembers.join('、')}」。\n当前空间可用助手：${allBots.map((b) => `${b.name}(${b.slug})`).join('、')}`
              }
            ],
            details: { ok: false, unmatched },
            isError: true
          };
        }

        // v0.11.6: Always include Telo Bot (coordinator) inside expert team groups so un-@mentioned
        // user replies in the group route cleanly to Telo Bot rather than a random specialist.
        const firstSpecialist = matched.find((b) => b.roleType !== 'coordinator') || matched[0]!;
        const coordinatorBot =
          installedBots.find((b) => b.roleType === 'coordinator') ||
          allBots.find((b) => b.slug === 'telo-bot' || b.roleType === 'coordinator');
        if (coordinatorBot && !matched.some((m) => m.id === coordinatorBot.id)) {
          matched.unshift(coordinatorBot);
        }

        const uniqueIds = matched.map((b) => b.id);
        const primary = firstSpecialist;
        const channelId = newId('chn');
        const memberNames = matched.map((b) => b.name).join('、');
        const groupStyle: BotAvatarStyle =
          primary.roleType === 'coordinator' || primary.avatarStyle === 'bot-blue' ? 'grad-sky' : primary.avatarStyle;
        const resolvedProjectId = resolveUserProjectId(appDb, user, params.projectId) || defaultProjectId || null;
        const resolvedKbIds = filterAccessibleKbIds(appDb, user, params.kbIds);
        const description = String(params.description || `${matched.length} 位助手协作群：${memberNames}`).slice(0, 120);

        appDb.db
          .prepare(
            `INSERT INTO chat_channels (
              id, tenant_id, user_id, kind, name, description, avatar_style, avatar_text,
              member_bot_ids_json, project_id, kb_ids_json, group_summary,
              last_message_preview, last_message_at, created_at, updated_at
            ) VALUES (?, ?, ?, 'group', ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)`
          )
          .run(
            channelId,
            user.tenantId,
            user.id,
            groupName,
            description,
            groupStyle,
            groupName.slice(0, 1),
            JSON.stringify(uniqueIds),
            resolvedProjectId,
            JSON.stringify(resolvedKbIds),
            `已拉入 ${memberNames}，准备协同执行`,
            now,
            now,
            now
          );

        appDb.db
          .prepare(
            `INSERT INTO channel_messages (
              id, tenant_id, user_id, channel_id, parent_message_id,
              sender_type, sender_name, sender_bot_id, sender_avatar_style, sender_avatar_text,
              content, created_at
            ) VALUES (?, ?, ?, ?, NULL, 'system', '系统', NULL, 'bot-blue', '群', ?, ?)`
          )
          .run(
            newId('cmsg'),
            user.tenantId,
            user.id,
            channelId,
            `专家协作群「${groupName}」已由空间总管建立，成员：${memberNames}。总管将在群内依次派发任务；你也可以随时进群 @ 指定专家继续补充或微调。`,
            now
          );

        emitWorkspaceUpdated(emit, autoInstalled.length > 0 ? ['bots', 'channels'] : ['channels'], {
          action: 'team_group_created',
          channelId,
          name: groupName
        });

        const memberLines = matched.map((m) => `- ${m.name}（slug: \`${m.slug}\`，${m.shortTitle}）`).join('\n');
        const autoNote =
          autoInstalled.length > 0 ? `\n\n已自动启用内置专家：${autoInstalled.join('、')}` : '';
        const unmatchedNote =
          unmatched.length > 0 ? `\n\n注：以下名称未在空间助手中匹配到，已跳过：${unmatched.join('、')}` : '';

        return {
          content: [
            {
              type: 'text',
              text: `已创建多助手协作群「${groupName}」（群 ID: \`${channelId}\`），共拉入 ${matched.length} 位成员：\n${memberLines}${autoNote}${unmatchedNote}\n\n下一步：如需立即执行任务，请调用 \`delegate_to_bot\` 并传入 \`channelId: "${channelId}"\` 依次向群内专家派发具体分工，待全部完成后由你统一向用户汇总交付。`
            }
          ],
          details: {
            channelId,
            name: groupName,
            description,
            projectId: resolvedProjectId,
            kbIds: resolvedKbIds,
            autoInstalled,
            members: matched.map((m) => ({ id: m.id, slug: m.slug, name: m.name, shortTitle: m.shortTitle })),
            unmatched
          }
        };
      }
    });
  }

  // 4. manage_scheduled_task
  if (allowTool('manage_scheduled_task')) {
    tools.push({
      name: 'manage_scheduled_task',
      label: '管理空间定时任务',
      description:
        '在对话中直接查看（list）、新建（create）、启停（toggle）或删除（delete）当前用户的定时任务，支持结构化周期（间隔/单次/每天/仅工作日/每周/每双周/每月/每年及有效期）与 5 段 Cron 表达式，并实时通知前端刷新。',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'create', 'toggle', 'delete'],
            description: '操作类型：list / create / toggle / delete'
          },
          taskId: { type: 'string', description: 'toggle 或 delete 时的任务 ID（也可填任务名称模糊定位）' },
          name: { type: 'string', description: '任务名称（create 时必填；toggle/delete 时可作为名称定位）' },
          scheduleConfig: {
            type: 'object',
            description:
              '推荐：结构化周期配置（repeat: interval|once|daily|weekdays|weekly|biweekly|monthly|yearly；time: "HH:mm"；onceDate: "YYYY-MM-DD"；daysOfWeek: [1..7]；dayOfMonth: 1..31；monthOfYear: 1..12；intervalValue/intervalUnit；validFrom/validUntil: "YYYY-MM-DD"）'
          },
          cronExpr: {
            type: 'string',
            description: '可选兼容：标准 5 段 Cron 表达式（如 "30 8 * * 1-5"），未传 scheduleConfig 时使用'
          },
          scheduleLabel: { type: 'string', description: '可选：人类可读周期描述（如「每周一早上 9 点」）' },
          prompt: { type: 'string', description: '到点执行的具体指令说明，create 时必填' },
          projectId: { type: 'string', description: '可选：关联的项目 ID 或项目名称' },
          expertId: { type: 'string', description: '可选：指定执行的助手 slug 或 ID' },
          selectedKbIds: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：执行时检索的知识库 ID 列表'
          },
          model: { type: 'string', description: '可选：指定执行模型，留空跟随用户默认模型' },
          enabled: { type: 'boolean', description: 'create 时是否默认启用（默认 true）；toggle 时指定启停目标状态' }
        },
        required: ['action'],
        additionalProperties: false
      },
      execute: async (
        _id,
        params: {
          action: 'list' | 'create' | 'toggle' | 'delete';
          taskId?: string;
          name?: string;
          scheduleConfig?: Partial<ScheduleConfigDTO>;
          cronExpr?: string;
          scheduleLabel?: string;
          prompt?: string;
          projectId?: string;
          expertId?: string;
          selectedKbIds?: string[];
          model?: string;
          enabled?: boolean;
        }
      ) => {
        const action = params.action;
        const loadUserTasks = () =>
          appDb.db
            .prepare(
              `SELECT id, name, cron_expr, schedule_config_json, schedule_label, prompt, project_id, expert_id, model, enabled, last_status, last_run_at, created_at, updated_at
               FROM scheduled_tasks
               WHERE tenant_id = ? AND user_id = ?
               ORDER BY updated_at DESC`
            )
            .all(user.tenantId, user.id) as unknown as Array<{
            id: string;
            name: string;
            cron_expr: string;
            schedule_config_json?: string;
            schedule_label: string;
            prompt: string;
            project_id: string | null;
            expert_id: string | null;
            model: string;
            enabled: number;
            last_status: string;
            last_run_at: string | null;
            created_at: string;
            updated_at: string;
          }>;

        if (action === 'list') {
          const rows = loadUserTasks();
          const text =
            rows.length > 0
              ? `当前共有 ${rows.length} 条定时任务：\n` +
                rows
                  .map((r) => {
                    const { config, hasExplicitConfig } = resolveTaskScheduleConfig(r);
                    const label = hasExplicitConfig
                      ? formatScheduleLabel(config)
                      : describeSchedule(r.cron_expr, r.schedule_label, config);
                    const nextHint = hasExplicitConfig
                      ? computeNextRunHintFromConfig(config, Boolean(r.enabled))
                      : computeNextRunHint(r.cron_expr, Boolean(r.enabled));
                    return `- **${r.name}**（id: \`${r.id}\`，${label}，状态：${r.enabled ? '已启用' : '已暂停'}，下次预计：${nextHint}）`;
                  })
                  .join('\n')
              : '当前空间暂无定时任务。';
          return {
            content: [{ type: 'text', text }],
            details: { action: 'list', tasks: rows }
          };
        }

        if (action === 'create') {
          const name = String(params.name || '').trim().slice(0, 60);
          const prompt = String(params.prompt || '').trim();
          const hasConfig = Boolean(params.scheduleConfig && typeof params.scheduleConfig === 'object');
          let cronExpr = String(params.cronExpr || '').trim();
          let scheduleConfigJson = '';
          let normalizedConfig: ScheduleConfigDTO | null = null;

          if (!name || !prompt || (!hasConfig && !cronExpr)) {
            return {
              content: [{ type: 'text', text: '新建定时任务需要提供任务名称（name）、执行周期（scheduleConfig 或 cronExpr）和执行指令（prompt）。' }],
              details: { ok: false },
              isError: true
            };
          }
          if (hasConfig) {
            normalizedConfig = normalizeScheduleConfig(params.scheduleConfig);
            scheduleConfigJson = JSON.stringify(normalizedConfig);
            cronExpr = scheduleConfigToCronExpr(normalizedConfig);
          } else if (!isValidFiveFieldCron(cronExpr)) {
            return {
              content: [
                {
                  type: 'text',
                  text: `执行周期格式无效：请提供结构化 scheduleConfig 或标准 5 段 Cron 表达式（例如 "0 9 * * 1" 或 "30 8 * * 1-5"）。`
                }
              ],
              details: { ok: false },
              isError: true
            };
          }

          const settings = getUserSettings(appDb, user.id);
          const taskId = newId('stask');
          const now = new Date().toISOString();
          const enabled = params.enabled !== undefined ? (params.enabled ? 1 : 0) : 1;
          const scheduleLabel = normalizedConfig
            ? formatScheduleLabel(normalizedConfig)
            : describeSchedule(cronExpr, params.scheduleLabel);
          const resolvedProjectId = resolveUserProjectId(appDb, user, params.projectId);
          const resolvedKbIds = filterAccessibleKbIds(appDb, user, params.selectedKbIds);
          let resolvedExpertId: string | null = null;
          if (params.expertId && String(params.expertId).trim()) {
            const matchedBot = getBotByIdOrSlug(appDb, user.tenantId, String(params.expertId).trim());
            resolvedExpertId = matchedBot ? matchedBot.slug : String(params.expertId).trim();
          }

          appDb.db
            .prepare(
              `INSERT INTO scheduled_tasks
               (id, tenant_id, user_id, name, cron_expr, schedule_config_json, schedule_label, prompt, project_id, expert_id, selected_kb_ids_json, model, enabled, last_run_at, last_status, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'idle', ?, ?)`
            )
            .run(
              taskId,
              user.tenantId,
              user.id,
              name,
              cronExpr,
              scheduleConfigJson,
              scheduleLabel,
              prompt,
              resolvedProjectId,
              resolvedExpertId,
              JSON.stringify(resolvedKbIds),
              String(params.model || '').trim() || settings.defaultModel || 'deepseek-flash',
              enabled,
              now,
              now
            );

          emitWorkspaceUpdated(emit, ['scheduled'], { action: 'create', taskId, name });
          const nextHint = normalizedConfig
            ? computeNextRunHintFromConfig(normalizedConfig, Boolean(enabled))
            : computeNextRunHint(cronExpr, Boolean(enabled));
          return {
            content: [
              {
                type: 'text',
                text:
                  `已创建定时任务「${name}」（任务 ID: \`${taskId}\`）：\n` +
                  `- 执行周期：${scheduleLabel}\n` +
                  `- 当前状态：${enabled ? '已启用' : '已暂停'}（下次预计：${nextHint}）\n` +
                  `- 执行指令：${prompt.slice(0, 120)}${prompt.length > 120 ? '…' : ''}`
              }
            ],
            details: { action: 'create', taskId, name, cronExpr, scheduleConfig: normalizedConfig, scheduleLabel, enabled: Boolean(enabled), nextRunHint: nextHint }
          };
        }

        // toggle or delete
        const lookupKey = String(params.taskId || params.name || '').trim();
        if (!lookupKey) {
          return {
            content: [{ type: 'text', text: `${action === 'delete' ? '删除' : '启停'}定时任务时请提供 taskId 或任务名称（name）。` }],
            details: { ok: false },
            isError: true
          };
        }
        const rows = loadUserTasks();
        const target =
          rows.find((r) => r.id === lookupKey || r.name === lookupKey) ||
          rows.find((r) => r.name.includes(lookupKey));
        if (!target) {
          return {
            content: [
              {
                type: 'text',
                text: `未找到定时任务「${lookupKey}」。当前已有任务：${rows.length > 0 ? rows.map((r) => `${r.name}(${r.id})`).join('、') : '无'}`
              }
            ],
            details: { ok: false },
            isError: true
          };
        }

        if (action === 'toggle') {
          const nextEnabled = params.enabled !== undefined ? (params.enabled ? 1 : 0) : target.enabled ? 0 : 1;
          const now = new Date().toISOString();
          appDb.db
            .prepare('UPDATE scheduled_tasks SET enabled = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND user_id = ?')
            .run(nextEnabled, now, target.id, user.tenantId, user.id);
          emitWorkspaceUpdated(emit, ['scheduled'], { action: 'toggle', taskId: target.id, enabled: Boolean(nextEnabled) });
          return {
            content: [
              {
                type: 'text',
                text: `已将定时任务「${target.name}」（\`${target.id}\`）切换为「${nextEnabled ? '已启用' : '已暂停'}」状态。`
              }
            ],
            details: { action: 'toggle', taskId: target.id, name: target.name, enabled: Boolean(nextEnabled) }
          };
        }

        // delete
        appDb.db
          .prepare('DELETE FROM scheduled_task_runs WHERE task_id = ? AND tenant_id = ? AND user_id = ?')
          .run(target.id, user.tenantId, user.id);
        appDb.db
          .prepare('DELETE FROM scheduled_tasks WHERE id = ? AND tenant_id = ? AND user_id = ?')
          .run(target.id, user.tenantId, user.id);
        emitWorkspaceUpdated(emit, ['scheduled'], { action: 'delete', taskId: target.id, name: target.name });
        return {
          content: [{ type: 'text', text: `已删除定时任务「${target.name}」（\`${target.id}\`）。` }],
          details: { action: 'delete', taskId: target.id, name: target.name }
        };
      }
    });
  }

  // 5. search_personal_memory
  if (allowTool('search_personal_memory')) {
    tools.push({
      name: 'search_personal_memory',
      label: '查阅个人记忆',
      description:
        '按关键词检索或留空列出用户「知识库 → 记忆」中的个人记忆页完整内容与原话溯源，严格遵循个人记忆隐私开关。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '可选：检索关键词（多个词可用空格分隔）；留空则列出最近个人记忆页' },
          includeSources: { type: 'boolean', description: '是否附带原话溯源快照，默认 true' }
        },
        additionalProperties: false
      },
      execute: async (_id, params: { query?: string; includeSources?: boolean }) => {
        const settings = getUserSettings(appDb, user.id);
        if (!settings.memoryEnabled) {
          return {
            content: [{ type: 'text', text: '当前用户的「个人记忆」开关已关闭，按隐私规则未读取个人记忆库。如需查阅，请先在设置中开启个人记忆。' }],
            details: { memoryEnabled: false, pages: [] }
          };
        }

        const query = String(params?.query || '').trim();
        const includeSources = params?.includeSources !== false;

        const allPages = (
          activeBot && activeBot.roleType !== 'coordinator'
            ? appDb.db
                .prepare(
                  `SELECT id, slug, title, summary, content, tags_json, origin, bot_id, bot_name, created_at, updated_at
                   FROM wiki_pages
                   WHERE tenant_id = ? AND user_id = ? AND (bot_id IS NULL OR bot_id = '' OR bot_id = ?)
                   ORDER BY CASE WHEN bot_id = ? THEN 0 ELSE 1 END, updated_at DESC`
                )
                .all(user.tenantId, user.id, activeBot.id, activeBot.id)
            : appDb.db
                .prepare(
                  `SELECT id, slug, title, summary, content, tags_json, origin, bot_id, bot_name, created_at, updated_at
                   FROM wiki_pages
                   WHERE tenant_id = ? AND user_id = ?
                   ORDER BY updated_at DESC`
                )
                .all(user.tenantId, user.id)
        ) as unknown as Array<{
          id: string;
          slug: string;
          title: string;
          summary: string;
          content: string;
          tags_json: string;
          origin: string;
          bot_id?: string | null;
          bot_name?: string;
          created_at: string;
          updated_at: string;
        }>;

        const keywords = query
          .toLowerCase()
          .split(/[\s,，、]+/)
          .map((k) => k.trim())
          .filter(Boolean);

        let matched = allPages;
        if (keywords.length > 0) {
          const scored = allPages
            .map((p) => {
              const titleLow = p.title.toLowerCase();
              const tagsLow = p.tags_json.toLowerCase();
              const summaryLow = p.summary.toLowerCase();
              const contentLow = p.content.toLowerCase();
              let score = 0;
              for (const kw of keywords) {
                if (titleLow.includes(kw)) score += 5;
                if (tagsLow.includes(kw)) score += 3;
                if (summaryLow.includes(kw)) score += 2;
                if (contentLow.includes(kw)) score += 1;
              }
              return { page: p, score };
            })
            .filter((x) => x.score > 0)
            .sort((a, b) => b.score - a.score);
          matched = scored.map((x) => x.page);
        }

        const topPages = matched.slice(0, 12);
        const formattedBlocks: string[] = [];
        const detailPages: Array<Record<string, unknown>> = [];

        for (const p of topPages) {
          const tags = parseJsonArray(p.tags_json);
          const sources = includeSources
            ? (appDb.db
                .prepare(
                  `SELECT id, source_type, source_title, user_quote, assistant_conclusion, captured_at
                   FROM wiki_sources
                   WHERE page_id = ? AND tenant_id = ? AND user_id = ?
                   ORDER BY captured_at DESC
                   LIMIT 5`
                )
                .all(p.id, user.tenantId, user.id) as unknown as Array<{
                id: string;
                source_type: string;
                source_title: string;
                user_quote: string;
                assistant_conclusion: string;
                captured_at: string;
              }>)
            : [];

          detailPages.push({
            id: p.id,
            title: p.title,
            summary: p.summary,
            tags,
            content: p.content,
            updatedAt: p.updated_at,
            sources
          });

          const tagLine = tags.length > 0 ? `标签：${tags.join('、')}` : '标签：无';
          const sourceText =
            sources.length > 0
              ? '\n原话溯源：\n' +
                sources
                  .map(
                    (s) =>
                      `  - [${s.captured_at.slice(0, 10)} · ${s.source_title}] 「${s.user_quote.slice(0, 140)}」`
                  )
                  .join('\n')
              : '';

          const scopeBadge = p.bot_name ? `【${p.bot_name} · 岗位经验】` : '';
          formattedBlocks.push(
            `### ${scopeBadge}${p.title}（id: \`${p.id}\`，更新于 ${p.updated_at.slice(0, 10)}）\n${tagLine}\n摘要：${p.summary}\n${p.content}${sourceText}`
          );
        }

        if (formattedBlocks.length === 0) {
          const fallbackList =
            allPages.length > 0
              ? `\n当前已有记忆主题：${allPages.slice(0, 10).map((p) => `「${p.title}」`).join('、')}`
              : '';
          return {
            content: [
              {
                type: 'text',
                text: query
                  ? `未在个人记忆库中检索到与「${query}」匹配的记忆页。${fallbackList}`
                  : '当前个人记忆库为空，尚未记录个人长期记忆。'
              }
            ],
            details: { memoryEnabled: true, query, pages: [] }
          };
        }

        return {
          content: [
            {
              type: 'text',
              text: guard.truncateToolText(
                `共命中 ${detailPages.length} 条个人记忆页${query ? `（关键词：${query}）` : ''}：\n\n${formattedBlocks.join('\n\n')}`
              )
            }
          ],
          details: { memoryEnabled: true, query, pages: detailPages }
        };
      }
    });
  }

  // 6. save_personal_memory
  if (allowTool('save_personal_memory')) {
    tools.push({
      name: 'save_personal_memory',
      label: '写入或更新个人记忆',
      description:
        '当用户明确要求「记住/记一下」或提供重要岗位、主讲课程、长期偏好、已拍板口径时，创建或增量更新干净的个人记忆页（同步留存原话溯源与版本历史，绝不照抄长提示词，保持纯文本摘要）。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '简洁精准的记忆主题标题（4-24 字，如「个人岗位与授课偏好」）' },
          facts: {
            type: 'array',
            items: { type: 'string' },
            description: '提炼后的核心事实、偏好或口径要点（纯文本短句，每条不超过 160 字）'
          },
          content: {
            type: 'string',
            description: '可选：补充说明文本（当未传 facts 时按行拆分为要点）'
          },
          summary: { type: 'string', description: '可选：一句话纯文本摘要（不超过 100 字，无 Markdown 符号）' },
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: '可选：主题标签（如 ["个人偏好", "授课"]）'
          },
          userQuote: { type: 'string', description: '可选：触发该记忆的用户原话摘录（用于溯源留证）' },
          note: { type: 'string', description: '可选：本次变更备注（写入版本历史）' },
          scope: {
            type: 'string',
            enum: ['global', 'bot'],
            description: '可选：记忆范围。global 为全助手共享的个人记忆，bot 为当前助手专属岗位经验笔记（专职助手默认 bot，总管默认 global）'
          }
        },
        required: ['title'],
        additionalProperties: false
      },
      execute: async (
        _id,
        params: {
          title: string;
          facts?: string[];
          content?: string;
          summary?: string;
          tags?: string[];
          userQuote?: string;
          note?: string;
          scope?: 'global' | 'bot';
        }
      ) => {
        const settings = getUserSettings(appDb, user.id);
        if (!settings.memoryEnabled) {
          return {
            content: [{ type: 'text', text: '当前用户的「个人记忆」开关已关闭，按隐私规则未写入个人记忆库。' }],
            details: { memoryEnabled: false, saved: false }
          };
        }

        const cleanTitle = sanitizePlainLine(params.title || '', 48);
        if (!cleanTitle) {
          return {
            content: [{ type: 'text', text: '请提供有效的记忆主题标题（title）。' }],
            details: { ok: false },
            isError: true
          };
        }

        const rawLines: string[] = [];
        if (Array.isArray(params.facts)) {
          for (const f of params.facts) {
            const c = sanitizePlainLine(f, 160);
            if (c) rawLines.push(c);
          }
        }
        if (rawLines.length === 0 && params.content) {
          for (const line of String(params.content).split(/\r?\n/)) {
            const c = sanitizePlainLine(line, 160);
            if (c && c.length >= 3) rawLines.push(c);
          }
        }
        const uniqueFacts = Array.from(new Set(rawLines)).slice(0, 12);
        if (uniqueFacts.length === 0) {
          return {
            content: [{ type: 'text', text: '请至少提供一条需要记住的具体事实、偏好或口径要点（facts）。' }],
            details: { ok: false },
            isError: true
          };
        }

        const cleanTags = Array.from(
          new Set(
            (Array.isArray(params.tags) ? params.tags : [])
              .map((t) => sanitizePlainLine(t, 16))
              .filter(Boolean)
          )
        ).slice(0, 5);
        if (cleanTags.length === 0) cleanTags.push('个人记忆');

        const cleanSummary =
          sanitizePlainLine(params.summary || '', 100) ||
          sanitizePlainLine(uniqueFacts[0]!, 100);
        const cleanQuote = sanitizePlainLine(params.userQuote || uniqueFacts.join('；'), 240);
        const now = new Date().toISOString();
        const wikiSrcType: 'messages' | 'chat' = sourceType === 'channel' ? 'messages' : 'chat';
        const wikiSrcId = sessionId.replace(/^chn:/, '');
        const targetSlug = makeWikiSlug(cleanTitle);

        const effectiveScope: 'global' | 'bot' =
          params.scope === 'bot'
            ? 'bot'
            : params.scope === 'global'
              ? 'global'
              : activeBot && activeBot.roleType !== 'coordinator'
                ? 'bot'
                : 'global';
        const targetBotId = effectiveScope === 'bot' && activeBot ? activeBot.id : null;
        const targetBotName = effectiveScope === 'bot' && activeBot ? activeBot.name : '';

        const existing = (
          targetBotId
            ? appDb.db
                .prepare(
                  `SELECT * FROM wiki_pages
                   WHERE tenant_id = ? AND user_id = ? AND bot_id = ? AND (LOWER(title) = LOWER(?) OR slug = ?)
                   ORDER BY updated_at DESC
                   LIMIT 1`
                )
                .get(user.tenantId, user.id, targetBotId, cleanTitle, targetSlug)
            : appDb.db
                .prepare(
                  `SELECT * FROM wiki_pages
                   WHERE tenant_id = ? AND user_id = ? AND (bot_id IS NULL OR bot_id = '') AND (LOWER(title) = LOWER(?) OR slug = ?)
                   ORDER BY updated_at DESC
                   LIMIT 1`
                )
                .get(user.tenantId, user.id, cleanTitle, targetSlug)
        ) as unknown as
          | {
              id: string;
              slug: string;
              title: string;
              summary: string;
              content: string;
              tags_json: string;
            }
          | undefined;

        const insertSource = (pageId: string): string => {
          const srcId = newId('wsrc');
          appDb.db
            .prepare(
              `INSERT INTO wiki_sources (
                id, tenant_id, user_id, page_id, source_type, source_id, source_title,
                user_quote, assistant_conclusion, captured_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              srcId,
              user.tenantId,
              user.id,
              pageId,
              wikiSrcType,
              wikiSrcId,
              sourceTitle || '空间总管对话',
              cleanQuote,
              cleanSummary,
              now
            );
          return srcId;
        };

        if (existing) {
          // Save revision snapshot BEFORE updating
          saveWikiRevision(
            appDb,
            user.tenantId,
            user.id,
            existing,
            sanitizePlainLine(params.note || `空间总管增量更新前快照（来自 ${sourceTitle}）`, 80)
          );

          const freshFacts = uniqueFacts.filter((f) => !existing.content.includes(f));
          const mergedTags = Array.from(new Set([...parseJsonArray(existing.tags_json), ...cleanTags])).slice(0, 6);
          const appended = freshFacts.map((f) => `- ${f}（${now.slice(0, 10)}）`).join('\n');
          const nextContent = appended ? `${existing.content.trim()}\n${appended}` : existing.content;
          const nextSummary =
            cleanSummary || stripMarkdownToPlain(makeSummary(nextContent)).slice(0, 100);

          appDb.db
            .prepare(
              `UPDATE wiki_pages
               SET summary = ?, content = ?, tags_json = ?, updated_at = ?
               WHERE id = ? AND tenant_id = ? AND user_id = ?`
            )
            .run(nextSummary, nextContent, JSON.stringify(mergedTags), now, existing.id, user.tenantId, user.id);

          const srcId = insertSource(existing.id);
          emitWorkspaceUpdated(emit, ['wiki'], {
            action: 'memory_updated',
            pageId: existing.id,
            title: existing.title
          });

          return {
            content: [
              {
                type: 'text',
                text: `已更新个人记忆页「${existing.title}」（ID: \`${existing.id}\`），新增 ${freshFacts.length} 条要点，并留存原话溯源与历史版本快照。\n- 摘要：${nextSummary}`
              }
            ],
            details: {
              action: 'updated',
              pageId: existing.id,
              title: existing.title,
              summary: nextSummary,
              addedCount: freshFacts.length,
              sourceId: srcId
            }
          };
        }

        // Create new personal memory page
        const pageId = newId('wiki');
        const allExisting = appDb.db
          .prepare('SELECT id, tags_json FROM wiki_pages WHERE tenant_id = ? AND user_id = ?')
          .all(user.tenantId, user.id) as unknown as Array<{ id: string; tags_json: string }>;
        const linkedIds = allExisting
          .filter((r) => parseJsonArray(r.tags_json).some((t) => cleanTags.includes(t)))
          .map((r) => r.id)
          .slice(0, 5);

        const content = `## 核心事实与口径\n\n${uniqueFacts.map((f) => `- ${f}`).join('\n')}`;

        appDb.db
          .prepare(
            `INSERT INTO wiki_pages (id, tenant_id, user_id, slug, title, summary, content, tags_json, origin, bot_id, bot_name, linked_ids_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ai', ?, ?, ?, ?, ?)`
          )
          .run(
            pageId,
            user.tenantId,
            user.id,
            targetSlug,
            cleanTitle,
            cleanSummary,
            content,
            JSON.stringify(cleanTags),
            targetBotId,
            targetBotName,
            JSON.stringify(linkedIds),
            now,
            now
          );

        const srcId = insertSource(pageId);
        saveWikiRevision(
          appDb,
          user.tenantId,
          user.id,
          { id: pageId, title: cleanTitle, content, tags_json: JSON.stringify(cleanTags) },
          sanitizePlainLine(params.note || `空间总管首次记录（来自 ${sourceTitle}）`, 80)
        );

        emitWorkspaceUpdated(emit, ['wiki'], {
          action: 'memory_created',
          pageId,
          title: cleanTitle
        });

        return {
          content: [
            {
              type: 'text',
              text: `已记录新的个人记忆页「${cleanTitle}」（ID: \`${pageId}\`），共提炼 ${uniqueFacts.length} 条要点，并已留存原话溯源与版本记录。\n- 摘要：${cleanSummary}\n- 标签：${cleanTags.join('、')}`
            }
          ],
          details: {
            action: 'created',
            pageId,
            title: cleanTitle,
            summary: cleanSummary,
            tags: cleanTags,
            factCount: uniqueFacts.length,
            sourceId: srcId
          }
        };
      }
    });

    // 7. delete_personal_memory (verbal memory deletion from chat)
    tools.push({
      name: 'delete_personal_memory',
      label: '删除个人记忆',
      description:
        '当用户明确要求「忘掉 / 删除 / 清除」某条个人记忆或旧偏好时调用，按关键词同时清理用户个人记忆与记忆页。',
      parameters: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: '要删除的个人记忆主题词或内容片段（至少 2 个字）' }
        },
        required: ['keyword'],
        additionalProperties: false
      },
      execute: async (_id, params: { keyword: string }) => {
        const kw = String(params.keyword || '').trim().toLowerCase();
        if (kw.length < 2) {
          return {
            content: [{ type: 'text', text: '请提供至少 2 个字的关键词以定位需要删除的个人记忆。' }],
            details: { ok: false },
            isError: true
          };
        }
        const memRows = appDb.db
          .prepare('SELECT id, content FROM user_memories WHERE tenant_id = ? AND user_id = ?')
          .all(user.tenantId, user.id) as Array<{ id: string; content: string }>;
        const deletedLabels: string[] = [];
        for (const m of memRows) {
          if (m.content.toLowerCase().includes(kw)) {
            appDb.db.prepare('DELETE FROM user_memories WHERE id = ? AND tenant_id = ?').run(m.id, user.tenantId);
            deletedLabels.push(m.content.slice(0, 40));
          }
        }
        const wikiRows = appDb.db
          .prepare(
            `SELECT id, title, summary, content FROM wiki_pages
             WHERE tenant_id = ? AND user_id = ? AND (bot_id IS NULL OR bot_id = '')`
          )
          .all(user.tenantId, user.id) as Array<{ id: string; title: string; summary: string; content: string }>;
        for (const w of wikiRows) {
          if (
            w.title.toLowerCase().includes(kw) ||
            (w.summary || '').toLowerCase().includes(kw) ||
            (w.content || '').toLowerCase().includes(kw)
          ) {
            appDb.db.prepare('DELETE FROM wiki_sources WHERE page_id = ? AND tenant_id = ?').run(w.id, user.tenantId);
            appDb.db.prepare('DELETE FROM wiki_conflicts WHERE page_id = ? AND tenant_id = ?').run(w.id, user.tenantId);
            appDb.db.prepare('DELETE FROM wiki_revisions WHERE page_id = ? AND tenant_id = ?').run(w.id, user.tenantId);
            appDb.db.prepare('DELETE FROM wiki_pages WHERE id = ? AND tenant_id = ?').run(w.id, user.tenantId);
            deletedLabels.push(`「${w.title}」`);
          }
        }
        if (deletedLabels.length === 0) {
          return {
            content: [{ type: 'text', text: `未找到包含「${params.keyword}」的个人记忆条目。` }],
            details: { deletedCount: 0 }
          };
        }
        emitWorkspaceUpdated(emit, ['wiki'], { action: 'memory_deleted', keyword: params.keyword });
        return {
          content: [
            {
              type: 'text',
              text: `已为你删除 ${deletedLabels.length} 条包含「${params.keyword}」的个人记忆：${deletedLabels.slice(0, 6).join('、')}。`
            }
          ],
          details: { deletedCount: deletedLabels.length, deletedLabels }
        };
      }
    });
  }

  return tools;
}
