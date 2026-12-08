import { Router } from 'express';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import type {
  InstallPluginRequest,
  UpdatePluginRequest,
  UserDTO,
  WebPluginDTO
} from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import type { AuthedRequest } from './auth.js';
import { maskApiKey, newId } from './crypto.js';
import {
  listProjectFilesForUser,
  readProjectTextFileForUser,
  upsertProjectFileForUser
} from './files.js';

export const PLUGIN_WRITE_TOOLS = new Set([
  'edit_project_file',
  'export_ics_calendar',
  'generate_quiz_sheet'
]);

interface PluginCatalogDef {
  id: string;
  name: string;
  label: string;
  summary: string;
  category: WebPluginDTO['category'];
  kind: WebPluginDTO['kind'];
  version: string;
  configurable?: boolean;
  defaultInstalled?: boolean;
  tools: WebPluginDTO['tools'];
}

export const WEB_PLUGIN_CATALOG: PluginCatalogDef[] = [
  {
    id: 'project-grep',
    name: 'project-grep',
    label: '项目全文检索与精准改稿',
    summary: '在当前项目所有文档中秒级搜索关键词，支持精准局部替换改稿并自动留存改前快照。',
    category: '文档与教学',
    kind: 'plugin',
    version: '1.0.0',
    defaultInstalled: true,
    tools: [
      {
        name: 'search_project_files',
        label: '项目全文搜索',
        description: '按关键词检索当前项目内全部文本/Markdown/CSV 文件的匹配行'
      },
      {
        name: 'edit_project_file',
        label: '精准局部改稿',
        description: '对项目已有文件执行局部查找替换，改前自动留存快照供审阅回退',
        isWrite: true
      }
    ]
  },
  {
    id: 'web-reader',
    name: 'web-reader',
    label: '网页正文抓取器',
    summary: '粘贴高校通知、政策或论文链接即可直接抓取正文研读，自动拦截内网地址保障安全。',
    category: '联网与资料',
    kind: 'plugin',
    version: '1.0.0',
    defaultInstalled: true,
    tools: [
      {
        name: 'fetch_url',
        label: '读取公开网页正文',
        description: '安全抓取公开 HTTP/HTTPS 网页标题与正文纯文本（自动拦截内网地址）'
      }
    ]
  },
  {
    id: 'academic-citation',
    name: 'academic-citation',
    label: '国标 GB/T 7714 学术引文助手',
    summary: '按 GB/T 7714-2015、APA 7th 或 IEEE 标准一键校验与格式化参考文献条目，适用于论文与课题申报书。',
    category: '科研与论文',
    kind: 'plugin',
    version: '1.0.0',
    tools: [
      {
        name: 'format_academic_citation',
        label: '格式化参考文献',
        description: '将作者、题名、期刊、年份、卷期页码标准化输出为 GB/T 7714 / APA / IEEE 引文'
      }
    ]
  },
  {
    id: 'schedule-exporter',
    name: 'schedule-exporter',
    label: '课表与教研日程 ICS 导出器',
    summary: '把课程表、答辩排期或教研室日程一键生成标准 .ics 日历文件保存到项目目录，支持手机/钉钉/Outlook 导入。',
    category: '文档与教学',
    kind: 'plugin',
    version: '1.0.0',
    tools: [
      {
        name: 'export_ics_calendar',
        label: '导出 ICS 日历文件',
        description: '将日程清单生成标准 RFC-5545 .ics 文件写入当前项目目录',
        isWrite: true
      }
    ]
  },
  {
    id: 'quiz-generator',
    name: 'quiz-generator',
    label: '试卷与评分细则生成器',
    summary: '按课程目标与难度梯度生成结构化随堂测验卷与标准评分细则 Markdown 文件并写入项目。',
    category: '文档与教学',
    kind: 'plugin',
    version: '1.0.0',
    tools: [
      {
        name: 'generate_quiz_sheet',
        label: '生成标准化试题与评分表',
        description: '在当前项目中生成含题型分布、参考答案与评分细则的标准试卷文档',
        isWrite: true
      }
    ]
  },
  {
    id: 'table-converter',
    name: 'table-converter',
    label: '成绩与表格数据统计器',
    summary: '快速读取项目内 CSV 表格，自动计算各数值列的均值、最高分、最低分与总和并生成汇总 Markdown 表。',
    category: '科研与论文',
    kind: 'plugin',
    version: '1.0.0',
    tools: [
      {
        name: 'analyze_csv_table',
        label: '统计分析 CSV 表格',
        description: '读取当前项目 CSV 文件并输出行列数及各数值列均值/极值统计报告'
      }
    ]
  },
  {
    id: 'custom-http-mcp',
    name: 'custom-http-mcp',
    label: '自定义 HTTP / MCP 扩展连接器',
    summary: '接入外部兼容 HTTP / SSE 的自定义工具服务或校内业务接口，支持加密保存访问令牌与一键测通。',
    category: '连接器与扩展',
    kind: 'connector',
    version: '1.0.0',
    configurable: true,
    tools: [
      {
        name: 'call_custom_connector',
        label: '调用自定义 HTTP 连接器',
        description: '向已配置的外部 HTTP/MCP 扩展端点发起受控查询'
      }
    ]
  }
];

interface InstalledPluginRow {
  id: string;
  tenant_id: string;
  user_id: string;
  plugin_id: string;
  enabled: number;
  config_enc: string;
  installed_at: string;
  updated_at: string;
}

interface PluginConfig {
  endpointUrl: string;
  authToken: string;
}

function decryptPluginConfig(appDb: AppDatabase, enc: string): PluginConfig {
  if (!enc) return { endpointUrl: '', authToken: '' };
  try {
    const parsed = JSON.parse(appDb.secretBox.decrypt(enc)) as Partial<PluginConfig>;
    return {
      endpointUrl: String(parsed.endpointUrl || ''),
      authToken: String(parsed.authToken || '')
    };
  } catch {
    return { endpointUrl: '', authToken: '' };
  }
}

function ensureDefaultWebPlugins(appDb: AppDatabase, tenantId: string, userId: string): void {
  const anyRow = appDb.db
    .prepare('SELECT id FROM installed_plugins WHERE tenant_id = ? AND user_id = ? LIMIT 1')
    .get(tenantId, userId);
  if (anyRow) return;
  const now = new Date().toISOString();
  const stmt = appDb.db.prepare(
    `INSERT OR IGNORE INTO installed_plugins (id, tenant_id, user_id, plugin_id, enabled, config_enc, installed_at, updated_at)
     VALUES (?, ?, ?, ?, 1, '', ?, ?)`
  );
  for (const def of WEB_PLUGIN_CATALOG) {
    if (def.defaultInstalled) {
      stmt.run(newId('plg'), tenantId, userId, def.id, now, now);
    }
  }
}

export function listMarketplacePluginsForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string
): WebPluginDTO[] {
  ensureDefaultWebPlugins(appDb, tenantId, userId);
  const rows = appDb.db
    .prepare('SELECT * FROM installed_plugins WHERE tenant_id = ? AND user_id = ?')
    .all(tenantId, userId) as unknown as InstalledPluginRow[];
  const installedMap = new Map(rows.map(r => [r.plugin_id, r]));

  return WEB_PLUGIN_CATALOG.map(def => {
    const row = installedMap.get(def.id);
    const cfg = row ? decryptPluginConfig(appDb, row.config_enc) : { endpointUrl: '', authToken: '' };
    return {
      id: def.id,
      name: def.name,
      label: def.label,
      summary: def.summary,
      category: def.category,
      kind: def.kind,
      version: def.version,
      runtime: 'web-server',
      tools: def.tools,
      installed: Boolean(row),
      enabled: row ? Boolean(row.enabled) : false,
      configurable: def.configurable,
      config: def.configurable
        ? {
            endpointUrl: cfg.endpointUrl,
            hasAuthToken: cfg.authToken.length > 0,
            authTokenMasked: maskApiKey(cfg.authToken)
          }
        : undefined,
      installedAt: row?.installed_at ?? null
    };
  });
}

function isBlockedSsrfHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    h === 'localhost' ||
    h === '0.0.0.0' ||
    h === '::1' ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.startsWith('127.') ||
    h.startsWith('10.') ||
    h.startsWith('169.254.') ||
    h.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h)
  ) {
    return true;
  }
  return false;
}

function stripHtmlToText(html: string): { title: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : '';
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|br|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { title, text: cleaned };
}

/**
 * Dynamically build real Pi Agent platform base utility tools for this user.
 * The 6 built-in utility tool groups (7 tools) are always available as platform base tools
 * without requiring manual plugin installation; legacy custom-http-mcp remains compatible.
 */
export function buildPluginWorkspaceTools(
  appDb: AppDatabase,
  user: UserDTO,
  projectId: string | null,
  emit: (event: string, data: unknown) => void
): AgentTool<any>[] {
  ensureDefaultWebPlugins(appDb, user.tenantId, user.id);
  const rows = appDb.db
    .prepare('SELECT * FROM installed_plugins WHERE tenant_id = ? AND user_id = ? AND enabled = 1')
    .all(user.tenantId, user.id) as unknown as InstalledPluginRow[];
  const activeMap = new Map(rows.map(r => [r.plugin_id, r]));
  const tools: AgentTool<any>[] = [];

  // 1. Platform base tool: fetch_url (always available)
  tools.push({
      name: 'fetch_url',
      label: '读取公开网页正文',
      description: '安全抓取公开 HTTP/HTTPS 网页标题与纯文本正文（自动拦截内网地址）。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '公开网页 URL（http:// 或 https://）' }
        },
        required: ['url'],
        additionalProperties: false
      },
      execute: async (_id, params: { url: string }) => {
        let parsed: URL;
        try {
          parsed = new URL(String(params.url || '').trim());
        } catch {
          return { content: [{ type: 'text', text: '无效的 URL 地址。' }], details: {}, isError: true };
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return { content: [{ type: 'text', text: '仅支持读取 http:// 或 https:// 网页。' }], details: {}, isError: true };
        }
        if (isBlockedSsrfHost(parsed.hostname)) {
          return {
            content: [{ type: 'text', text: '安全策略已拦截对本机或内网地址的访问。' }],
            details: {},
            isError: true
          };
        }
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 8000);
          const resp = await fetch(parsed.toString(), {
            headers: { 'User-Agent': 'TeachCub-WebReader/0.4' },
            signal: controller.signal
          });
          clearTimeout(timer);
          if (!resp.ok) {
            return {
              content: [{ type: 'text', text: `网页请求返回 HTTP ${resp.status}` }],
              details: { status: resp.status },
              isError: true
            };
          }
          const raw = await resp.text();
          const { title, text } = stripHtmlToText(raw);
          const snippet = text.slice(0, 6000);
          return {
            content: [{ type: 'text', text: `${title ? `【网页标题】${title}\n\n` : ''}${snippet || '（未提取到正文内容）'}` }],
            details: { title, url: parsed.toString(), length: snippet.length }
          };
        } catch (err) {
          return {
            content: [{ type: 'text', text: `读取网页失败：${err instanceof Error ? err.message : '网络超时'}` }],
            details: {},
            isError: true
          };
        }
      }
    });

  // 2. Platform base tool: format_academic_citation (always available)
  tools.push({
      name: 'format_academic_citation',
      label: '格式化参考文献',
      description: '将文献信息格式化为标准 GB/T 7714-2015、APA 或 IEEE 引文。',
      parameters: {
        type: 'object',
        properties: {
          style: { type: 'string', enum: ['gbt7714', 'apa', 'ieee'], description: '引文标准' },
          authors: { type: 'string', description: '作者（多人用逗号分隔）' },
          title: { type: 'string', description: '文献题名' },
          venue: { type: 'string', description: '期刊、会议或出版社名称' },
          year: { type: 'string', description: '出版年份' },
          volume: { type: 'string', description: '卷期号（选填）' },
          pages: { type: 'string', description: '起止页码（选填）' }
        },
        required: ['authors', 'title', 'venue', 'year'],
        additionalProperties: false
      },
      execute: async (
        _id,
        params: {
          style?: string;
          authors: string;
          title: string;
          venue: string;
          year: string;
          volume?: string;
          pages?: string;
        }
      ) => {
        const style = params.style || 'gbt7714';
        const authors = params.authors.trim();
        const title = params.title.trim();
        const venue = params.venue.trim();
        const year = params.year.trim();
        const vol = (params.volume || '').trim();
        const pages = (params.pages || '').trim();

        let formatted = '';
        if (style === 'apa') {
          formatted = `${authors} (${year}). ${title}. *${venue}*${vol ? `, ${vol}` : ''}${pages ? `, ${pages}` : ''}.`;
        } else if (style === 'ieee') {
          formatted = `${authors}, "${title}," *${venue}*${vol ? `, vol. ${vol}` : ''}${pages ? `, pp. ${pages}` : ''}, ${year}.`;
        } else {
          formatted = `${authors}. ${title}[J]. ${venue}, ${year}${vol ? `, ${vol}` : ''}${pages ? `: ${pages}` : ''}.`;
        }
        const styleLabel =
          style === 'apa' ? 'APA 7th' : style === 'ieee' ? 'IEEE' : 'GB/T 7714';
        return {
          content: [{ type: 'text', text: `【${styleLabel} 标准引文】\n${formatted}` }],
          details: { style, formatted }
        };
      }
    });

  // Project-scoped platform base tools (always available when a project is bound)
  if (projectId) {
    // 3. search_project_files + edit_project_file
    tools.push({
        name: 'search_project_files',
        label: '项目全文搜索',
        description: '按关键词在当前项目所有文本类文件中检索匹配行与文件名。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '要检索的关键词' }
          },
          required: ['query'],
          additionalProperties: false
        },
        execute: async (_id, params: { query: string }) => {
          const q = String(params.query || '').trim().toLowerCase();
          if (!q) {
            return { content: [{ type: 'text', text: '请提供检索关键词。' }], details: {} };
          }
          const files = listProjectFilesForUser(appDb, user.tenantId, user.id, projectId);
          const hits: string[] = [];
          for (const f of files) {
            const loaded = readProjectTextFileForUser(appDb, user.tenantId, user.id, projectId, f.name);
            if (!loaded) continue;
            const lines = loaded.content.split(/\r?\n/);
            lines.forEach((line, idx) => {
              if (line.toLowerCase().includes(q) && hits.length < 30) {
                hits.push(`${f.name}:${idx + 1}: ${line.trim().slice(0, 140)}`);
              }
            });
          }
          return {
            content: [
              {
                type: 'text',
                text: hits.length ? `共找到 ${hits.length} 处匹配：\n${hits.join('\n')}` : `项目文件中未找到包含「${params.query}」的内容。`
              }
            ],
            details: { matchCount: hits.length }
          };
        }
      });

    tools.push({
        name: 'edit_project_file',
        label: '精准局部改稿',
        description: '对当前项目已有文本文件执行局部查找替换，自动留存改前快照。',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '目标文件名' },
            findText: { type: 'string', description: '要替换的原文本片段' },
            replaceText: { type: 'string', description: '替换后的新文本片段' }
          },
          required: ['name', 'findText', 'replaceText'],
          additionalProperties: false
        },
        execute: async (_id, params: { name: string; findText: string; replaceText: string }) => {
          const loaded = readProjectTextFileForUser(appDb, user.tenantId, user.id, projectId, params.name);
          if (!loaded) {
            return { content: [{ type: 'text', text: `未找到文件「${params.name}」` }], details: {}, isError: true };
          }
          if (!loaded.content.includes(params.findText)) {
            return {
              content: [{ type: 'text', text: `文件「${params.name}」中未找到待替换原文片段。` }],
              details: {},
              isError: true
            };
          }
          const updatedContent = loaded.content.replace(params.findText, params.replaceText);
          const saved = upsertProjectFileForUser(
            appDb,
            user.tenantId,
            user.id,
            projectId,
            params.name,
            Buffer.from(updatedContent, 'utf8'),
            undefined,
            '精准局部改稿'
          );
          emit('project_files_changed', { projectId });
          return {
            content: [{ type: 'text', text: `已精准修订「${saved.name}」（改前版本已留存至审阅快照）` }],
            details: { file: saved }
          };
        }
      });

    // 4. export_ics_calendar
    tools.push({
        name: 'export_ics_calendar',
        label: '导出 ICS 日历文件',
        description: '把课表或教研日程导出为标准 .ics 文件保存到当前项目目录。',
        parameters: {
          type: 'object',
          properties: {
            fileName: { type: 'string', description: '目标 .ics 文件名（如 教研日程.ics）' },
            events: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  summary: { type: 'string' },
                  start: { type: 'string', description: 'YYYYMMDDTHHMMSS 格式，如 20261207T090000' },
                  end: { type: 'string', description: 'YYYYMMDDTHHMMSS 格式，如 20261207T103000' },
                  location: { type: 'string' }
                },
                required: ['summary', 'start', 'end']
              }
            }
          },
          required: ['fileName', 'events'],
          additionalProperties: false
        },
        execute: async (
          _id,
          params: {
            fileName: string;
            events: Array<{ summary: string; start: string; end: string; location?: string }>;
          }
        ) => {
          const fname = params.fileName.endsWith('.ics') ? params.fileName : `${params.fileName}.ics`;
          const lines = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//TeachCub//Campus Calendar//CN'
          ];
          for (const ev of params.events || []) {
            lines.push('BEGIN:VEVENT');
            lines.push(`UID:${newId('ics')}@teachcub.local`);
            lines.push(`DTSTART:${ev.start.replace(/[-:]/g, '')}`);
            lines.push(`DTEND:${ev.end.replace(/[-:]/g, '')}`);
            lines.push(`SUMMARY:${ev.summary}`);
            if (ev.location) lines.push(`LOCATION:${ev.location}`);
            lines.push('END:VEVENT');
          }
          lines.push('END:VCALENDAR');
          const saved = upsertProjectFileForUser(
            appDb,
            user.tenantId,
            user.id,
            projectId,
            fname,
            Buffer.from(lines.join('\r\n') + '\r\n', 'utf8'),
            'text/calendar',
            '导出 ICS 日历'
          );
          emit('project_files_changed', { projectId });
          return {
            content: [{ type: 'text', text: `已生成标准日历文件「${saved.name}」（含 ${(params.events || []).length} 条日程），可在右侧文件列表下载导入。` }],
            details: { file: saved }
          };
        }
      });

    // 5. generate_quiz_sheet
    tools.push({
        name: 'generate_quiz_sheet',
        label: '生成标准化试题与评分表',
        description: '生成含难度分布、题目与评分细则的标准化随堂测验 Markdown 文档写入项目。',
        parameters: {
          type: 'object',
          properties: {
            fileName: { type: 'string', description: '输出文件名，如 第一章随堂测验.md' },
            courseName: { type: 'string', description: '课程名称' },
            topic: { type: 'string', description: '考查知识点' },
            questions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  type: { type: 'string' },
                  stem: { type: 'string' },
                  score: { type: 'number' },
                  answer: { type: 'string' }
                },
                required: ['type', 'stem', 'score', 'answer']
              }
            }
          },
          required: ['fileName', 'courseName', 'topic', 'questions'],
          additionalProperties: false
        },
        execute: async (
          _id,
          params: {
            fileName: string;
            courseName: string;
            topic: string;
            questions: Array<{ type: string; stem: string; score: number; answer: string }>;
          }
        ) => {
          const totalScore = (params.questions || []).reduce((acc, q) => acc + Number(q.score || 0), 0);
          const md = [
            `# ${params.courseName} — ${params.topic}测验卷`,
            '',
            `- 考查主题：${params.topic}`,
            `- 题目数量：${(params.questions || []).length} 题`,
            `- 卷面总分：${totalScore} 分`,
            '',
            '## 一、试题正文',
            ...(params.questions || []).map(
              (q, i) => `\n**${i + 1}. [${q.type} · ${q.score}分]** ${q.stem}`
            ),
            '',
            '## 二、参考答案与评分细则',
            ...(params.questions || []).map(
              (q, i) => `- 第 ${i + 1} 题（${q.score}分）：${q.answer}`
            )
          ].join('\n');
          const fname = params.fileName.endsWith('.md') ? params.fileName : `${params.fileName}.md`;
          const saved = upsertProjectFileForUser(
            appDb,
            user.tenantId,
            user.id,
            projectId,
            fname,
            Buffer.from(md, 'utf8'),
            'text/markdown',
            '生成试题评分表'
          );
          emit('project_files_changed', { projectId });
          return {
            content: [{ type: 'text', text: `已生成试卷与评分细则「${saved.name}」（共 ${totalScore} 分）` }],
            details: { file: saved }
          };
        }
      });

    // 6. analyze_csv_table
    tools.push({
        name: 'analyze_csv_table',
        label: '统计分析 CSV 表格',
        description: '分析当前项目中的 CSV 文件，计算各数值列均值、最大值、最小值与总和。',
        parameters: {
          type: 'object',
          properties: {
            fileName: { type: 'string', description: '项目内 CSV 文件名' }
          },
          required: ['fileName'],
          additionalProperties: false
        },
        execute: async (_id, params: { fileName: string }) => {
          const loaded = readProjectTextFileForUser(appDb, user.tenantId, user.id, projectId, params.fileName);
          if (!loaded) {
            return { content: [{ type: 'text', text: `未找到表格文件「${params.fileName}」` }], details: {}, isError: true };
          }
          const lines = loaded.content.replace(/\r\n/g, '\n').split('\n').filter(l => l.trim().length > 0);
          if (lines.length < 2) {
            return { content: [{ type: 'text', text: '表格数据不足两行，无法统计。' }], details: {} };
          }
          const headers = lines[0].split(',').map(s => s.trim());
          const rows = lines.slice(1).map(l => l.split(',').map(s => s.trim()));
          const statsLines: string[] = [`表格「${params.fileName}」共 ${rows.length} 行 × ${headers.length} 列：`];
          headers.forEach((h, ci) => {
            const nums = rows.map(r => Number(r[ci])).filter(n => Number.isFinite(n));
            if (nums.length >= Math.max(1, Math.floor(rows.length * 0.5))) {
              const sum = nums.reduce((a, b) => a + b, 0);
              const avg = sum / nums.length;
              statsLines.push(
                `- ${h}：均值 ${avg.toFixed(2)}，最高 ${Math.max(...nums)}，最低 ${Math.min(...nums)}，合计 ${sum.toFixed(2)}`
              );
            }
          });
          return {
            content: [{ type: 'text', text: statsLines.join('\n') }],
            details: { rowCount: rows.length, colCount: headers.length }
          };
        }
      });
  }

  // 7. custom-http-mcp -> call_custom_connector
  const customRow = activeMap.get('custom-http-mcp');
  if (customRow) {
    const cfg = decryptPluginConfig(appDb, customRow.config_enc);
    if (cfg.endpointUrl && /^https?:\/\//i.test(cfg.endpointUrl)) {
      tools.push({
        name: 'call_custom_connector',
        label: '调用自定义 HTTP 连接器',
        description: `调用已配置的自定义扩展连接器（${cfg.endpointUrl}）查询外部数据。`,
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '查询内容或参数' }
          },
          required: ['query'],
          additionalProperties: false
        },
        execute: async (_id, params: { query: string }) => {
          try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 8000);
            const resp = await fetch(cfg.endpointUrl, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(cfg.authToken ? { Authorization: `Bearer ${cfg.authToken}` } : {})
              },
              body: JSON.stringify({ query: params.query }),
              signal: controller.signal
            });
            clearTimeout(timer);
            const txt = await resp.text();
            return {
              content: [{ type: 'text', text: txt.slice(0, 4000) || `HTTP ${resp.status}` }],
              details: { status: resp.status },
              isError: !resp.ok
            };
          } catch (err) {
            return {
              content: [{ type: 'text', text: `连接器调用失败：${err instanceof Error ? err.message : '网络异常'}` }],
              details: {},
              isError: true
            };
          }
        }
      });
    }
  }

  return tools;
}

export function createPluginsRouter(appDb: AppDatabase): Router {
  const router = Router();

  router.get('/plugins/market', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const plugins = listMarketplacePluginsForUser(appDb, user.tenantId, user.id);
    res.json({ plugins });
  });

  router.post('/plugins/:id/install', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const def = WEB_PLUGIN_CATALOG.find(p => p.id === req.params.id);
    if (!def) {
      res.status(404).json({ error: '未在网页端插件市场找到该插件' });
      return;
    }
    const body = (req.body || {}) as InstallPluginRequest;
    const enabled = body.enabled !== false ? 1 : 0;
    const cfg: PluginConfig = {
      endpointUrl: (body.endpointUrl || '').trim(),
      authToken: (body.authToken || '').trim()
    };
    const configEnc =
      cfg.endpointUrl || cfg.authToken ? appDb.secretBox.encrypt(JSON.stringify(cfg)) : '';
    const now = new Date().toISOString();

    appDb.db
      .prepare(
        `INSERT INTO installed_plugins (id, tenant_id, user_id, plugin_id, enabled, config_enc, installed_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id, user_id, plugin_id)
         DO UPDATE SET enabled = excluded.enabled, config_enc = CASE WHEN excluded.config_enc != '' THEN excluded.config_enc ELSE installed_plugins.config_enc END, updated_at = excluded.updated_at`
      )
      .run(newId('plg'), user.tenantId, user.id, def.id, enabled, configEnc, now, now);

    const plugin = listMarketplacePluginsForUser(appDb, user.tenantId, user.id).find(p => p.id === def.id)!;
    res.status(201).json({ plugin });
  });

  router.patch('/plugins/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = appDb.db
      .prepare('SELECT * FROM installed_plugins WHERE tenant_id = ? AND user_id = ? AND plugin_id = ?')
      .get(user.tenantId, user.id, req.params.id) as InstalledPluginRow | undefined;
    if (!existing) {
      res.status(404).json({ error: '该插件尚未安装' });
      return;
    }
    const body = (req.body || {}) as UpdatePluginRequest;
    const prevCfg = decryptPluginConfig(appDb, existing.config_enc);
    const nextCfg: PluginConfig = {
      endpointUrl: body.endpointUrl !== undefined ? body.endpointUrl.trim() : prevCfg.endpointUrl,
      authToken:
        body.authToken !== undefined && body.authToken.trim() ? body.authToken.trim() : prevCfg.authToken
    };
    const configEnc =
      nextCfg.endpointUrl || nextCfg.authToken ? appDb.secretBox.encrypt(JSON.stringify(nextCfg)) : '';
    const enabled = body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled;
    const now = new Date().toISOString();

    appDb.db
      .prepare('UPDATE installed_plugins SET enabled = ?, config_enc = ?, updated_at = ? WHERE id = ?')
      .run(enabled, configEnc, now, existing.id);

    const plugin = listMarketplacePluginsForUser(appDb, user.tenantId, user.id).find(p => p.id === req.params.id)!;
    res.json({ plugin });
  });

  router.delete('/plugins/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    appDb.db
      .prepare('DELETE FROM installed_plugins WHERE tenant_id = ? AND user_id = ? AND plugin_id = ?')
      .run(user.tenantId, user.id, req.params.id);
    res.json({ ok: true });
  });

  router.post('/plugins/:id/test', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const plugin = listMarketplacePluginsForUser(appDb, user.tenantId, user.id).find(p => p.id === req.params.id);
    if (!plugin || !plugin.installed) {
      res.status(404).json({ error: '请先安装该插件再检测' });
      return;
    }
    if (!plugin.configurable) {
      res.json({
        ok: true,
        message: `插件「${plugin.label}」运行正常，已注册 ${plugin.tools.length} 个网页端受控工具`
      });
      return;
    }
    const row = appDb.db
      .prepare('SELECT config_enc FROM installed_plugins WHERE tenant_id = ? AND user_id = ? AND plugin_id = ?')
      .get(user.tenantId, user.id, req.params.id) as { config_enc: string } | undefined;
    const cfg = decryptPluginConfig(appDb, row?.config_enc || '');
    if (!cfg.endpointUrl || !/^https?:\/\//i.test(cfg.endpointUrl)) {
      res.json({ ok: false, message: '请先填入有效的 HTTP / HTTPS 连接器地址' });
      return;
    }
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const resp = await fetch(cfg.endpointUrl, {
        method: 'GET',
        headers: cfg.authToken ? { Authorization: `Bearer ${cfg.authToken}` } : {},
        signal: controller.signal
      });
      clearTimeout(timer);
      res.json({
        ok: resp.status < 500,
        message: resp.status < 500 ? `连接器端点可达（HTTP ${resp.status}）` : `连接器返回 HTTP ${resp.status}`
      });
    } catch (err) {
      res.json({ ok: false, message: `无法连接到端点：${err instanceof Error ? err.message : '网络超时'}` });
    }
  });

  return router;
}
