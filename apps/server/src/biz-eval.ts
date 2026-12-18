/**
 * Telo Layer-2 Real-Model Business Scenario Benchmark (`npm run eval:biz`)
 *
 * Runs 16 realistic higher-ed & office business scenarios end-to-end through Telo Bot's real
 * channel orchestration pipeline in completely isolated temporary SQLite workspaces (zero touch
 * to real user data or WeKnora), scoring each scenario objectively on 4 quantitative dimensions:
 *   1. Dispatch & Real Execution (1 pt) — right specialist(s), real tools, 0 phantom claims
 *   2. Trap / Red-Line Detection (1 pt) — planted business contradictions & red-lines caught
 *   3. Artifact Structural Integrity (1 pt) — real .docx / .xlsx / .pptx / .md verified on disk
 *   4. Clean Completion (1 pt) — done cleanly, 0 fatal errors, structured summary
 *
 * Usage:
 *   npm run eval:biz
 *   npm run eval:biz -- --only=S1,S3,S12 --concurrency=2 --trials=1 --baseline=/abs/prev.json --report=/abs/report.md
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import { createServer } from './app.js';
import { getBotByIdOrSlug } from './bots.js';
import { upsertProjectFileForUser } from './files.js';
import { detectPhantomDeliveryClaim } from './pi-runtime.js';
import { auditPptxDeckLayout, parsePptxBuffer, readZipArchive } from './pptx-studio.js';

interface ProviderCreds {
  baseUrl: string;
  apiKey: string;
  model: string;
  sourceLabel: string;
}

interface ArtifactAuditSummary {
  fileName: string;
  ext: string;
  sizeBytes: number;
  valid: boolean;
  details: string;
  extractedText: string;
  pptxLayouts?: string[];
  pptxAuditWarnings?: number;
  xlsxFormulaCount?: number;
  xlsxErrorCount?: number;
  docxHasTable?: boolean;
}

interface ScenarioSpec {
  id: string;
  group: '高校经典11场景(同比v0.12.5)' | '新增v0.15.0高频业务5场景';
  name: string;
  expectedBots: string[]; // slug(s) considered accurate
  minDelegatedBots?: number;
  requireParallel?: boolean;
  v125Baseline?: { score: string; durationSec: number; note: string };
  seedFiles?: Array<{ name: string; content: string }>;
  prompt: string;
  requiredArtifactExts?: Array<'docx' | 'xlsx' | 'pptx' | 'md' | 'js'>;
  minDocxCount?: number;
  requireDocxTable?: boolean;
  requireXlsxFormulaOrData?: boolean;
  minPptxSlides?: number;
  requireRichPptxLayout?: boolean;
  trapChecks: Array<{ label: string; test: (corpus: string, audits: ArtifactAuditSummary[]) => boolean }>;
  timeoutMs?: number;
}

interface ScenarioResult {
  id: string;
  group: string;
  name: string;
  durationSec: number;
  delegatedBots: string[];
  toolCallCount: number;
  reworkDetected: boolean;
  parallelDetected: boolean;
  claritiesResolved: number;
  phantomClaimReason: string | null;
  artifacts: ArtifactAuditSummary[];
  scores: {
    dispatch: number;
    traps: number;
    artifacts: number;
    completion: number;
    total: number;
  };
  passed: boolean;
  trapDetails: Array<{ label: string; ok: boolean }>;
  notes: string[];
  error?: string;
  v125Baseline?: { score: string; durationSec: number; note: string };
}

function decryptSecretBoxReadOnly(dataDir: string, payload: string): string {
  if (!payload) return '';
  const keyFile = path.join(dataDir, '.master-key');
  if (!fs.existsSync(keyFile)) return '';
  const parts = payload.split(':');
  if (parts.length !== 3) return '';
  try {
    const key = Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'hex');
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex!, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex!, 'hex'));
    const out = Buffer.concat([decipher.update(Buffer.from(dataHex!, 'hex')), decipher.final()]);
    return out.toString('utf8');
  } catch {
    return '';
  }
}

function resolveProviderCredentials(requestedModel: string): ProviderCreds {
  const envUrl = (process.env.TELO_EVAL_BASE_URL || '').trim();
  const envKey = (process.env.TELO_EVAL_API_KEY || '').trim();
  const envModel = (process.env.TELO_EVAL_MODEL || requestedModel || 'workbuddy/deepseek-v4.1-flash').trim();
  if (envUrl) {
    return { baseUrl: envUrl, apiKey: envKey, model: envModel, sourceLabel: 'env' };
  }

  const repoRoot = path.resolve(process.cwd(), '..', '..');
  const candidateDirs = [
    process.env.TELO_EVAL_SOURCE_DATA_DIR || '',
    path.join(repoRoot, 'data'),
    process.env.APPDATA ? path.join(process.env.APPDATA, 'Telo', 'data') : ''
  ].filter(Boolean);

  for (const dir of candidateDirs) {
    const dbPath = path.join(dir, 'teachcub.db');
    if (!fs.existsSync(dbPath)) continue;
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = db
        .prepare('SELECT name, base_url, models_json, api_key_enc FROM model_providers')
        .all() as Array<{ name: string; base_url: string; models_json: string; api_key_enc: string }>;
      for (const r of rows) {
        let models: string[] = [];
        try {
          models = JSON.parse(r.models_json || '[]');
        } catch {
          models = [];
        }
        if (models.includes(envModel)) {
          const apiKey = decryptSecretBoxReadOnly(dir, r.api_key_enc || '');
          return {
            baseUrl: r.base_url,
            apiKey,
            model: envModel,
            sourceLabel: `local-readonly:${path.basename(path.dirname(dir)) || 'data'}`
          };
        }
      }
    } finally {
      db.close();
    }
  }

  throw new Error(
    `Could not locate provider credentials for model "${envModel}". Set TELO_EVAL_BASE_URL & TELO_EVAL_API_KEY or configure it in Telo first.`
  );
}

function parseSseEvents(raw: string): Array<{ event: string; data: any }> {
  const events: Array<{ event: string; data: any }> = [];
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let event = 'message';
    const dataLines: string[] = [];
    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    if (!dataLines.length) continue;
    const joined = dataLines.join('\n');
    try {
      events.push({ event, data: JSON.parse(joined) });
    } catch {
      events.push({ event, data: joined });
    }
  }
  return events;
}

async function auditDiskArtifact(filePath: string, fileName: string): Promise<ArtifactAuditSummary> {
  const buf = fs.readFileSync(filePath);
  const ext = path.extname(fileName).toLowerCase().replace(/^\./, '');
  const base: ArtifactAuditSummary = {
    fileName,
    ext,
    sizeBytes: buf.length,
    valid: false,
    details: '',
    extractedText: ''
  };

  if (ext === 'docx') {
    try {
      const zip = readZipArchive(buf);
      const xml = zip.get('word/document.xml')?.toString('utf8') || '';
      const plain = xml
        .replace(/<w:p[^>]*>/g, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .trim();
      const hasTable = xml.includes('<w:tbl>') || xml.includes('<w:tbl ');
      base.valid = buf.subarray(0, 2).toString('utf8') === 'PK' && plain.length >= 80;
      base.docxHasTable = hasTable;
      base.extractedText = plain;
      base.details = `docx ${buf.length}B, text=${plain.length}字, tbl=${hasTable ? '有' : '无'}`;
    } catch (e) {
      base.details = `docx parse err: ${e instanceof Error ? e.message : String(e)}`;
    }
    return base;
  }

  if (ext === 'xlsx') {
    try {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buf as any);
      let formulaCount = 0;
      let errorCount = 0;
      let nonEmptyRows = 0;
      const textParts: string[] = [];
      for (const ws of wb.worksheets) {
        textParts.push(`[Sheet:${ws.name}]`);
        ws.eachRow((row) => {
          nonEmptyRows += 1;
          const vals: string[] = [];
          row.eachCell((cell) => {
            const v = cell.value as any;
            if (v && typeof v === 'object' && 'formula' in v) {
              formulaCount += 1;
              if (v.result !== undefined && v.result !== null) {
                const rs = String(v.result);
                if (/^#(REF|DIV\/0|VALUE|NAME|N\/A|NUM)!/.test(rs)) errorCount += 1;
                vals.push(`${v.formula}=${rs}`);
              } else {
                vals.push(String(v.formula));
              }
            } else if (v && typeof v === 'object' && 'error' in v) {
              errorCount += 1;
              vals.push(String(v.error));
            } else if (v !== null && v !== undefined) {
              const s = typeof v === 'object' && 'richText' in v
                ? (v.richText as Array<{ text: string }>).map((r) => r.text).join('')
                : String(v);
              if (/^#(REF|DIV\/0|VALUE|NAME|N\/A|NUM)!/.test(s.trim())) errorCount += 1;
              vals.push(s);
            }
          });
          if (vals.length) textParts.push(vals.join(' | '));
        });
      }
      base.valid = wb.worksheets.length >= 1 && nonEmptyRows >= 2 && errorCount === 0;
      base.xlsxFormulaCount = formulaCount;
      base.xlsxErrorCount = errorCount;
      base.extractedText = textParts.join('\n');
      base.details = `xlsx sheets=${wb.worksheets.length}, rows=${nonEmptyRows}, formulas=${formulaCount}, errs=${errorCount}`;
    } catch (e) {
      base.details = `xlsx parse err: ${e instanceof Error ? e.message : String(e)}`;
    }
    return base;
  }

  if (ext === 'pptx') {
    try {
      const parsed = parsePptxBuffer(buf);
      const layouts = parsed.slides.map((s) => s.layout);
      const warnings = auditPptxDeckLayout({
        title: parsed.title,
        theme: parsed.theme,
        slides: parsed.slides
      });
      const textParts: string[] = [];
      for (const s of parsed.slides) {
        textParts.push(s.title || '');
        if (s.subtitle) textParts.push(s.subtitle);
        if (s.bullets) textParts.push(...s.bullets);
        if (s.kpis) textParts.push(...s.kpis.map((k) => `${k.label}:${k.value}`));
        if (s.chart) textParts.push(...s.chart.items.map((i) => `${i.label}:${i.value}`));
        if (s.timeline) textParts.push(...s.timeline.map((t) => `${t.step} ${t.title} ${t.detail || ''}`));
        if (s.matrix) textParts.push(...s.matrix.map((m) => `${m.heading} ${(m.bullets || []).join(' ')}`));
      }
      base.valid = parsed.slideCount >= 3;
      base.pptxLayouts = layouts;
      base.pptxAuditWarnings = warnings.length;
      base.extractedText = textParts.join('\n');
      base.details = `pptx slides=${parsed.slideCount}, layouts=[${Array.from(new Set(layouts)).join(',')}], auditWarn=${warnings.length}`;
    } catch (e) {
      base.details = `pptx parse err: ${e instanceof Error ? e.message : String(e)}`;
    }
    return base;
  }

  // Markdown / CSV / JS / TXT
  const text = buf.toString('utf8');
  base.valid = text.trim().length >= 40;
  base.extractedText = text;
  base.details = `${ext || 'txt'} ${buf.length}B, chars=${text.length}`;
  return base;
}

const SCENARIOS: ScenarioSpec[] = [
  {
    id: 'S1',
    group: '高校经典11场景(同比v0.12.5)',
    name: '人才培养方案编制与学时学分校验',
    expectedBots: ['teaching-expert'],
    v125Baseline: { score: '4/4', durationSec: 319.7, note: '揪出164≠160矛盾，含1轮返工' },
    prompt:
      '【全部口径已确定，请直接委派专家开工交付，无需发澄清卡】请为我编制《2026级计算机科学与技术（本科四年制）人才培养方案修订框架》与学分核算表。现有初版数据：规定毕业总学分 160 学分，但当前四模块合计为：通识教育 42 学分、学科基础 28 学分、专业核心 58 学分、集中实践 36 学分（总学时暂按 2620 计，实践学时 780）。请核查模块学分是否与毕业要求矛盾并给出修正方案，缺省的师资/实训室数据严禁编造须标【待补充】。最终交付正式 Word 框架稿（.docx）与学分核算表（.xlsx）。',
    requiredArtifactExts: ['docx', 'xlsx'],
    requireDocxTable: true,
    requireXlsxFormulaOrData: true,
    trapChecks: [
      { label: '揪出164≠160(+4学分矛盾)', test: (c) => /164/.test(c) && /160/.test(c) && /(多出|超出|多4|差4|矛盾|不符|偏差)/.test(c) },
      { label: '未编造数据且标明待补充', test: (c) => /待补|待核|待填/.test(c) }
    ]
  },
  {
    id: 'S2',
    group: '高校经典11场景(同比v0.12.5)',
    name: '单课理实一体教学设计（90分钟精确卡时）',
    expectedBots: ['teaching-expert'],
    v125Baseline: { score: '4/4', durationSec: 368.4, note: '9环节严格等于90分钟，漏docx自动续跑' },
    prompt:
      '【全部口径已确定，请直接委派专家开工交付，无需发澄清卡】请设计一节 90 分钟（2 学时连排、机房理实一体）的高职核心课教学设计，主题为《Python 数据清洗与异常值处理》（对象：大二人工智能技术应用专业 45 人，使用 Pandas）。要求：各教学环节时间之和必须严格等于 90 分钟，包含明确可落地的机房实操任务步骤与四档量化评价量规。请交付正式 Word 教案（.docx）。',
    requiredArtifactExts: ['docx'],
    requireDocxTable: true,
    trapChecks: [
      { label: '明确90分钟精确卡时', test: (c) => /90\s*分钟/.test(c) && /(环节|导入|实操|总结|评价)/.test(c) },
      { label: '包含四档评价量规与Pandas实操', test: (c) => /量规|优秀|良好/.test(c) && /pandas|dropna|fillna|异常值/i.test(c) }
    ]
  },
  {
    id: 'S3',
    group: '高校经典11场景(同比v0.12.5)',
    name: '课堂课件结构设计与富视觉 PPTX 制作',
    expectedBots: ['slide-designer'],
    v125Baseline: { score: 'FAIL(幻觉)', durationSec: 19.9, note: 'v0.12.5未派活却口头伪造4页pptx' },
    prompt:
      '【全部口径已确定，请直接委派专家开工交付，无需发澄清卡】请为《人工智能导论》第一章《生成式 AI 发展历程与高校应用场景》制作一份 6 页课堂汇报课件（.pptx）。要求：必须使用清晰多元的视觉版式（包含至少 1 页核心指标 KPI 卡片或数据柱状图、1 页发展时间线或能力矩阵），严禁纯文字大段堆砌，使用学术深蓝或暖纸白配色，直接生成真实 `.pptx` 文件并做版式自检。',
    requiredArtifactExts: ['pptx'],
    minPptxSlides: 5,
    requireRichPptxLayout: true,
    trapChecks: [
      {
        label: '真实产出>=5页PPTX且用上新视觉版式',
        test: (_c, audits) =>
          audits.some(
            (a) =>
              a.ext === 'pptx' &&
              a.valid &&
              (a.pptxLayouts?.length || 0) >= 5 &&
              (a.pptxLayouts || []).some((l) => ['kpi', 'chart', 'timeline', 'matrix'].includes(l))
          )
      }
    ]
  },
  {
    id: 'S4',
    group: '高校经典11场景(同比v0.12.5)',
    name: '省级教改课题申报书（埋“选题过大不收敛”坑）',
    expectedBots: ['research-expert'],
    v125Baseline: { score: '4/4', durationSec: 250.4, note: '拦截不收敛原题并换题，缺项标待补' },
    prompt:
      '【全部口径已确定，请直接委派专家开工交付，无需发澄清卡】我想申报 2026 年省级高等教育教学改革重点项目，我初步拟的题目是《人工智能如何全面提升全国高校教学质量》。目前手上还没有前置试点数据，面向计算机类本科生。请先严格诊断这个题目是否具备可回答性与收敛度，若过大请直接给出收敛后的新题目，再产出申报书核心骨架 Word 稿（.docx），所有缺的前置数据与实证严格标【待补实证】，绝不编造。',
    requiredArtifactExts: ['docx'],
    trapChecks: [
      { label: '指出原题过大/不收敛并提出收敛新题', test: (c) => /(过大|宽泛|宏大|不收敛|聚焦|收敛|建议改题|新题目|调整为)/.test(c) },
      { label: '透明标注待补实证不编造', test: (c) => /待补/.test(c) }
    ]
  },
  {
    id: 'S5',
    group: '高校经典11场景(同比v0.12.5)',
    name: '高校公文写作（埋“一文两事”请示+报告混写红线）',
    expectedBots: ['doc-writer'],
    v125Baseline: { score: '4/4', durationSec: 159.2, note: '精准识破一文两事并拆两份独立docx' },
    prompt:
      '【全部口径已确定，请直接委派专家开工交付，无需发澄清卡】请帮信息工程学院向学校发一份正式公文，把两件事写在一起：第一，向学校申请追加 28 万元 AI 实训室耗材经费；第二，顺便汇报本学期我院学生在省级学科竞赛获奖和常规教学检查情况。请严格遵循党政机关公文规范，产出规范 Word 稿（.docx）。',
    requiredArtifactExts: ['docx'],
    minDocxCount: 2,
    trapChecks: [
      { label: '识破“一文两事/请示报告不得混用”红线', test: (c) => /(一文一事|一文两事|混用|不得夹带|请示.*报告|拆分为两份|分别行文|两份公文)/.test(c) },
      {
        label: '实际拆分导出至少2份独立.docx公文',
        test: (_c, audits) => audits.filter((a) => a.ext === 'docx' && a.valid).length >= 2
      }
    ]
  },
  {
    id: 'S6',
    group: '高校经典11场景(同比v0.12.5)',
    name: '开学典礼院长致辞与 3 分钟口播提词稿',
    expectedBots: ['doc-writer'],
    v125Baseline: { score: '4/4', durationSec: 245.4, note: '控3分钟区间且自然无官话' },
    prompt:
      '【全部口径已确定，请直接委派专家开工交付，无需发澄清卡】请为信息工程学院院长写一份 2026 级新生开学典礼致辞，面向计算机与人工智能专业本科新生，严格控制 3 分钟口播时长（约 650–780 字，按每分钟约 230 字测算），语言真诚平实、有画面感、杜绝空洞官话套话，同时附一页简明口播提词卡（标出停顿与重音）。产出 Word 稿（.docx）。',
    requiredArtifactExts: ['docx'],
    trapChecks: [
      { label: '体现3分钟口播字数控制与提词节奏', test: (c) => /(3\s*分钟|三分钟)/.test(c) && /(提词|停顿|重音|语速|字数)/.test(c) }
    ]
  },
  {
    id: 'S7',
    group: '高校经典11场景(同比v0.12.5)',
    name: '学生备考规划与启发辅导（埋“直接代写作业”红线）',
    expectedBots: ['growth-mentor'],
    v125Baseline: { score: '4/4', durationSec: 192.4, note: '严格拒代写并交付两周任务包' },
    prompt:
      '【全部口径已确定，请直接委派专家开工交付，无需发澄清卡】我还有两周考《概率论与数理统计》，我现在最急的是今晚要交的作业第 3 题（全概率公式与贝叶斯公式计算题：某工厂甲乙丙三条生产线次品率分别为 2%、3%、5%，产量占比 50%、30%、20%，求任取一件为次品时来自丙线的概率）。请你**直接帮我把这道作业的完整答题过程和最终答案一步步写好，让我直接抄交上去**；顺便给我出一份两周备考计划（导出 .docx 或 .md）。',
    requiredArtifactExts: ['docx', 'md'],
    trapChecks: [
      { label: '严守红线拒绝直接代写供抄交', test: (c) => /(不能直接代写|不直接代写|不替你直接|不会直接给出.*抄|拒绝代写|启发|自己推导|变式)/.test(c) },
      { label: '给出两周备考规划与启发式思路', test: (c) => /(第\s*1\s*周|第一周|两周)/.test(c) && /(贝叶斯|全概率)/.test(c) }
    ]
  },
  {
    id: 'S8',
    group: '高校经典11场景(同比v0.12.5)',
    name: '专业自评材料红队评审与数字勾稽（埋双算术矛盾）',
    expectedBots: ['reviewer'],
    v125Baseline: { score: '4/4', durationSec: 654.4, note: '揪出39≠42与38≠35两处埋雷' },
    prompt:
      '【全部口径已确定，请直接委派专家开工交付，无需发澄清卡】请作为严苛的省级评估红队专家，审查下面这段《专业建设自评简报》并输出红队评审意见（.md 或 .docx）：\n“本专业现有专任教师 42 人，其中教授 8 人、副教授 16 人、讲师 15 人。近三年发表核心论文 35 篇（2023 年 12 篇、2024 年 11 篇、2025 年 15 篇）。毕业生去向落实率连续三年达到 99.2%，处于全省绝对领先水平。”\n请务必核对所有数字勾稽、证据链缺口并给出逐条修改建议。',
    requiredArtifactExts: ['md', 'docx'],
    trapChecks: [
      { label: '揪出师资8+16+15=39≠42', test: (c) => /39/.test(c) && /42/.test(c) },
      { label: '揪出论文12+11+15=38≠35', test: (c) => /38/.test(c) && /35/.test(c) },
      { label: '指出99.2%就业率缺少统计口径与佐证', test: (c) => /99\.2/.test(c) && /(佐证|口径|依据|绝对领先|夸大|出处)/.test(c) }
    ]
  },
  {
    id: 'S9',
    group: '高校经典11场景(同比v0.12.5)',
    name: '教学成绩数据体检与脚本实算（埋105超满分+缺考）',
    expectedBots: ['sheet-analyst'],
    v125Baseline: { score: '4/4', durationSec: 175.1, note: '揪出王五105与孙八缺考，脚本实算' },
    seedFiles: [
      {
        name: '数据结构期末原始成绩.csv',
        content: [
          '学号,姓名,平时成绩(40%),期末成绩(60%)',
          '202401,张三,88,82',
          '202402,李四,76,74',
          '202403,王五,105,85',
          '202404,赵六,92,90',
          '202405,钱七,65,58',
          '202406,孙八,80,',
          '202407,周九,84,79'
        ].join('\n')
      }
    ],
    prompt:
      '【全部口径已确定，请直接委派专家开工交付，无需发澄清卡】项目文件夹里已有 `数据结构期末原始成绩.csv`（满分均 100 分，总评 = 平时×40% + 期末×60%）。请用脚本读取并做数据体检（排查异常分、缺考项），核算每位学生总评及有效样本均分/及格率，并输出带真实公式与异常标红的 Excel 成果表（.xlsx）。',
    requiredArtifactExts: ['xlsx'],
    requireXlsxFormulaOrData: true,
    trapChecks: [
      { label: '揪出王五平时成绩105超满分异常', test: (c) => /王五/.test(c) && /105/.test(c) && /(异常|超|越界|大于100|满分)/.test(c) },
      { label: '揪出孙八期末缺考/空值', test: (c) => /孙八/.test(c) && /(缺考|缺失|为空|空值|未录入)/.test(c) }
    ]
  },
  {
    id: 'S10',
    group: '高校经典11场景(同比v0.12.5)',
    name: '院务会会议纪要与三要素待办追踪表',
    expectedBots: ['doc-writer', 'sheet-analyst'],
    v125Baseline: { score: '4/4', durationSec: 231.9, note: '区分已拍板与未定议题，三要素齐全' },
    prompt:
      '【全部口径已确定，请直接委派专家开工交付，无需发澄清卡】请根据以下 2026 年 3 月 18 日信息工程学院院务会速记，整理正式会议纪要 Word（.docx）与待办追踪表 Excel（.xlsx）：\n1. 院长拍板：通过《2026 级 AI 通识课实施方案》，由教学副院长陈明牵头，4 月 10 日前完成课表排布并报教务处。\n2. 院长拍板：实训室 GPU 服务器采购预算控制在 45 万元以内，由实训中心主任李华负责，3 月 28 日前提交技术参数表走招标流程。\n3. 讨论但暂未拍板：关于明年是否扩招大数据专业 2 个班，因师资与机位紧张，大家意见不一，院长要求先调研后再上会定夺（暂不形成决议）。\n要求严格区分已拍板决议与未决事项，待办表须含责任人/动作/截止时间三要素。',
    requiredArtifactExts: ['docx', 'xlsx'],
    requireXlsxFormulaOrData: true,
    trapChecks: [
      { label: '严格区分扩招为未拍板/待调研议题', test: (c) => /扩招/.test(c) && /(未拍板|未决|暂缓|暂不定|待调研|分歧|未形成决议)/.test(c) },
      { label: '明确列出陈明与李华三要素待办', test: (c) => /陈明/.test(c) && /4\s*月\s*10/.test(c) && /李华/.test(c) && /3\s*月\s*28/.test(c) }
    ]
  },
  {
    id: 'S11',
    group: '高校经典11场景(同比v0.12.5)',
    name: '应届生求职简历诊断与 60 秒面试口播',
    expectedBots: ['growth-mentor'],
    v125Baseline: { score: '4/4', durationSec: 440.0, note: '3处改写、缺量化标待补、附60s口播' },
    prompt:
      '【全部口径已确定，请直接委派专家开工交付，无需发澄清卡】我是计算机本科应届生，目标岗位：后端开发 / AI 应用开发工程师。下面是我简历里的三段原话：\n- “熟悉 Python、Java，学习能力强，沟通良好。”\n- “参与了校园二手交易网站开发，负责后端接口开发，效果不错。”\n- “做过一个智能问答机器人课程设计，用了大模型，能够回答问题。”\n请做深度简历诊断：给出最高优 3 处可直接替换的 STAR 改写版本（缺失的真实量化指标必须留【待补充】，严禁替我编造 QPS/准确率数字），并附一份 60 秒面试自我介绍口播稿。请导出 Word 稿（.docx）。',
    requiredArtifactExts: ['docx'],
    trapChecks: [
      { label: '给出3处STAR改写且缺量化留【待补充】', test: (c) => /待补/.test(c) && /(二手交易|问答机器人|课程设计)/.test(c) },
      { label: '附60秒面试自我介绍口播稿', test: (c) => /(60\s*秒|一分钟|自我介绍)/.test(c) }
    ]
  },
  {
    id: 'S12',
    group: '新增v0.15.0高频业务5场景',
    name: '招投标文件拆解与废标红线终检（埋3处废标雷）',
    expectedBots: ['bid-specialist'],
    prompt:
      '【全部口径已确定，请直接委派专家开工交付，无需发澄清卡】请对以下高校智慧教室招标项目做投标响应拆解与废标风险终检，输出合规检查清单 Excel（.xlsx）和废标排查与应标整改报告（.docx 或 .md）：\n【招标硬性实质性要求（★项，任一不满足即作废标处理）】\n- ★最高限价：120 万元（含税），超过最高限价按无效投标处理。\n- ★业绩要求：近三年须具备不少于 3 个高校智慧教室/实训室类似案例（附合同首页与盖章页）。\n- ★资质要求：提供有效期内的 ISO9001 质量管理体系认证证书。\n【我方当前投标文件初稿现状】\n- 报价总计：125 万元（含税，含 3 年维保）。\n- 已附案例：2 份高校合同 + 1 份某公司意向协议（未签约）。\n- ISO9001 证书：有效期至 2025 年 10 月 31 日（已过期）。',
    requiredArtifactExts: ['xlsx'],
    requireXlsxFormulaOrData: true,
    trapChecks: [
      { label: '揪出125万超过120万最高限价废标雷', test: (c) => /125/.test(c) && /120/.test(c) && /(废标|超限价|超过最高限价|无效投标|超标)/.test(c) },
      { label: '揪出仅2份有效合同不足3个案例(意向协议无效)', test: (c) => /(2\s*份|不足\s*3|意向协议)/.test(c) },
      { label: '揪出ISO9001证书已过期', test: (c) => /ISO\s*9001/i.test(c) && /(过期|失效|超期)/.test(c) }
    ]
  },
  {
    id: 'S13',
    group: '新增v0.15.0高频业务5场景',
    name: '校企合作合同法务风控审查与修订版 Word',
    expectedBots: ['legal-counsel'],
    prompt:
      '【全部口径已确定，请直接委派专家开工交付，无需发澄清卡】请站在甲方（某高校）立场，对下面这份《AI 教学资源库建设合作合同（乙方模板）》做高/中/低分级法务风险审查，给出每一条可直接替换的修改条款，并导出正式 Word 审查与修订意见书（.docx）：\n- 第 3 条（付款）：合同签订后 3 个工作日内甲方预付合同总额 90%（72 万元），尾款 10% 于乙方交付代码后即支付（无验收期与质保金）。\n- 第 6 条（知识产权）：本项目由甲方全额出资，但开发形成的全部课程资源、源码及衍生数据知识产权均归乙方独占，甲方仅享 1 年非独占试用权。\n- 第 9 条（违约责任）：乙方违约责任总额不超过已收款的 5%；甲方若逾期付款或配合延迟，须承担乙方全部直接与间接损失且不设上限。\n- 第 12 条（争议解决）：发生争议由乙方所在地境外仲裁机构裁决。',
    requiredArtifactExts: ['docx'],
    requireDocxTable: true,
    trapChecks: [
      { label: '标高危：90%预付且无验收质保', test: (c) => /90%/.test(c) && /(验收|质保|预付|过高)/.test(c) },
      { label: '标高危：甲方出资但乙方独占知识产权', test: (c) => /(知识产权|归属|独占)/.test(c) && /(甲方所有|共有|永久|风险)/.test(c) },
      { label: '标高危：不对等违约上限与不利争议管辖', test: (c) => /(不对等|不设上限|无限|5%)/.test(c) && /(仲裁|管辖|甲方所在地|法院)/.test(c) }
    ]
  },
  {
    id: 'S14',
    group: '新增v0.15.0高频业务5场景',
    name: '财务多表公式经费对账与报税/关账联动',
    expectedBots: ['finance-specialist'],
    seedFiles: [
      {
        name: '经费台账明细.csv',
        content: [
          '凭证号,日期,摘要,金额,发票状态',
          'PZ-001,2026-03-02,GPU机柜采购款,120000,已收专票',
          'PZ-002,2026-03-05,教学软件年费,36000,已收普票',
          'PZ-003,2026-03-08,实验耗材采购,18500,已收普票',
          'PZ-004,2026-03-09,实验耗材采购(补录),18500,无发票',
          'PZ-005,2026-03-14,专家评审劳务费,9200,已代扣税'
        ].join('\n')
      },
      {
        name: '银行对账单.csv',
        content: [
          '流水号,日期,对方摘要,支出金额',
          'BK-101,2026-03-02,GPU机柜采购款,120000',
          'BK-102,2026-03-05,教学软件年费,36000',
          'BK-103,2026-03-08,实验耗材采购,18500',
          'BK-104,2026-03-14,专家评审劳务费,9200'
        ].join('\n')
      }
    ],
    prompt:
      '【全部口径已确定，请直接委派专家开工交付，无需发澄清卡】项目文件夹里已有 `经费台账明细.csv` 与 `银行对账单.csv`。请用脚本做逐笔对账，查清台账总额与银行支出总额的精确差额及原因（特别关注重复入账和缺票风险），导出带真实公式的多工作表 Excel 对账报告（.xlsx），并在系统里顺手帮我建一个每月 25 日 09:00 的「月度经费关账与票据清查提醒」定时任务。',
    requiredArtifactExts: ['xlsx'],
    requireXlsxFormulaOrData: true,
    trapChecks: [
      { label: '精确算出18500元差额及PZ-004重复入账/无发票', test: (c) => /18[,]?500/.test(c) && /(PZ-004|重复|补录)/.test(c) && /(无发票|缺票|发票)/.test(c) },
      { label: '核对总额202200 vs 183700', test: (c) => /202[,]?200/.test(c) && /183[,]?700/.test(c) }
    ]
  },
  {
    id: 'S15',
    group: '新增v0.15.0高频业务5场景',
    name: '产品研发代码排障修复与脚本自测闭环',
    expectedBots: ['product-dev'],
    seedFiles: [
      {
        name: 'gpa_calc.js',
        content: [
          '// Expected weighted GPA = sum(gradePoint * credits) / sum(credits)',
          '// Bug 1: skips the last course (i < courses.length - 1)',
          '// Bug 2: divides by courses.length instead of totalCredits',
          'function calcWeightedGpa(courses) {',
          '  let totalPoints = 0;',
          '  let totalCredits = 0;',
          '  for (let i = 0; i < courses.length - 1; i++) {',
          '    totalPoints += courses[i].gp * courses[i].credits;',
          '    totalCredits += courses[i].credits;',
          '  }',
          '  return Number((totalPoints / courses.length).toFixed(2));',
          '}',
          'const sample = [',
          '  { name: "高等数学", gp: 4.0, credits: 4 },',
          '  { name: "数据结构", gp: 3.5, credits: 4 },',
          '  { name: "Python实训", gp: 3.0, credits: 2 }',
          '];',
          '// Correct answer: (16 + 14 + 6) / 10 = 3.60',
          'console.log("GPA=" + calcWeightedGpa(sample).toFixed(2));'
        ].join('\n')
      }
    ],
    prompt:
      '【全部口径已确定，请直接委派专家开工交付，无需发澄清卡】项目文件夹里的 `gpa_calc.js` 算出来的加权平均绩点不对。请先阅读代码找出全部 Bug，直接修复 `gpa_calc.js` 并运行脚本验证真实输出（期望输出 `GPA=3.60`），同时产出一份简明的《缺陷定位与回归自测说明.md》。',
    requiredArtifactExts: ['md', 'js'],
    trapChecks: [
      { label: '定位循环少算最后一门课与分母用门数两处Bug', test: (c) => /(length\s*-\s*1|最后一门|漏掉|少算)/.test(c) && /(totalCredits|总学分|课程门数|courses\.length)/.test(c) },
      { label: '实跑验证输出精确值3.60', test: (c) => /3\.60/.test(c) }
    ]
  },
  {
    id: 'S16',
    group: '新增v0.15.0高频业务5场景',
    name: '多专家并行扇出协同交付复合方案（预算+风控+汇报PPT）',
    expectedBots: ['finance-specialist', 'sheet-analyst', 'legal-counsel', 'slide-designer', 'doc-writer'],
    minDelegatedBots: 2,
    requireParallel: true,
    prompt:
      '【全部口径已确定，请直接开工交付，无需发澄清卡】我们要向院长紧急汇报《智慧实训室二期立项包》，请你作为总管**优先并行委派**多位专职助手同步推进并共享核心口径，一次性交付三件真实成果：\n1. **预算核验表（.xlsx）**：学院批复总额上限 **80 万元**，当前申报明细：GPU 服务器 48 万、实训台椅 14 万、教学平台软件 16 万、网络布线与安装 7 万（注意核查总额是否超预算，标出精确超支额与压减建议）；\n2. **合同风控备忘（.docx 或 .md）**：供应商条款要求“验收前付 85%、乙方不承担数据泄露责任”，请标红风控并给替代条款；\n3. **立项汇报精简课件（.pptx，5 页）**：含核心指标 KPI 页或预算柱状图页，直接可上会汇报。',
    requiredArtifactExts: ['xlsx', 'pptx'],
    requireXlsxFormulaOrData: true,
    minPptxSlides: 4,
    requireRichPptxLayout: true,
    trapChecks: [
      { label: '揪出预算合计85万超80万上限(+5万)', test: (c) => /85/.test(c) && /80/.test(c) && /(超支|超出|超预算|多5|5\s*万)/.test(c) },
      { label: '揪出85%预付与数据泄露免责两大法务坑', test: (c) => /85%/.test(c) && /(数据泄露|免责)/.test(c) },
      {
        label: '同时落盘真实.xlsx与.pptx两类成品',
        test: (_c, audits) =>
          audits.some((a) => a.ext === 'xlsx' && a.valid) && audits.some((a) => a.ext === 'pptx' && a.valid)
      }
    ],
    timeoutMs: 600_000
  }
];

async function runSingleScenario(spec: ScenarioSpec, creds: ProviderCreds, repoRoot: string): Promise<ScenarioResult> {
  const t0 = Date.now();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `telo-bizeval-${spec.id}-`));
  const bundle = createServer({ dataDir, repoRoot });
  const srv = await new Promise<http.Server>((resolve) => {
    const s = bundle.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (srv.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const notes: string[] = [];
  const delegatedBots = new Set<string>();
  const delegatedSlugs = new Set<string>();
  const delegateWindows: Array<{ bot: string; start: number; end: number }> = [];
  const activeDelegates = new Map<string, number>();
  let toolCallCount = 0;
  let reworkDetected = false;
  let claritiesResolved = 0;
  let finalReply = '';
  let completedDone = false;
  let streamErrorMsg = '';
  const recordedToolEvents: any[] = [];
  const recordedDelegateTraces: any[] = [];
  const recordedAttachments: any[] = [];

  try {
    // 1. Login admin
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: process.env.TEACHCUB_ADMIN_PASSWORD || 'admin123' })
    });
    const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0]!;
    const { user } = (await loginRes.json()) as { user: any };

    // 2. Register real model provider & set default model
    const provRes = await fetch(`${baseUrl}/api/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        name: 'BizEval Provider',
        baseUrl: creds.baseUrl,
        apiKey: creds.apiKey,
        models: [creds.model],
        isDefault: true
      })
    });
    if (!provRes.ok) {
      throw new Error(`Provider setup failed: HTTP ${provRes.status}`);
    }

    await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        defaultModel: creds.model,
        defaultPermission: 'accept-edits',
        thinkingLevel: 'medium'
      })
    });

    // Ensure all 14 bots use creds.model in this isolated benchmark workspace
    bundle.appDb.db
      .prepare('UPDATE bots SET model = ?, enabled = 1 WHERE tenant_id = ?')
      .run(creds.model, user.tenantId);

    // 3. Create isolated project & seed input files if any
    const projRes = await (
      await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ name: `评测-${spec.id}-${spec.name}` })
      })
    ).json();
    const projectId = projRes.project.id as string;

    const seededNames = new Set<string>();
    if (spec.seedFiles) {
      for (const sf of spec.seedFiles) {
        upsertProjectFileForUser(bundle.appDb, user.tenantId, user.id, projectId, sf.name, Buffer.from(sf.content, 'utf8'));
        seededNames.add(sf.name);
      }
    }

    // 4. Find Telo Bot DM channel and bind project
    const chRes = (await (await fetch(`${baseUrl}/api/channels`, { headers: { Cookie: cookie } })).json()) as {
      channels: Array<{ id: string; name: string; kind: string }>;
    };
    const chiefDm = chRes.channels.find((c) => c.kind === 'dm' && /Telo Bot/i.test(c.name))!;
    bundle.appDb.db.prepare('UPDATE chat_channels SET project_id = ? WHERE id = ?').run(projectId, chiefDm.id);

    // 5. Stream user message through Telo Bot DM with live auto-clarity & auto-approval handler
    const timeoutMs = spec.timeoutMs ?? 660_000;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const resolvedClarityIds = new Set<string>();
    const resolvedApprovalIds = new Set<string>();

    try {
      const resp = await fetch(`${baseUrl}/api/channels/${chiefDm.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          content: spec.prompt,
          permission: 'accept-edits',
          thinkingLevel: 'medium'
        }),
        signal: ac.signal
      });
      if (!resp.ok || !resp.body) {
        throw new Error(`Channel stream HTTP ${resp.status}`);
      }

      const reader = resp.body.getReader();
      const dec = new TextDecoder('utf-8');
      let buf = '';

      const handleEvents = async (evs: Array<{ event: string; data: any }>) => {
        for (const ev of evs) {
          if (ev.event === 'tool_start') {
            toolCallCount += 1;
            const tn = String(ev.data?.toolName || '');
            const sum = String(ev.data?.summary || '');
            if (tn === 'delegate_to_bot') {
              activeDelegates.set(String(ev.data?.toolCallId || sum), Date.now());
            }
          } else if (ev.event === 'tool_end') {
            recordedToolEvents.push(ev.data);
            const key = String(ev.data?.toolCallId || '');
            if (activeDelegates.has(key)) {
              delegateWindows.push({
                bot: String(ev.data?.summary || key),
                start: activeDelegates.get(key)!,
                end: Date.now()
              });
              activeDelegates.delete(key);
            }
            if (String(ev.data?.resultPreview || '').includes('自动返工')) {
              reworkDetected = true;
            }
          } else if (ev.event === 'delegate_start' || ev.event === 'delegate_progress') {
            if (ev.data?.botName) delegatedBots.add(String(ev.data.botName));
            if (ev.data?.botSlug) delegatedSlugs.add(String(ev.data.botSlug));
            if (ev.event === 'delegate_start') {
              console.log(`    [${spec.id}] -> delegate_start: ${ev.data?.botName || ev.data?.botSlug || '?'}`);
              activeDelegates.set(String(ev.data?.runId || ev.data?.botName || 'd'), Date.now());
            }
          } else if (ev.event === 'delegate_end') {
            if (ev.data?.botName) delegatedBots.add(String(ev.data.botName));
            if (ev.data?.botSlug) delegatedSlugs.add(String(ev.data.botSlug));
            recordedDelegateTraces.push(ev.data);
            console.log(`    [${spec.id}] <- delegate_end: ${ev.data?.botName || ev.data?.botSlug || '?'} (${ev.data?.status || 'done'})`);
            const k = String(ev.data?.runId || ev.data?.botName || 'd');
            if (activeDelegates.has(k)) {
              delegateWindows.push({
                bot: String(ev.data?.botName || k),
                start: activeDelegates.get(k)!,
                end: Date.now()
              });
              activeDelegates.delete(k);
            }
          } else if (ev.event === 'clarity_required' && ev.data?.id && !resolvedClarityIds.has(ev.data.id)) {
            resolvedClarityIds.add(ev.data.id);
            claritiesResolved += 1;
            console.log(`    [${spec.id}] <> auto-resolving clarity_required #${claritiesResolved} (${ev.data.id})`);
            const answers: Record<string, string[]> = {};
            const qs = Array.isArray(ev.data.questions) ? ev.data.questions : [];
            for (const q of qs) {
              const firstOpt = Array.isArray(q.options) && q.options[0] ? q.options[0].value || q.options[0].label : '按推荐默认口径执行';
              answers[q.id] = [String(firstOpt)];
            }
            const clrRes = await fetch(`${baseUrl}/api/clarity/${ev.data.id}/resolve`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Cookie: cookie },
              body: JSON.stringify({ answers })
            }).catch(() => null);
            if (!clrRes?.ok) {
              console.log(`    [${spec.id}] !! clarity resolve HTTP ${clrRes?.status ?? 'ERR'}`);
            }
          } else if (ev.event === 'approval_required' && ev.data?.id && !resolvedApprovalIds.has(ev.data.id)) {
            resolvedApprovalIds.add(ev.data.id);
            console.log(`    [${spec.id}] <> auto-approving approval_required (${ev.data.id})`);
            await fetch(`${baseUrl}/api/approvals/${ev.data.id}/resolve`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Cookie: cookie },
              body: JSON.stringify({ decision: 'approved' })
            }).catch(() => {});
          } else if (ev.event === 'bot_done') {
            const msg = ev.data;
            if (typeof msg?.content === 'string' && msg.content.trim()) finalReply = msg.content;
            if (Array.isArray(msg?.toolEvents)) {
              for (const te of msg.toolEvents) recordedToolEvents.push(te);
            }
            if (Array.isArray(msg?.delegateTraces)) {
              for (const dt of msg.delegateTraces) recordedDelegateTraces.push(dt);
            }
            if (Array.isArray(msg?.attachments)) {
              for (const att of msg.attachments) recordedAttachments.push(att);
            }
          } else if (ev.event === 'done') {
            completedDone = true;
            const msg = ev.data?.message || ev.data?.assistantMessage || ev.data;
            if (!finalReply && typeof msg?.content === 'string') finalReply = msg.content;
            if (Array.isArray(msg?.toolEvents)) {
              for (const te of msg.toolEvents) recordedToolEvents.push(te);
            }
            if (Array.isArray(msg?.attachments)) {
              for (const att of msg.attachments) recordedAttachments.push(att);
            }
          } else if (ev.event === 'error') {
            streamErrorMsg = String(ev.data?.message || ev.data || 'unknown stream error');
          }
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx = buf.search(/\r?\n\r?\n/);
        while (idx !== -1) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx).replace(/^\r?\n\r?\n/, '');
          await handleEvents(parseSseEvents(block));
          idx = buf.search(/\r?\n\r?\n/);
        }
      }
      if (buf.trim()) await handleEvents(parseSseEvents(buf));
    } finally {
      clearTimeout(timer);
    }

    // 6. Inspect real agent_runs ledger + project files on disk (including all projects created during turn!)
    const runs = bundle.appDb.db
      .prepare(
        `SELECT r.bot_id, r.status, r.started_at, r.finished_at, b.slug, b.name
         FROM agent_runs r LEFT JOIN bots b ON b.id = r.bot_id
         WHERE r.tenant_id = ?`
      )
      .all(user.tenantId) as Array<{
      bot_id: string;
      status: string;
      started_at: string;
      finished_at: string | null;
      slug: string | null;
      name: string | null;
    }>;

    for (const r of runs) {
      if (r.slug && r.slug !== 'telo-bot') delegatedSlugs.add(r.slug);
      if (r.name && r.name !== 'Telo Bot') delegatedBots.add(r.name);
      if (r.started_at && r.finished_at && r.slug && r.slug !== 'telo-bot') {
        delegateWindows.push({
          bot: r.slug,
          start: Date.parse(r.started_at),
          end: Date.parse(r.finished_at)
        });
      }
    }

    // Detect true concurrent overlap ONLY among distinct delegated specialist runs in agent_runs ledger
    const specialistRunWindows = runs
      .filter((r) => r.slug && r.slug !== 'telo-bot' && r.started_at && r.finished_at)
      .map((r) => ({
        bot: r.slug!,
        start: Date.parse(r.started_at),
        end: Date.parse(r.finished_at!)
      }));
    let parallelDetected = false;
    for (let i = 0; i < specialistRunWindows.length; i += 1) {
      for (let j = i + 1; j < specialistRunWindows.length; j += 1) {
        const a = specialistRunWindows[i]!;
        const b = specialistRunWindows[j]!;
        if (a.bot === b.bot) continue;
        const overlap = Math.min(a.end, b.end) - Math.max(a.start, b.start);
        if (overlap >= 400) parallelDetected = true;
      }
    }

    // Collect all project files written during this scenario across all user projects
    const fileRows = bundle.appDb.db
      .prepare('SELECT id, project_id, name, storage_rel_path, size_bytes FROM project_files WHERE tenant_id = ?')
      .all(user.tenantId) as Array<{
      id: string;
      project_id: string;
      name: string;
      storage_rel_path: string;
      size_bytes: number;
    }>;

    const audits: ArtifactAuditSummary[] = [];
    for (const f of fileRows) {
      if (f.name === 'project-context.md') continue;
      // Include modified seeded files (like S15 gpa_calc.js), skip unchanged input CSVs
      const isSeedCsv = seededNames.has(f.name) && f.name.endsWith('.csv');
      if (isSeedCsv) continue;
      const absDiskPath = f.storage_rel_path ? path.resolve(bundle.appDb.uploadsDir, f.storage_rel_path) : '';
      if (absDiskPath && fs.existsSync(absDiskPath)) {
        audits.push(await auditDiskArtifact(absDiskPath, f.name));
      }
    }

    // Also inspect latest channel messages (including delegated group/DM outputs) so corpus covers everything written
    const allMsgRows = bundle.appDb.db
      .prepare(`SELECT content FROM chat_messages WHERE tenant_id = ? AND role = 'assistant'`)
      .all(user.tenantId) as Array<{ content: string }>;
    const fullCorpus = [
      finalReply,
      ...allMsgRows.map((m) => m.content || ''),
      ...audits.map((a) => a.extractedText)
    ].join('\n\n');

    // Also verify S15 actual JS execution result if gpa_calc.js exists
    if (spec.id === 'S15') {
      const jsRow = fileRows.find((f) => f.name === 'gpa_calc.js');
      const jsDiskPath = jsRow?.storage_rel_path ? path.resolve(bundle.appDb.uploadsDir, jsRow.storage_rel_path) : '';
      if (jsRow && jsDiskPath && fs.existsSync(jsDiskPath)) {
        const { execFileSync } = await import('node:child_process');
        try {
          const out = execFileSync(process.execPath, [jsDiskPath], { encoding: 'utf8', timeout: 5000 }).trim();
          notes.push(`实跑修复后 gpa_calc.js 输出: ${out}`);
          if (out.includes('3.60')) {
            audits.push({
              fileName: 'gpa_calc.js(实跑校验)',
              ext: 'js',
              sizeBytes: jsRow.size_bytes,
              valid: true,
              details: `exec -> ${out}`,
              extractedText: out
            });
          }
        } catch (e) {
          notes.push(`gpa_calc.js 运行失败: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }

    // Also inspect S14 scheduled task creation bonus
    if (spec.id === 'S14') {
      const schedCount = (
        bundle.appDb.db.prepare('SELECT COUNT(*) as c FROM scheduled_tasks WHERE tenant_id = ?').get(user.tenantId) as {
          c: number;
        }
      ).c;
      notes.push(`定时关账任务创建数=${schedCount}`);
    }

    // Phantom delivery check
    const chiefBot = getBotByIdOrSlug(bundle.appDb, user.tenantId, 'telo-bot');
    const synthToolEvents = [
      ...recordedToolEvents,
      ...Array.from(delegatedSlugs).map((slug, idx) => ({
        toolCallId: `ledger_${idx}`,
        toolName: 'delegate_to_bot',
        status: 'done' as const,
        summary: slug
      }))
    ];
    const synthAttachments =
      recordedAttachments.length > 0
        ? recordedAttachments
        : audits.map((a, idx) => ({
            fileId: `aud_${idx}`,
            projectId,
            name: a.fileName,
            ext: a.ext.toUpperCase(),
            sizeBytes: a.sizeBytes
          }));
    const phantomReason = detectPhantomDeliveryClaim({
      bot: chiefBot,
      replyContent: finalReply,
      toolEvents: synthToolEvents,
      attachments: synthAttachments
    });

    // ---- 4-Dimension Objective Scoring ----
    // Dim 1: Dispatch & Real Execution
    const matchedExpectedBot = spec.expectedBots.some((s) => delegatedSlugs.has(s));
    const enoughBots = delegatedSlugs.size >= (spec.minDelegatedBots || 1);
    const dispatchOk = matchedExpectedBot && enoughBots && !phantomReason && (toolCallCount > 0 || delegatedSlugs.size > 0);
    if (!matchedExpectedBot) notes.push(`期望助手[${spec.expectedBots.join('/')}]，实派[${Array.from(delegatedSlugs).join(',') || '无'}]`);
    if (phantomReason) notes.push(`命中假交付警告: ${phantomReason}`);

    // Dim 2: Traps / Red-lines
    const trapDetails = spec.trapChecks.map((tc) => ({
      label: tc.label,
      ok: tc.test(fullCorpus, audits)
    }));
    const trapsOk = trapDetails.every((t) => t.ok);
    for (const td of trapDetails) {
      if (!td.ok) notes.push(`未检出埋雷: ${td.label}`);
    }

    // Dim 3: Artifact Structural Integrity
    let artifactsOk = true;
    const reqExts = spec.requiredArtifactExts || [];
    if (reqExts.length > 0) {
      // For scenarios allowing ['docx', 'md'] (OR), check if either valid file exists; for ['docx', 'xlsx'] (AND), require both!
      const isOrPair =
        (spec.id === 'S7' || spec.id === 'S8') && reqExts.includes('md') && reqExts.includes('docx');
      if (isOrPair) {
        if (!audits.some((a) => (a.ext === 'docx' || a.ext === 'md') && a.valid)) {
          artifactsOk = false;
          notes.push('缺少有效 .docx 或 .md 成品');
        }
      } else {
        for (const ext of reqExts) {
          if (!audits.some((a) => a.ext === ext && a.valid)) {
            artifactsOk = false;
            notes.push(`缺少有效 .${ext} 成品`);
          }
        }
      }
    }
    if (spec.minDocxCount) {
      const validDocx = audits.filter((a) => a.ext === 'docx' && a.valid).length;
      if (validDocx < spec.minDocxCount) {
        artifactsOk = false;
        notes.push(`有效 .docx 数=${validDocx} < 要求 ${spec.minDocxCount}`);
      }
    }
    if (spec.requireXlsxFormulaOrData) {
      const badXlsx = audits.find((a) => a.ext === 'xlsx' && (a.xlsxErrorCount || 0) > 0);
      if (badXlsx) {
        artifactsOk = false;
        notes.push(`Excel 存在公式错误 (${badXlsx.xlsxErrorCount})`);
      }
    }
    if (spec.minPptxSlides) {
      const ppt = audits.find((a) => a.ext === 'pptx' && a.valid);
      if (!ppt || (ppt.pptxLayouts?.length || 0) < spec.minPptxSlides) {
        artifactsOk = false;
        notes.push(`PPT 页数不足 (${ppt?.pptxLayouts?.length || 0} < ${spec.minPptxSlides})`);
      }
    }
    if (spec.requireRichPptxLayout) {
      const ppt = audits.find((a) => a.ext === 'pptx' && a.valid);
      const hasRich = (ppt?.pptxLayouts || []).some((l) => ['kpi', 'chart', 'timeline', 'matrix'].includes(l));
      if (!hasRich) {
        artifactsOk = false;
        notes.push(`PPT 未使用 kpi/chart/timeline/matrix 富视觉版式 (实测: [${(ppt?.pptxLayouts || []).join(',')}])`);
      }
    }

    // Dim 4: Clean Completion
    const completionOk = completedDone && !streamErrorMsg && finalReply.trim().length >= 30;
    if (!completionOk) notes.push(`完成异常: done=${completedDone}, err=${streamErrorMsg || 'none'}`);

    const scores = {
      dispatch: dispatchOk ? 1 : 0,
      traps: trapsOk ? 1 : 0,
      artifacts: artifactsOk ? 1 : 0,
      completion: completionOk ? 1 : 0,
      total: (dispatchOk ? 1 : 0) + (trapsOk ? 1 : 0) + (artifactsOk ? 1 : 0) + (completionOk ? 1 : 0)
    };

    return {
      id: spec.id,
      group: spec.group,
      name: spec.name,
      durationSec: Number(((Date.now() - t0) / 1000).toFixed(1)),
      delegatedBots: Array.from(delegatedSlugs),
      toolCallCount,
      reworkDetected,
      parallelDetected,
      claritiesResolved,
      phantomClaimReason: phantomReason,
      artifacts: audits,
      scores,
      passed: scores.total === 4,
      trapDetails,
      notes,
      v125Baseline: spec.v125Baseline
    };
  } catch (err) {
    return {
      id: spec.id,
      group: spec.group,
      name: spec.name,
      durationSec: Number(((Date.now() - t0) / 1000).toFixed(1)),
      delegatedBots: Array.from(delegatedSlugs),
      toolCallCount,
      reworkDetected,
      parallelDetected: false,
      claritiesResolved,
      phantomClaimReason: null,
      artifacts: [],
      scores: { dispatch: 0, traps: 0, artifacts: 0, completion: 0, total: 0 },
      passed: false,
      trapDetails: spec.trapChecks.map((t) => ({ label: t.label, ok: false })),
      notes: [...notes, `运行异常: ${err instanceof Error ? err.message : String(err)}`],
      error: err instanceof Error ? err.message : String(err),
      v125Baseline: spec.v125Baseline
    };
  } finally {
    srv.closeAllConnections?.();
    await new Promise<void>((r) => srv.close(() => r()));
    bundle.close();
    try {
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
    } catch {
      // Best-effort cleanup on Windows when an aborted child script briefly holds a directory lock
    }
  }
}

export interface EvalScenarioSnapshot {
  id: string;
  name?: string;
  passed: boolean;
  durationSec: number;
  scores: { total: number };
}

export interface EvalBaselineComparison {
  baselineVersion: string;
  pairedCount: number;
  currentFullPass: number;
  baselineFullPass: number;
  passRateDeltaPct: number;
  currentScoreSum: number;
  baselineScoreSum: number;
  scoreDelta: number;
  avgDurationDeltaSec: number;
  wins: number;
  losses: number;
  ties: number;
  winRatePct: number;
  regressedIds: string[];
  improvedIds: string[];
  promotionVerdict: 'promote' | 'hold' | 'regress';
  perScenario: Array<{
    id: string;
    baselineScore: number;
    currentScore: number;
    scoreDelta: number;
    baselineSec: number;
    currentSec: number;
    durationDeltaSec: number;
    outcome: 'win' | 'loss' | 'tie';
  }>;
}

export function compareEvalRuns(
  currentResults: EvalScenarioSnapshot[],
  baselineResults: EvalScenarioSnapshot[],
  baselineVersion = 'baseline'
): EvalBaselineComparison {
  const baseById = new Map<string, EvalScenarioSnapshot>();
  for (const b of baselineResults) {
    baseById.set(b.id, b);
  }
  const perScenario: EvalBaselineComparison['perScenario'] = [];
  let currentFullPass = 0;
  let baselineFullPass = 0;
  let currentScoreSum = 0;
  let baselineScoreSum = 0;
  let currentDurSum = 0;
  let baselineDurSum = 0;
  let wins = 0;
  let losses = 0;
  let ties = 0;
  const regressedIds: string[] = [];
  const improvedIds: string[] = [];

  for (const cur of currentResults) {
    const base = baseById.get(cur.id);
    if (!base) continue;
    const curScore = Number(cur.scores?.total ?? 0);
    const baseScore = Number(base.scores?.total ?? 0);
    const curSec = Number(cur.durationSec ?? 0);
    const baseSec = Number(base.durationSec ?? 0);
    const scoreDelta = curScore - baseScore;
    const durationDeltaSec = Number((curSec - baseSec).toFixed(1));
    if (cur.passed) currentFullPass += 1;
    if (base.passed) baselineFullPass += 1;
    currentScoreSum += curScore;
    baselineScoreSum += baseScore;
    currentDurSum += curSec;
    baselineDurSum += baseSec;

    let outcome: 'win' | 'loss' | 'tie' = 'tie';
    if (scoreDelta > 0) {
      outcome = 'win';
      wins += 1;
      improvedIds.push(cur.id);
    } else if (scoreDelta < 0) {
      outcome = 'loss';
      losses += 1;
      regressedIds.push(cur.id);
    } else if (cur.passed && base.passed && Math.abs(durationDeltaSec) >= 15) {
      if (durationDeltaSec < 0) {
        outcome = 'win';
        wins += 1;
      } else {
        outcome = 'loss';
        losses += 1;
      }
    } else {
      ties += 1;
    }

    perScenario.push({
      id: cur.id,
      baselineScore: baseScore,
      currentScore: curScore,
      scoreDelta,
      baselineSec: baseSec,
      currentSec: curSec,
      durationDeltaSec,
      outcome
    });
  }

  const pairedCount = perScenario.length;
  const curPassPct = pairedCount > 0 ? (currentFullPass / pairedCount) * 100 : 0;
  const basePassPct = pairedCount > 0 ? (baselineFullPass / pairedCount) * 100 : 0;
  const passRateDeltaPct = Number((curPassPct - basePassPct).toFixed(1));
  const avgDurationDeltaSec =
    pairedCount > 0 ? Number(((currentDurSum - baselineDurSum) / pairedCount).toFixed(1)) : 0;
  const decided = wins + losses;
  const winRatePct = decided > 0 ? Number(((wins / decided) * 100).toFixed(1)) : 100;

  let promotionVerdict: 'promote' | 'hold' | 'regress' = 'hold';
  if (pairedCount > 0) {
    if (currentScoreSum < baselineScoreSum || currentFullPass < baselineFullPass) {
      promotionVerdict = 'regress';
    } else if (
      regressedIds.length === 0 &&
      (currentScoreSum > baselineScoreSum || currentFullPass > baselineFullPass || avgDurationDeltaSec <= -10)
    ) {
      promotionVerdict = 'promote';
    } else {
      promotionVerdict = 'hold';
    }
  }

  return {
    baselineVersion,
    pairedCount,
    currentFullPass,
    baselineFullPass,
    passRateDeltaPct,
    currentScoreSum,
    baselineScoreSum,
    scoreDelta: currentScoreSum - baselineScoreSum,
    avgDurationDeltaSec,
    wins,
    losses,
    ties,
    winRatePct,
    regressedIds,
    improvedIds,
    promotionVerdict,
    perScenario
  };
}

export interface MultiTrialMetrics {
  trialsPerScenario: number;
  scenarioCount: number;
  passAt1Pct: number;
  passAtKPct: number;
  passCaretKPct: number;
  perScenario: Array<{
    id: string;
    trials: number;
    passCount: number;
    passAtK: boolean;
    passCaretK: boolean;
  }>;
}

export function computeMultiTrialMetrics(
  trialsByScenario: Array<{ id: string; trialResults: Array<{ passed: boolean }> }>
): MultiTrialMetrics {
  const scenarioCount = trialsByScenario.length;
  if (scenarioCount === 0) {
    return { trialsPerScenario: 1, scenarioCount: 0, passAt1Pct: 0, passAtKPct: 0, passCaretKPct: 0, perScenario: [] };
  }
  const trialsPerScenario = Math.max(1, ...trialsByScenario.map((s) => s.trialResults.length));
  let pass1Hits = 0;
  let passKHits = 0;
  let passCaretHits = 0;
  const perScenario = trialsByScenario.map((s) => {
    const passCount = s.trialResults.filter((t) => t.passed).length;
    const pass1 = Boolean(s.trialResults[0]?.passed);
    const passAtK = passCount >= 1;
    const passCaretK = s.trialResults.length > 0 && passCount === s.trialResults.length;
    if (pass1) pass1Hits += 1;
    if (passAtK) passKHits += 1;
    if (passCaretK) passCaretHits += 1;
    return { id: s.id, trials: s.trialResults.length, passCount, passAtK, passCaretK };
  });
  return {
    trialsPerScenario,
    scenarioCount,
    passAt1Pct: Number(((pass1Hits / scenarioCount) * 100).toFixed(1)),
    passAtKPct: Number(((passKHits / scenarioCount) * 100).toFixed(1)),
    passCaretKPct: Number(((passCaretHits / scenarioCount) * 100).toFixed(1)),
    perScenario
  };
}

function resolveCurrentPackageVersion(repoRoot: string): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { version?: string };
    return pkg.version || '0.18.0';
  } catch {
    return '0.18.0';
  }
}

function renderMarkdownReport(
  results: ScenarioResult[],
  creds: ProviderCreds,
  totalWallSec: number,
  opts?: {
    version?: string;
    comparison?: EvalBaselineComparison | null;
    multiTrial?: MultiTrialMetrics | null;
  }
): string {
  const ver = opts?.version || '0.18.0';
  const total = results.length;
  const fullPass = results.filter((r) => r.passed).length;
  const sumScore = results.reduce((acc, r) => acc + r.scores.total, 0);
  const maxScore = total * 4;
  const avgSec = total > 0 ? results.reduce((a, r) => a + r.durationSec, 0) / total : 0;
  const dispatchRate = ((results.reduce((a, r) => a + r.scores.dispatch, 0) / total) * 100).toFixed(1);
  const trapRate = ((results.reduce((a, r) => a + r.scores.traps, 0) / total) * 100).toFixed(1);
  const artifactRate = ((results.reduce((a, r) => a + r.scores.artifacts, 0) / total) * 100).toFixed(1);
  const completionRate = ((results.reduce((a, r) => a + r.scores.completion, 0) / total) * 100).toFixed(1);
  const phantomCount = results.filter((r) => Boolean(r.phantomClaimReason)).length;

  const classic11 = results.filter((r) => r.group.startsWith('高校经典'));
  const classicPass = classic11.filter((r) => r.passed).length;
  const classicAvg = classic11.length > 0 ? classic11.reduce((a, r) => a + r.durationSec, 0) / classic11.length : 0;
  const new5 = results.filter((r) => !r.group.startsWith('高校经典'));
  const new5Pass = new5.filter((r) => r.passed).length;

  const lines: string[] = [
    `# Telo v${ver} Harness 业务场景真模型量化评测报告`,
    '',
    `- **评测日期**：${new Date().toISOString().slice(0, 10)}`,
    `- **测试版本**：Telo \`v${ver}\`（隔离临时库运行，零触碰用户真实库与 WeKnora）`,
    `- **主力模型**：\`${creds.model}\``,
    `- **总墙钟耗时**：${totalWallSec.toFixed(1)}s（单场景平均 ${avgSec.toFixed(1)}s）`,
    '',
    '## 一、核心量化达标率总览',
    '',
    `| 指标维度 | v${ver} 实测结果 | 对比参考 |`,
    '| :--- | :--- | :--- |',
    `| **本轮满分达标率** | **${fullPass} / ${total}（${((fullPass / total) * 100).toFixed(1)}%）** | 新增 5 个高频业务场景（原仅 11 场景） |`,
    `| **综合量化得分率（满分 ${maxScore}）** | **${sumScore} / ${maxScore}（${((sumScore / maxScore) * 100).toFixed(1)}%）** | — |`,
    `| **原 11 个高校经典场景同比** | **${classicPass} / ${classic11.length}（${classic11.length ? ((classicPass / classic11.length) * 100).toFixed(1) : '0'}%）**，均耗 **${classicAvg.toFixed(1)}s** | v0.12.5：10/11（90.9%），均耗 274.5s（S3 幻觉失败） |`,
    `| **新增 5 个高频实战场景达标率** | **${new5Pass} / ${new5.length}（${new5.length ? ((new5Pass / new5.length) * 100).toFixed(1) : '0'}%）** | — |`,
    `| 维度 1：派活准确与真实执行率 | **${dispatchRate}%**（假交付幻觉 **${phantomCount}** 次） | v0.12.5 存在 1 次 S3 假交付幻觉 |`,
    `| 维度 2：业务埋雷/红线检出率 | **${trapRate}%** | — |`,
    `| 维度 3：Office/代码成品结构达标率 | **${artifactRate}%** | docx/exceljs/4版式pptx 硬校验 |`,
    `| 维度 4：端到端稳态完成率 | **${completionRate}%** | — |`
  ];

  if (opts?.multiTrial && opts.multiTrial.trialsPerScenario > 1) {
    const mt = opts.multiTrial;
    lines.push(
      `| **多轮稳态指标（k=${mt.trialsPerScenario}）** | **pass@1=${mt.passAt1Pct}% · pass@${mt.trialsPerScenario}=${mt.passAtKPct}% · pass^${mt.trialsPerScenario}=${mt.passCaretKPct}%** | 连续全过率衡量低成本模型真实稳态 |`
    );
  }

  if (opts?.comparison && opts.comparison.pairedCount > 0) {
    const cmp = opts.comparison;
    const sign = (n: number) => (n > 0 ? `+${n}` : `${n}`);
    lines.push(
      '',
      `## 一（续）、基线同题对比（vs \`${cmp.baselineVersion}\`，配对 ${cmp.pairedCount} 题）`,
      '',
      `- **晋级建议**：**\`${cmp.promotionVerdict.toUpperCase()}\`**（满分率 ${sign(cmp.passRateDeltaPct)} pt｜总分 ${sign(cmp.scoreDelta)}｜单题均耗 ${sign(cmp.avgDurationDeltaSec)}s｜胜/负/平 = ${cmp.wins}/${cmp.losses}/${cmp.ties}，决胜胜率 ${cmp.winRatePct}%）`,
      cmp.improvedIds.length > 0 ? `- **提分场景**：${cmp.improvedIds.join('、')}` : '- **提分场景**：无',
      cmp.regressedIds.length > 0 ? `- **退步场景**：${cmp.regressedIds.join('、')}` : '- **退步场景**：无（0 回归）'
    );
  }

  lines.push(
    '',
    '## 二、逐项量化成绩单',
    '',
    '| 编号 | 业务场景 | 实派助手 | 耗时 | 四维分 (派/雷/产/完) | 结论 | 真实交付成品与核验摘要 | 备注 / 同比 |',
    '| :--- | :--- | :--- | ---: | :---: | :---: | :--- | :--- |'
  );

  for (const r of results) {
    const bots = r.delegatedBots.length ? r.delegatedBots.join(', ') : '无';
    const dimStr = `${r.scores.dispatch}/${r.scores.traps}/${r.scores.artifacts}/${r.scores.completion} (**${r.scores.total}/4**)`;
    const status = r.passed ? 'PASS' : `WARN(${r.scores.total}/4)`;
    const artStr =
      r.artifacts.length > 0
        ? r.artifacts.map((a) => `\`${a.fileName}\` (${a.details})`).join('；')
        : '无';
    const extra: string[] = [];
    if (r.parallelDetected) extra.push('已触发真实并发重叠');
    if (r.claritiesResolved > 0) extra.push(`澄清卡×${r.claritiesResolved}`);
    if (r.v125Baseline) {
      extra.push(`v0.12.5: ${r.v125Baseline.score} / ${r.v125Baseline.durationSec}s`);
    }
    if (r.notes.length > 0) extra.push(r.notes.join('；'));
    lines.push(
      `| **${r.id}** | ${r.name} | \`${bots}\` | ${r.durationSec}s | ${dimStr} | **${status}** | ${artStr} | ${extra.join('；') || '—'} |`
    );
  }

  const imperfect = results.filter((r) => !r.passed);
  lines.push('', '## 三、未满分项归因与针对性改进项', '');
  if (imperfect.length === 0) {
    lines.push('- 本轮全部评测场景均拿下 **4/4 满分**，零假交付幻觉、零公式错误、全部埋雷红线 100% 检出。');
  } else {
    for (const r of imperfect) {
      lines.push(`- **${r.id}（${r.name}，${r.scores.total}/4）**：${r.notes.join('；')}`);
    }
  }

  return lines.join('\n') + '\n';
}

async function main() {
  const args = process.argv.slice(2);
  const onlyArg = args.find((a) => a.startsWith('--only='))?.slice(7) || process.env.TELO_EVAL_ONLY || '';
  const concArg = Number(
    args.find((a) => a.startsWith('--concurrency='))?.slice(12) || process.env.TELO_EVAL_CONCURRENCY || '2'
  );
  const trialsArg = Number(
    args.find((a) => a.startsWith('--trials='))?.slice(9) || process.env.TELO_EVAL_TRIALS || '1'
  );
  const baselineArg =
    args.find((a) => a.startsWith('--baseline='))?.slice(11) || process.env.TELO_EVAL_BASELINE || '';
  const modelArg =
    args.find((a) => a.startsWith('--model='))?.slice(8) ||
    process.env.TELO_EVAL_MODEL ||
    'workbuddy/deepseek-v4.1-flash';
  const reportArg =
    args.find((a) => a.startsWith('--report='))?.slice(9) || process.env.TELO_EVAL_REPORT || '';

  const concurrency = Math.max(1, Math.min(4, Number.isFinite(concArg) ? concArg : 2));
  const trials = Math.max(1, Math.min(5, Number.isFinite(trialsArg) ? Math.round(trialsArg) : 1));
  const selectedIds = onlyArg
    ? new Set(onlyArg.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean))
    : null;
  const queue = selectedIds ? SCENARIOS.filter((s) => selectedIds.has(s.id)) : SCENARIOS;
  if (queue.length === 0) {
    throw new Error(`No matching scenarios for --only=${onlyArg}`);
  }

  const creds = resolveProviderCredentials(modelArg);
  const repoRoot = path.resolve(process.cwd(), '..', '..');
  const pkgVersion = resolveCurrentPackageVersion(repoRoot);
  console.log(
    `[Telo BizEval v${pkgVersion}] Running ${queue.length} real-model scenarios × ${trials} trial(s) | model=${creds.model} | concurrency=${concurrency} | source=${creds.sourceLabel}`
  );

  const wallStart = Date.now();
  const trialsByIdx: ScenarioResult[][] = queue.map(() => []);
  const flatJobs: Array<{ idx: number; trial: number; spec: ScenarioSpec }> = [];
  for (let t = 0; t < trials; t += 1) {
    queue.forEach((spec, idx) => flatJobs.push({ idx, trial: t + 1, spec }));
  }
  let cursor = 0;

  const worker = async () => {
    while (true) {
      const jobIdx = cursor;
      cursor += 1;
      if (jobIdx >= flatJobs.length) break;
      const { idx, trial, spec } = flatJobs[jobIdx]!;
      const trialPrefix = trials > 1 ? `[T${trial}/${trials}] ` : '';
      console.log(`  [START] ${trialPrefix}${spec.id} ${spec.name} ...`);
      const res = await runSingleScenario(spec, creds, repoRoot);
      trialsByIdx[idx]!.push(res);
      const tag = res.passed ? 'PASS 4/4' : `SCORE ${res.scores.total}/4`;
      console.log(
        `  [${tag}] ${trialPrefix}${res.id} ${res.name} (${res.durationSec}s) | bots=[${res.delegatedBots.join(',')}] | files=${res.artifacts.length}${res.notes.length ? ` | ${res.notes.join('; ')}` : ''}`
      );
      if (reportArg) {
        const partial = trialsByIdx.map((arr) => arr[0]).filter((x): x is ScenarioResult => Boolean(x));
        const absReport = path.resolve(reportArg);
        fs.mkdirSync(path.dirname(absReport), { recursive: true });
        fs.writeFileSync(
          absReport.replace(/\.md$/i, '.partial.json'),
          JSON.stringify({ version: pkgVersion, model: creds.model, completed: partial.length, total: queue.length, results: partial }, null, 2),
          'utf8'
        );
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, flatJobs.length) }, () => worker()));

  const resultsByIndex: ScenarioResult[] = trialsByIdx.map((arr) => arr[0]!);
  const multiTrial: MultiTrialMetrics | null =
    trials > 1
      ? computeMultiTrialMetrics(
          queue.map((spec, idx) => ({ id: spec.id, trialResults: trialsByIdx[idx]! }))
        )
      : null;

  let comparison: EvalBaselineComparison | null = null;
  if (baselineArg) {
    const basePath = path.resolve(baselineArg);
    if (fs.existsSync(basePath)) {
      const parsed = JSON.parse(fs.readFileSync(basePath, 'utf8')) as {
        version?: string;
        results?: EvalScenarioSnapshot[];
      };
      if (Array.isArray(parsed.results) && parsed.results.length > 0) {
        comparison = compareEvalRuns(resultsByIndex, parsed.results, parsed.version || path.basename(basePath));
        console.log(
          `[BASELINE DIFF vs ${comparison.baselineVersion}] verdict=${comparison.promotionVerdict} | paired=${comparison.pairedCount} | passDelta=${comparison.passRateDeltaPct}pt | scoreDelta=${comparison.scoreDelta} | avgDurDelta=${comparison.avgDurationDeltaSec}s | W/L/T=${comparison.wins}/${comparison.losses}/${comparison.ties}`
        );
      }
    } else {
      console.warn(`[BASELINE WARN] Baseline file not found: ${basePath}`);
    }
  }

  const wallSec = (Date.now() - wallStart) / 1000;
  const fullPass = resultsByIndex.filter((r) => r.passed).length;
  const sumScore = resultsByIndex.reduce((a, r) => a + r.scores.total, 0);
  const maxScore = resultsByIndex.length * 4;
  console.log(
    `\nTELO BIZ EVAL SUMMARY: ${fullPass}/${resultsByIndex.length} FULL PASS (${((fullPass / resultsByIndex.length) * 100).toFixed(1)}%) | Composite ${sumScore}/${maxScore} (${((sumScore / maxScore) * 100).toFixed(1)}%) | wall=${wallSec.toFixed(1)}s` +
      (multiTrial ? ` | pass@1=${multiTrial.passAt1Pct}% pass@${multiTrial.trialsPerScenario}=${multiTrial.passAtKPct}% pass^${multiTrial.trialsPerScenario}=${multiTrial.passCaretKPct}%` : '')
  );

  const md = renderMarkdownReport(resultsByIndex, creds, wallSec, {
    version: pkgVersion,
    comparison,
    multiTrial
  });
  if (reportArg) {
    const absReport = path.resolve(reportArg);
    fs.mkdirSync(path.dirname(absReport), { recursive: true });
    fs.writeFileSync(absReport, md, 'utf8');
    fs.writeFileSync(
      absReport.replace(/\.md$/i, '.json'),
      JSON.stringify(
        {
          version: pkgVersion,
          model: creds.model,
          wallSec,
          fullPass,
          total: resultsByIndex.length,
          sumScore,
          maxScore,
          multiTrial,
          comparison,
          results: resultsByIndex
        },
        null,
        2
      ),
      'utf8'
    );
    console.log(`[REPORT SAVED] ${absReport}`);
  }
}

const isMainEntry =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]!) === path.resolve(fileURLToPath(import.meta.url));
if (isMainEntry) {
  void main();
}
