import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import type {
  CreateKbRequest,
  KbCitationResolveResponse,
  KbEngineStatusDTO,
  KbFileContentResponse,
  KbFileDTO,
  KbModelSlot,
  KbRebuildVectorsResponse,
  KbScope,
  KbSearchHitDTO,
  KnowledgeBaseDTO,
  UpdateKbEngineRequest,
  UpdateKbRequest
} from '@teachcub/shared';
import type { AppDatabase } from './db.js';
import type { AuthedRequest } from './auth.js';
import { maskApiKey, newId } from './crypto.js';
import { readProjectFileBufferForUser } from './files.js';
import { canUserAccessSharedKb } from './admin.js';
import {
  countMeaningfulChars,
  decodeTextBufferSmart,
  extractDocumentTextAsync,
  extractDocumentTextSync,
  extractEmbeddedImagesFromOfficeZip,
  extractEmbeddedJpegsFromPdf
} from './doc-extract.js';

/**
 * HARD ISOLATION GUARD:
 * TeachCub ONLY reads/writes knowledge bases recorded in its own `knowledge_bases` table.
 * Existing personal/work KBs in the host WeKnora instance are strictly denylisted and NEVER
 * listed, queried, modified, or deleted by TeachCub under any circumstance.
 */
const PROTECTED_EXTERNAL_KB_IDS = new Set([
  '7d30f2c8-e61c-49de-bbc2-a9fb2f2e6a46', // 个人信息
  'e3fa05d2-9160-4fa1-baf7-43401a32a0d5', // 工作
  '02c50190-d699-4c39-b4dd-c4b14bb2a75b', // 学习收藏
  '051715e4-5b66-4e17-8090-ecd224f0aa32'  // 待整理
]);

interface KbRow {
  id: string;
  tenant_id: string;
  user_id: string;
  name: string;
  description: string;
  scope: string;
  external_kb_id: string | null;
  engine: string;
  created_at: string;
  updated_at: string;
  file_count?: number;
}

interface KbFileRow {
  id: string;
  tenant_id: string;
  user_id: string;
  kb_id: string;
  name: string;
  file_type: string;
  ext: string;
  size_bytes: number;
  uploader_name: string;
  storage_rel_path: string;
  external_doc_id: string | null;
  chunk_count: number;
  status: string;
  updated_at: string;
}

interface KbChunkRow {
  id: string;
  kb_id: string;
  kb_name?: string;
  file_id: string;
  file_name: string;
  chunk_index: number;
  content: string;
}

interface EngineConfigRow {
  tenant_id: string;
  base_url: string;
  api_key_enc: string;
  updated_at: string;
}

function sanitizeKbFileName(raw: string): string {
  const base = path.basename(raw.replace(/\\/g, '/')).trim();
  const clean = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
  if (!clean || clean === '.' || clean === '..') {
    throw new Error('文件名无效');
  }
  return clean;
}

function getFileTypeLabel(ext: string): string {
  const e = ext.toLowerCase();
  if (e === '.md' || e === '.markdown') return 'Markdown';
  if (e === '.docx' || e === '.doc') return 'Word 文档';
  if (e === '.pdf') return 'PDF 文档';
  if (e === '.xlsx' || e === '.xls' || e === '.csv') return '电子表格';
  if (e === '.pptx' || e === '.ppt') return '演示文稿';
  if (e === '.png' || e === '.jpg' || e === '.jpeg' || e === '.webp') return '图片文档';
  if (e === '.txt') return '纯文本';
  if (e === '.json') return 'JSON 数据';
  return e ? e.slice(1).toUpperCase() : '文档';
}

const VLM_IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp'
};

export function extractTextForIndexing(fileName: string, buffer: Buffer): string {
  return extractDocumentTextSync(fileName, buffer);
}

export async function extractTextForIndexingAsync(fileName: string, buffer: Buffer): Promise<string> {
  return extractDocumentTextAsync(fileName, buffer);
}

function findNaturalChunkSplitIndex(text: string, targetMax: number): number {
  if (text.length <= targetMax) return text.length;
  const minPos = Math.max(Math.floor(targetMax * 0.56), 80);
  // 1. Prefer paragraph or line boundary
  const nlIdx = text.lastIndexOf('\n', targetMax);
  if (nlIdx >= minPos) return nlIdx + 1;
  // 2. Prefer Chinese/English sentence terminator
  for (let i = targetMax; i >= minPos; i -= 1) {
    const ch = text[i - 1];
    if (ch === '。' || ch === '；' || ch === '！' || ch === '？' || ch === ';' || ch === '!' || ch === '?') {
      return i;
    }
    if (ch === '.' && (i === text.length || /\s/.test(text[i] || ''))) {
      return i;
    }
  }
  // 3. Fallback to comma/space boundary
  for (let i = targetMax; i >= minPos; i -= 1) {
    const ch = text[i - 1];
    if (ch === '，' || ch === '、' || ch === ',' || ch === ' ') {
      return i;
    }
  }
  return targetMax;
}

function sliceCleanOverlapTail(text: string, overlap: number): string {
  if (overlap <= 0 || text.length <= overlap) return text.trim();
  let start = text.length - overlap;
  // Advance slightly to avoid starting mid-sentence if a clean line/sentence boundary is right nearby
  const searchEnd = Math.min(text.length - 20, start + Math.floor(overlap * 0.35));
  for (let i = start; i < searchEnd; i += 1) {
    const ch = text[i];
    if (ch === '\n' || ch === '。' || ch === '；' || ch === '！' || ch === '？') {
      start = i + 1;
      break;
    }
  }
  return text.slice(start).trim();
}

export function chunkText(text: string, maxChars = 760, overlap = 100): string[] {
  const cleaned = text.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChars) return [cleaned];

  const paragraphs = cleaned.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
  const chunks: string[] = [];
  let current = '';

  for (const para of paragraphs) {
    if (current && current.length + para.length + 2 > maxChars) {
      chunks.push(current.trim());
      const tail = sliceCleanOverlapTail(current, overlap);
      current = tail ? `${tail}\n\n${para}` : para;
    } else {
      current = current ? `${current}\n\n${para}` : para;
    }
    while (current.length > maxChars * 1.35) {
      const splitAt = findNaturalChunkSplitIndex(current, maxChars);
      const head = current.slice(0, splitAt).trim();
      if (head) chunks.push(head);
      const stepBack = Math.min(overlap, Math.floor(splitAt * 0.35));
      const nextStart = Math.max(1, splitAt - stepBack);
      const rest = current.slice(nextStart).trim();
      if (rest.length >= current.length) {
        current = current.slice(splitAt).trim();
      } else {
        current = rest;
      }
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

export function normalizeFileMatchText(raw: string): string {
  let out = String(raw || '').trim();
  // Normalize full-width ASCII characters (e.g. （） -> ()) and full-width spaces
  out = out.replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
  out = out.replace(/\u3000/g, ' ');
  out = out.replace(/^[《「『"'【\[]+|[》」』"'】\]]+$/g, '').trim();
  out = out.replace(/\.(?:pdf|docx?|xlsx?|pptx?|markdown|md|txt|csv|html?|json|xml|ya?ml)$/i, '');
  return out
    .toLowerCase()
    .replace(/[\s_\-—–·•]+/g, '')
    .trim();
}

export function stitchKbChunks(
  chunks: Array<{ chunk_index: number; content: string }>
): { fullText: string; ranges: Map<number, { start: number; end: number }> } {
  const ranges = new Map<number, { start: number; end: number }>();
  if (chunks.length === 0) return { fullText: '', ranges };

  let fullText = chunks[0]!.content;
  ranges.set(chunks[0]!.chunk_index, { start: 0, end: fullText.length });

  for (let i = 1; i < chunks.length; i += 1) {
    const cur = chunks[i]!.content;
    if (!cur) {
      ranges.set(chunks[i]!.chunk_index, { start: fullText.length, end: fullText.length });
      continue;
    }
    const maxOverlap = Math.min(260, fullText.length, cur.length);
    let matchedOverlap = 0;
    // Direct suffix-prefix overlap check (exact match from longest candidate down to 10 chars)
    for (let len = maxOverlap; len >= 10; len -= 1) {
      if (fullText.endsWith(cur.slice(0, len))) {
        matchedOverlap = len;
        break;
      }
    }
    // Also handle case where overlap tail was trimmed before `\n\n`
    if (matchedOverlap === 0 && maxOverlap >= 14) {
      const trimmedPrev = fullText.trimEnd();
      const maxTrimOv = Math.min(220, trimmedPrev.length, cur.length);
      for (let len = maxTrimOv; len >= 12; len -= 1) {
        if (trimmedPrev.endsWith(cur.slice(0, len))) {
          const tailWs = fullText.length - trimmedPrev.length;
          const chunkStart = trimmedPrev.length - len;
          const rest = cur.slice(len).replace(/^\n+/, '\n');
          if (tailWs > 0) fullText = trimmedPrev;
          fullText += rest;
          ranges.set(chunks[i]!.chunk_index, { start: chunkStart, end: fullText.length });
          matchedOverlap = -1;
          break;
        }
      }
    }
    if (matchedOverlap === -1) continue;

    if (matchedOverlap > 0) {
      const chunkStart = fullText.length - matchedOverlap;
      fullText += cur.slice(matchedOverlap);
      ranges.set(chunks[i]!.chunk_index, { start: chunkStart, end: fullText.length });
    } else {
      const sep = fullText.endsWith('\n') || cur.startsWith('\n') ? '\n' : '\n\n';
      const chunkStart = fullText.length + sep.length;
      fullText += sep + cur;
      ranges.set(chunks[i]!.chunk_index, { start: chunkStart, end: fullText.length });
    }
  }

  return { fullText, ranges };
}

function tokenizeQuery(q: string): string[] {
  const norm = q.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const terms = new Set<string>();
  for (const word of norm.split(/\s+/).filter(Boolean)) {
    if (word.length >= 2) terms.add(word);
    // Chinese character bigrams for accurate Chinese keyword matching without external segmenters
    if (/[\u4e00-\u9fa5]/.test(word) && word.length > 2) {
      for (let i = 0; i < word.length - 1; i++) {
        terms.add(word.slice(i, i + 2));
      }
    }
  }
  return Array.from(terms);
}

function scoreChunk(content: string, query: string, terms: string[], fileName = ''): number {
  const lc = content.toLowerCase();
  let score = 0;
  let contentHits = 0;
  const trimmedQ = query.trim().toLowerCase();
  if (trimmedQ.length >= 2 && lc.includes(trimmedQ)) {
    let freq = 0;
    let pos = 0;
    while (freq < 6) {
      const idx = lc.indexOf(trimmedQ, pos);
      if (idx === -1) break;
      freq += 1;
      pos = idx + trimmedQ.length;
    }
    score += 8 + Math.min(3.2, Math.max(0, freq - 1) * 0.8);
    contentHits += 2;
  }
  for (const t of terms) {
    if (lc.includes(t)) {
      score += t.length >= 3 ? 2.2 : 1.2;
      contentHits += 1;
    }
  }
  if (fileName && contentHits > 0) {
    const fnLower = fileName.replace(/\.[^.]+$/, '').toLowerCase();
    for (const t of terms) {
      if (fnLower.includes(t)) {
        score += t.length >= 3 ? 1.8 : 0.9;
      }
    }
  }
  return Number(score.toFixed(2));
}

// ============================================================================
// v0.10.0: Native SQLite Hybrid Vector KB (Embedding / Rerank / VLM)
// Compatible with public cloud APIs (with API Key) & keyless campus boxes
// (Ollama / vLLM / Xinference where api_key is empty).
// ============================================================================

interface KbModelConfigRow {
  slot: string;
  enabled: number;
  provider_name: string;
  base_url: string;
  model: string;
  api_key_enc: string;
}

interface KbModelSlotRuntime {
  slot: KbModelSlot;
  providerName: string;
  baseUrl: string;
  model: string;
  apiKey: string;
}

const EMBEDDING_BATCH_SIZE = 16;
const EMBEDDING_TIMEOUT_MS = 15_000;
const RERANK_TIMEOUT_MS = 15_000;
const VLM_TIMEOUT_MS = 30_000;
const VLM_MAX_BYTES = 12 * 1024 * 1024;
const VECTOR_SIM_MIN_THRESHOLD = 0.15;

function safeDecryptKbSecret(appDb: AppDatabase, enc: string): string {
  if (!enc) return '';
  try {
    return appDb.secretBox.decrypt(enc);
  } catch {
    return '';
  }
}

function getUserKbModelSlot(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  slot: KbModelSlot
): KbModelSlotRuntime | null {
  const row = appDb.db
    .prepare(
      `SELECT slot, enabled, provider_name, base_url, model, api_key_enc
       FROM kb_model_configs
       WHERE tenant_id = ? AND user_id = ? AND slot = ?`
    )
    .get(tenantId, userId, slot) as unknown as KbModelConfigRow | undefined;

  if (!row || Number(row.enabled) !== 1) return null;
  const baseUrl = (row.base_url || '').trim().replace(/\/+$/, '');
  const model = (row.model || '').trim();
  if (!baseUrl || !model) return null;
  const apiKey = row.api_key_enc ? safeDecryptKbSecret(appDb, row.api_key_enc).trim() : '';

  return {
    slot,
    providerName: (row.provider_name || '').trim(),
    baseUrl,
    model,
    apiKey
  };
}

function buildOpenAiCompatibleUrl(
  baseUrl: string,
  endpoint: '/embeddings' | '/rerank' | '/chat/completions'
): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (clean.toLowerCase().endsWith(endpoint)) {
    return clean;
  }
  if (/\/v\d+(?:alpha|beta)?$/i.test(clean)) {
    return `${clean}${endpoint}`;
  }
  return `${clean}/v1${endpoint}`;
}

function buildModelAuthHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }
  return headers;
}

export function encodeFloat32Blob(vec: number[]): Buffer {
  const buf = Buffer.allocUnsafe(vec.length * 4);
  for (let i = 0; i < vec.length; i++) {
    buf.writeFloatLE(vec[i]!, i * 4);
  }
  return buf;
}

export function decodeFloat32Blob(blob: unknown, expectedDims?: number): Float32Array | null {
  if (!(blob instanceof Uint8Array)) return null;
  if (blob.byteLength < 4 || blob.byteLength % 4 !== 0) return null;
  const count = blob.byteLength / 4;
  if (expectedDims !== undefined && count !== expectedDims) return null;
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = view.getFloat32(i * 4, true);
  }
  return out;
}

const DECODED_VEC_CACHE = new Map<string, Float32Array>();
const DECODED_VEC_CACHE_MAX = 25000;

function decodeFloat32BlobCached(cacheKey: string, blob: unknown, expectedDims?: number): Float32Array | null {
  const hit = DECODED_VEC_CACHE.get(cacheKey);
  if (hit && (expectedDims === undefined || hit.length === expectedDims)) return hit;
  const decoded = decodeFloat32Blob(blob, expectedDims);
  if (decoded) {
    if (DECODED_VEC_CACHE.size >= DECODED_VEC_CACHE_MAX) {
      const oldestKey = DECODED_VEC_CACHE.keys().next().value;
      if (oldestKey) DECODED_VEC_CACHE.delete(oldestKey);
    }
    DECODED_VEC_CACHE.set(cacheKey, decoded);
  }
  return decoded;
}

function normalizeUrlOrigin(rawUrl: string): string {
  try {
    return new URL(rawUrl).origin.toLowerCase();
  } catch {
    return '';
  }
}

function validateExternalEngineUrl(
  rawUrl: string
): { ok: true; normalized: string } | { ok: false; error: string } {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return { ok: false, error: '服务地址不能为空' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: '服务地址格式无效，请使用 http:// 或 https:// 开头的完整地址' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: '仅允许 http:// 或 https:// 协议的服务地址' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: '服务地址中不允许内嵌账号或密码，请通过密钥字段单独配置' };
  }
  return { ok: true, normalized: trimmed };
}

function fetchCandidateChunksForKeywordSearch(
  appDb: AppDatabase,
  tenantId: string,
  allowedIds: string[],
  rawQuery: string,
  terms: string[],
  limit = 400
): KbChunkRow[] {
  if (allowedIds.length === 0) return [];
  const placeholders = allowedIds.map(() => '?').join(',');
  const cleanTerms = Array.from(
    new Set(
      [rawQuery.trim().toLowerCase(), ...terms.map((t) => t.trim().toLowerCase())].filter(
        (t) => t.length >= 2
      )
    )
  ).slice(0, 16);
  if (cleanTerms.length === 0) return [];

  const longTerms = cleanTerms.filter((t) => t.length >= 3);
  const shortTerms = cleanTerms.filter((t) => t.length === 2);
  const seen = new Map<string, KbChunkRow>();

  // 1. Sub-millisecond SQLite FTS5 trigram index lookup for terms >= 3 chars
  if (longTerms.length > 0) {
    try {
      const ftsExpr = longTerms
        .slice(0, 10)
        .map((t) => `"${t.replace(/"/g, '""')}"`)
        .join(' OR ');
      const ftsRows = appDb.db
        .prepare(
          `SELECT c.*
           FROM kb_chunks_fts f
           JOIN kb_chunks c ON c.id = f.chunk_id
           WHERE kb_chunks_fts MATCH ?
             AND c.tenant_id = ?
             AND c.kb_id IN (${placeholders})
           LIMIT ?`
        )
        .all(ftsExpr, tenantId, ...allowedIds, limit) as unknown as KbChunkRow[];
      for (const r of ftsRows) seen.set(r.id, r);
    } catch {
      // Fall through cleanly to SQL instr prefilter if FTS5 table is unavailable
    }
  }

  // 2. Indexed SQL instr prefilter for 2-char CJK terms (or fallback when FTS5 yields 0 hits)
  const instrTerms = seen.size === 0 ? cleanTerms.slice(0, 10) : shortTerms.slice(0, 8);
  if (instrTerms.length > 0 && seen.size < limit) {
    const conds = instrTerms
      .map(() => '(instr(lower(content), ?) > 0 OR instr(lower(file_name), ?) > 0)')
      .join(' OR ');
    const params: Array<string | number> = [tenantId, ...allowedIds];
    for (const t of instrTerms) {
      params.push(t, t);
    }
    params.push(limit);
    const sqlRows = appDb.db
      .prepare(
        `SELECT * FROM kb_chunks
         WHERE tenant_id = ? AND kb_id IN (${placeholders}) AND (${conds})
         LIMIT ?`
      )
      .all(...params) as unknown as KbChunkRow[];
    for (const r of sqlRows) {
      if (!seen.has(r.id)) seen.set(r.id, r);
    }
  }

  return Array.from(seen.values());
}

export function cosineSimilarity(a: Float32Array | number[], b: Float32Array | number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const av = a[i]!;
    const bv = b[i]!;
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  if (normA <= 0 || normB <= 0) return 0;
  const sim = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return Number.isFinite(sim) ? sim : 0;
}

async function requestEmbeddingsBatch(
  cfg: KbModelSlotRuntime,
  inputs: string[]
): Promise<number[][] | null> {
  if (inputs.length === 0) return [];
  if (cfg.baseUrl.startsWith('mock://')) return null;

  const url = buildOpenAiCompatibleUrl(cfg.baseUrl, '/embeddings');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EMBEDDING_TIMEOUT_MS);
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: buildModelAuthHeaders(cfg.apiKey),
      body: JSON.stringify({
        model: cfg.model,
        input: inputs.map((t) => t.slice(0, 6000))
      }),
      signal: controller.signal
    });
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      data?: Array<{ index?: number; embedding?: unknown }>;
      embeddings?: unknown[];
    };

    let vectors: number[][] = [];
    if (Array.isArray(json?.data) && json.data.length > 0) {
      const sorted = [...json.data].sort(
        (a, b) => (typeof a.index === 'number' ? a.index : 0) - (typeof b.index === 'number' ? b.index : 0)
      );
      vectors = sorted.map((item) => (Array.isArray(item.embedding) ? (item.embedding as number[]) : []));
    } else if (Array.isArray(json?.embeddings) && json.embeddings.length > 0) {
      vectors = json.embeddings.map((item) => (Array.isArray(item) ? (item as number[]) : []));
    }

    if (vectors.length !== inputs.length) return null;
    for (const v of vectors) {
      if (!Array.isArray(v) || v.length === 0 || typeof v[0] !== 'number' || !Number.isFinite(v[0])) {
        return null;
      }
    }
    return vectors;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function embedAndStoreChunks(
  appDb: AppDatabase,
  tenantId: string,
  kbId: string,
  cfg: KbModelSlotRuntime,
  chunks: Array<{ id: string; fileId: string; content: string }>
): Promise<{ embedded: number; failed: number }> {
  if (chunks.length === 0) return { embedded: 0, failed: 0 };

  const upsert = appDb.db.prepare(
    `INSERT INTO kb_chunk_embeddings
     (chunk_id, tenant_id, kb_id, file_id, model, dims, vector_blob, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(chunk_id) DO UPDATE SET
       model = excluded.model,
       dims = excluded.dims,
       vector_blob = excluded.vector_blob,
       updated_at = excluded.updated_at`
  );

  let embedded = 0;
  let failed = 0;

  for (let start = 0; start < chunks.length; start += EMBEDDING_BATCH_SIZE) {
    const batch = chunks.slice(start, start + EMBEDDING_BATCH_SIZE);
    const vectors = await requestEmbeddingsBatch(
      cfg,
      batch.map((c) => c.content)
    );
    if (!vectors) {
      failed += chunks.length - start;
      break;
    }
    const now = new Date().toISOString();
    appDb.db.exec('BEGIN IMMEDIATE');
    try {
      for (let i = 0; i < batch.length; i++) {
        const item = batch[i]!;
        const vec = vectors[i]!;
        const blob = encodeFloat32Blob(vec);
        upsert.run(item.id, tenantId, kbId, item.fileId, cfg.model, vec.length, blob, now);
        embedded += 1;
      }
      appDb.db.exec('COMMIT');
    } catch (txErr) {
      appDb.db.exec('ROLLBACK');
      throw txErr;
    }
  }

  return { embedded, failed };
}

async function requestRerank(
  cfg: KbModelSlotRuntime,
  query: string,
  documents: string[],
  topN: number
): Promise<Array<{ index: number; score: number }> | null> {
  if (documents.length === 0 || topN <= 0) return null;
  if (cfg.baseUrl.startsWith('mock://')) return null;

  const url = buildOpenAiCompatibleUrl(cfg.baseUrl, '/rerank');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RERANK_TIMEOUT_MS);
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: buildModelAuthHeaders(cfg.apiKey),
      body: JSON.stringify({
        model: cfg.model,
        query,
        documents,
        top_n: Math.min(topN, documents.length)
      }),
      signal: controller.signal
    });
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      results?: Array<{ index?: number; relevance_score?: number; score?: number }>;
      data?: Array<{ index?: number; relevance_score?: number; score?: number }>;
    };
    const rawList = Array.isArray(json?.results)
      ? json.results
      : Array.isArray(json?.data)
        ? json.data
        : null;
    if (!rawList || rawList.length === 0) return null;

    const seen = new Set<number>();
    const parsed: Array<{ index: number; score: number }> = [];
    for (const item of rawList) {
      const idx = typeof item?.index === 'number' ? Math.trunc(item.index) : -1;
      const rawScore =
        typeof item?.relevance_score === 'number'
          ? item.relevance_score
          : typeof item?.score === 'number'
            ? item.score
            : Number.NaN;
      if (idx < 0 || idx >= documents.length || seen.has(idx) || !Number.isFinite(rawScore)) {
        continue;
      }
      seen.add(idx);
      parsed.push({ index: idx, score: rawScore });
    }
    if (parsed.length === 0) return null;
    parsed.sort((a, b) => b.score - a.score);
    return parsed.slice(0, topN);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function requestVlmSinglePage(
  cfg: KbModelSlotRuntime,
  fileName: string,
  mime: string,
  payloadBuf: Buffer,
  pageNote?: string
): Promise<string> {
  const url = buildOpenAiCompatibleUrl(cfg.baseUrl, '/chat/completions');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VLM_TIMEOUT_MS);
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: buildModelAuthHeaders(cfg.apiKey),
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.1,
        max_tokens: 4096,
        messages: [
          {
            role: 'system',
            content:
              '你是高校文档视觉解析助手。请准确提取图片或扫描文档中的全部可见文字、标题、列表、公式与表格，整理为结构清晰的中文 Markdown；表格使用标准 Markdown 表格语法，不要编造未出现的信息，不要输出多余寒暄。'
          },
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: `请识别并提取文件「${fileName}」${pageNote ? `（${pageNote}）` : ''}中的全部文字与表格内容，直接输出清晰的中文 Markdown：`
              },
              {
                type: 'image_url',
                image_url: {
                  url: `data:${mime};base64,${payloadBuf.toString('base64')}`
                }
              }
            ]
          }
        ]
      }),
      signal: controller.signal
    });
    if (!resp.ok) return '';
    const json = (await resp.json()) as {
      choices?: Array<{
        message?: {
          content?: string | Array<{ type?: string; text?: string }>;
        };
      }>;
    };
    const rawContent = json?.choices?.[0]?.message?.content;
    if (typeof rawContent === 'string') {
      return rawContent.trim();
    }
    if (Array.isArray(rawContent)) {
      return rawContent
        .map((part) => (typeof part?.text === 'string' ? part.text : ''))
        .join('\n')
        .trim();
    }
    return '';
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

async function extractTextWithVlm(
  cfg: KbModelSlotRuntime,
  fileName: string,
  ext: string,
  buffer: Buffer
): Promise<string> {
  if (buffer.byteLength === 0) return '';
  if (cfg.baseUrl.startsWith('mock://')) return '';

  const directMime = VLM_IMAGE_MIME_BY_EXT[ext] || '';
  if (directMime) {
    if (buffer.byteLength > VLM_MAX_BYTES) return '';
    return requestVlmSinglePage(cfg, fileName, directMime, buffer);
  }

  if (ext === '.docx' || ext === '.pptx' || ext === '.xlsx') {
    if (buffer.byteLength > 50 * 1024 * 1024) return '';
    const images = extractEmbeddedImagesFromOfficeZip(buffer, ext, 10);
    if (images.length === 0) return '';
    const results: Array<{ idx: number; name: string; md: string }> = [];
    const concurrency = 2;
    let cursor = 0;
    const worker = async () => {
      while (cursor < images.length) {
        const idx = cursor++;
        const img = images[idx]!;
        if (img.buffer.byteLength > VLM_MAX_BYTES) continue;
        const md = await requestVlmSinglePage(
          cfg,
          fileName,
          img.mime,
          img.buffer,
          `文档内嵌插图 ${idx + 1} / ${images.length}：${img.name}`
        );
        if (md) {
          results.push({ idx, name: img.name, md });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, images.length) }, () => worker()));
    if (results.length === 0) return '';
    results.sort((a, b) => a.idx - b.idx);
    return [
      '## 文档内嵌插图识图内容',
      ...results.map((r) => `### 插图 ${r.idx + 1}（${r.name}）\n${r.md}`)
    ]
      .join('\n\n')
      .trim();
  }

  if (ext === '.pdf') {
    if (buffer.byteLength > VLM_MAX_BYTES) return '';
    // Multi-page scanned PDF: extract up to 8 distinct page JPEGs to avoid burning VLM quota
    const pageJpegs = extractEmbeddedJpegsFromPdf(buffer, 8);
    if (pageJpegs.length === 1) {
      return requestVlmSinglePage(cfg, fileName, 'image/jpeg', pageJpegs[0]!);
    }
    if (pageJpegs.length > 1) {
      const pageOutputs: string[] = [];
      for (let i = 0; i < pageJpegs.length; i++) {
        const md = await requestVlmSinglePage(
          cfg,
          fileName,
          'image/jpeg',
          pageJpegs[i]!,
          `第 ${i + 1} / ${pageJpegs.length} 页`
        );
        if (md) {
          pageOutputs.push(`## 第 ${i + 1} 页\n${md}`);
        }
      }
      return pageOutputs.join('\n\n').trim();
    }
    return requestVlmSinglePage(cfg, fileName, 'application/pdf', buffer);
  }

  return '';
}

function getEngineConfig(appDb: AppDatabase, tenantId: string): { baseUrl: string; apiKey: string } {
  const row = appDb.db
    .prepare('SELECT * FROM kb_engine_configs WHERE tenant_id = ?')
    .get(tenantId) as unknown as EngineConfigRow | undefined;

  const envBaseUrl = (process.env.WEKNORA_BASE_URL || 'http://127.0.0.1:8080').trim().replace(/\/+$/, '');
  const baseUrl = (row?.base_url || envBaseUrl).trim().replace(/\/+$/, '');
  const storedKey = row?.api_key_enc ? appDb.secretBox.decrypt(row.api_key_enc) : '';
  // Only fall back to process.env.WEKNORA_API_KEY when baseUrl targets the same origin as WEKNORA_BASE_URL
  const sameOriginAsEnv =
    normalizeUrlOrigin(baseUrl) !== '' && normalizeUrlOrigin(baseUrl) === normalizeUrlOrigin(envBaseUrl);
  const apiKey = (storedKey || (sameOriginAsEnv ? process.env.WEKNORA_API_KEY || '' : '')).trim();
  return { baseUrl, apiKey };
}

async function probeExternalEngine(baseUrl: string): Promise<{ reachable: boolean; latencyMs: number }> {
  const started = Date.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1800);
    const resp = await fetch(`${baseUrl}/health`, { signal: controller.signal });
    clearTimeout(timer);
    return { reachable: resp.ok, latencyMs: Date.now() - started };
  } catch {
    return { reachable: false, latencyMs: Date.now() - started };
  }
}

export async function getKbEngineStatus(appDb: AppDatabase, tenantId: string): Promise<KbEngineStatusDTO> {
  const cfg = getEngineConfig(appDb, tenantId);
  const probe = await probeExternalEngine(cfg.baseUrl);
  const mode: KbEngineStatusDTO['mode'] = probe.reachable && cfg.apiKey ? 'weknora' : 'local-fallback';
  const statusText =
    mode === 'weknora'
      ? '已连接本机文档解析服务（独立隔离空间）'
      : probe.reachable
        ? '端口在线，填写接口密钥后启用深度解析；当前使用内建检索'
        : '当前使用内建检索';

  return {
    baseUrl: cfg.baseUrl,
    hasApiKey: cfg.apiKey.length > 0,
    apiKeyMasked: maskApiKey(cfg.apiKey),
    externalReachable: probe.reachable,
    mode,
    statusText
  };
}

async function createExternalIsolatedKb(
  baseUrl: string,
  apiKey: string,
  name: string,
  description: string
): Promise<string | null> {
  if (!apiKey) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const resp = await fetch(`${baseUrl}/api/v1/knowledge-bases`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': apiKey
      },
      body: JSON.stringify({
        name: `[TeachCub] ${name}`,
        description: description || '由 TeachCub 独立工作台创建并严格隔离管理的知识库'
      }),
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const json = (await resp.json()) as { data?: { id?: string }; id?: string };
    const extId = json?.data?.id || json?.id || null;
    if (!extId || PROTECTED_EXTERNAL_KB_IDS.has(extId)) return null;
    return extId;
  } catch {
    return null;
  }
}

async function uploadToExternalIsolatedKb(
  baseUrl: string,
  apiKey: string,
  externalKbId: string,
  fileName: string,
  buffer: Buffer
): Promise<string | null> {
  if (!apiKey || !externalKbId || PROTECTED_EXTERNAL_KB_IDS.has(externalKbId)) return null;
  try {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(buffer)]), fileName);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(`${baseUrl}/api/v1/knowledge-bases/${encodeURIComponent(externalKbId)}/knowledge/file`, {
      method: 'POST',
      headers: { 'X-API-Key': apiKey },
      body: form,
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const json = (await resp.json()) as { data?: { id?: string }; id?: string };
    return json?.data?.id || json?.id || null;
  } catch {
    return null;
  }
}

async function deleteExternalIsolatedKb(baseUrl: string, apiKey: string, externalKbId: string): Promise<void> {
  if (!apiKey || !externalKbId || PROTECTED_EXTERNAL_KB_IDS.has(externalKbId)) return;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    await fetch(`${baseUrl}/api/v1/knowledge-bases/${encodeURIComponent(externalKbId)}`, {
      method: 'DELETE',
      headers: { 'X-API-Key': apiKey },
      signal: controller.signal
    });
    clearTimeout(timer);
  } catch {
    // Non-fatal cleanup
  }
}

const OFFICIAL_DOCS_KB_PREFIX = 'kb_official_';

const OFFICIAL_GUIDE_DOCS: Array<{ name: string; content: string }> = [
  {
    name: '免费领取知识库检索与视觉模型额度指南.md',
    content: `# 免费领取知识库检索与视觉模型额度指南

Telo 默认内置本地全文检索，不配置任何额外密钥也能正常上传和搜索知识库。如果你想获得**更精准的语义召回、跨词搜索与图片/扫描件文字识别**，可以填自己的 API Key，也可以按下面 4 步免费领取云端模型额度：

## 一、推荐免费模型组合（SiliconFlow 免费额度）

| 能力槽位 | 推荐模型 ID | 适用场景 | 接口地址（Base URL） |
| --- | --- | --- | --- |
| 向量模型（Embedding） | \`BAAI/bge-m3\` | PDF、Word、长文档跨词语义检索 | \`https://api.siliconflow.cn/v1\` |
| 重排模型（Rerank） | \`BAAI/bge-reranker-v2-m3\` | 召回片段二次精排，把最关键段落排在最前 | \`https://api.siliconflow.cn/v1\` |
| 视觉解析（VLM） | \`Qwen/Qwen2.5-VL-7B-Instruct\` | 识别课件截图、流程图、扫描件 PDF 中的文字和表格 | \`https://api.siliconflow.cn/v1\` |

## 二、4 步完成免费申请与配置

1. **打开官网免费注册账号**：点击前往 [SiliconFlow API 密钥管理页](https://cloud.siliconflow.cn/account/ak)，使用手机号或邮箱登录即可获得新用户免费额度（上述基础检索模型长期免费或享有免费调用额度）。
2. **新建并复制 API Key**：在密钥管理页点击「新建 API 密钥」，输入备注（如 \`Telo\`），复制生成的 \`sk-...\` 密钥。
3. **一键填入 Telo 配置**：
   - 打开左下角 **「设置 → 知识库检索模型」**；
   - 在 **向量模型 / 重排模型 / 视觉解析模型** 卡片右上角点击 **「填入免费推荐」**，系统会自动填好服务商、接口地址与模型名称；
   - 把刚才复制的 \`sk-...\` 粘贴到 API Key 输入框中，勾选「启用」并点击 **「保存模型」**（密钥会在服务端加密保存）。
4. **检测连通性**：点击卡片右上角 **「测试」**，看到绿色连通提示即可生效。

> 提示：你也可以把这里换成公司或学校自建的任意 OpenAI 兼容接口地址与自有模型密钥。
`
  },
  {
    name: 'Telo快速上手指南（消息·会话·成员·文件）.md',
    content: `# Telo 快速上手指南（消息 · 会话 · 成员 · 文件）

Telo 把 AI 从「单次问答框」升级成了你的高校工作伙伴团队，左侧 5 个核心入口各有明确分工：

## 1. 消息（日常派活与多助手群聊）
- **找 Telo Bot 派活**：默认置顶的 \`Telo Bot\` 是你的总协调人。直接说出要办的事（例如「帮我整理一份 16 周课程大纲并导成 Word」），它会自动分派给最合适的专职助手完成并回报。
- **拉多助手工作群**：点击消息栏右上角 \`+\` 新建协作群，把多位专职助手拉进同一个群，用 \`@助手名\` 指定谁来接力，每条回复下还可以点「开话题追问」展开子讨论。
- **Clarity 澄清卡片**：遇到关键口径没说清时，助手会直接弹出可点选的澄清卡片（支持单选、多选和自定义补充），点选确认后无缝继续生成，不必来回反复改稿。

## 2. 会话（深度项目工作区）
- 适合围绕一个固定项目长期打磨材料：左侧可按项目分组整理对话，右侧文件管理器支持多标签预览、划词/框选批注一键交 AI 修改、以及维护项目专属的 **「交接（handoff）」** 记录。

## 3. 成员（配置你的专家团与专职助手）
- 内置 4 个高校专家团（教研建设团、科研攻坚团、院办教务部、学工成长部）和 13 位短名专职助手，跨团复用同一位助手不重复搭建。
- 支持「一句话新建助手」，也能为每位助手单独设置模型、思考强度、挂载技能、工具与参考知识库。

## 4. 文件（交付物总库）
- 你在「消息」和「会话」中生成或上传的全部文件都会自动汇总到 **「文件」** 页，支持按 **最近 / 来源 / 所属项目** 与 **6 大交付类**（文档、表格、演示、网页与代码、图片、其他）快速筛选，一键预览、下载、定位原对话、带入对话或存入知识库。
`
  },
  {
    name: '个人记忆与冲突管理使用说明.md',
    content: `# 个人记忆与冲突管理使用说明

在 Telo 里，**「知识库」** 页面专门管理提供给 AI 的长期背景，分为 **知识库** 与 **记忆** 两大块：

## 一、知识库 vs 记忆 vs 项目交接（handoff）
- **知识库**：你主动上传或从「文件」存入的正式文档、制度、课件与参考资料（支持个人库与团队共享库）。
- **记忆（个人私有 Wiki 与知识地图）**：仅你本人可见。日常在「消息」或「会话」聊完重要决定、口径或个人偏好后，AI 会在后台自动提炼并编排成主题记忆页，连成一张可视化的 **概览知识地图**。
- **项目交接（handoff）**：挂在每个项目右侧面板的「交接」页签里，记录单个项目的当前里程碑、待办和下一步，聚焦具体项目推进，不和跨项目的个人长期记忆混淆。

## 二、原对话删除了，记忆还能追溯吗？
可以。每条记忆在生成时都会保存一份 **原话快照**（包含你当时说的原话与沉淀结论）。即使原会话以后被归档或删除，记忆页依然完整保留证据，并标注「原对话已删除（保留原话快照）」，你也可以手动删掉不再需要的单条快照。

## 三、信息发生冲突怎么办？
当新对话里的事实（例如培养方案总学分从 160 调整为 152）与已有记忆矛盾时，Telo **不会悄悄覆盖旧值**，而是：
1. 在聊天回复下方显示一行轻提醒，点击「查看处理」可直达确认；
2. 同步汇总在 **「知识库 → 记忆 → 冲突待确认」**，并排展示旧值与建议新值，由你选择 **保留旧版 / 替换为新版 / 合并两者 / 标旧版过时**，每次变更自动留存历史版本可随时回退。

## 四、在对话里引用记忆
在「消息」或「会话」输入框中输入 \`@Wiki:页面标题\`（或输入 \`@\` 从候选列表点选），AI 就会自动读入整页背景，省去重复解释。
`
  },
  {
    name: 'IM助手扫码绑定说明（微信·钉钉·飞书·企微·QQ）.md',
    content: `# IM 助手扫码绑定说明（微信 · 钉钉 · 飞书 · 企微 · QQ）

你可以把 Telo 连接到手机上常用的聊天工具，随时随地在微信、钉钉、飞书、企业微信或 QQ 里给助手派活、查知识库，并接收定时任务汇报。

## 一、3 步完成扫码快捷绑定
1. 点击左下角 **「设置 → IM 通信」**，即可看到 5 个平台的纵向助手列表及当前绑定状态。
2. 点击目标平台右侧的黑色 **「绑定」** 按钮，系统会弹出专属绑定二维码。
3. 打开对应手机 App 扫一扫确认，并在弹窗点击 **「我已在手机完成扫码」**，列表状态立即变为 **「已绑定」**。

## 二、绑定后的进阶管理
- **调整默认项目与知识库**：已绑定行右侧会出现齿轮按钮，点开可指定该 IM 渠道的默认承接项目、回复模型、默认关联知识库与访问白名单。
- **测试推送与查看日志**：在高级设置里切换到「消息日志」，可一键发送测试消息并查看最近收发记录。
- **手动凭证接入**：如果学校信息中心已分配企业自建应用的 AppID / Secret 或群机器人 Webhook，可在扫码弹窗底部点击「改用手动凭证接入」直接填写。
- **随时解绑**：点击列表右侧 **「解绑」** 按钮即可立即断开连接。
`
  }
];

function ensureOfficialDocsKbForTenant(appDb: AppDatabase, tenantId: string, ownerUserId: string): void {
  const kbId = `${OFFICIAL_DOCS_KB_PREFIX}${tenantId}`;
  const now = new Date().toISOString();
  const existingKb = appDb.db
    .prepare('SELECT id FROM knowledge_bases WHERE id = ? AND tenant_id = ?')
    .get(kbId, tenantId) as { id: string } | undefined;

  if (!existingKb) {
    appDb.db
      .prepare(
        `INSERT INTO knowledge_bases (id, tenant_id, user_id, name, description, scope, external_kb_id, engine, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'shared', NULL, 'local', ?, ?)`
      )
      .run(
        kbId,
        tenantId,
        ownerUserId,
        '官方使用说明',
        'Telo 官方入门与配置文档，包含免费领取模型额度指南、快速上手、个人记忆与 IM 扫码绑定说明',
        now,
        now
      );
  }

  const existingFiles = new Set(
    (
      appDb.db
        .prepare('SELECT name FROM kb_files WHERE kb_id = ? AND tenant_id = ?')
        .all(kbId, tenantId) as Array<{ name: string }>
    ).map((r) => r.name)
  );

  const kbDir = path.join(appDb.uploadsDir, tenantId, 'kb', kbId);
  let seededAny = false;

  for (const doc of OFFICIAL_GUIDE_DOCS) {
    if (existingFiles.has(doc.name)) continue;
    fs.mkdirSync(kbDir, { recursive: true });
    const fileId = newId('kbf');
    const diskName = `${fileId}_${sanitizeKbFileName(doc.name)}`;
    const fullPath = path.join(kbDir, diskName);
    const buf = Buffer.from(doc.content, 'utf8');
    fs.writeFileSync(fullPath, buf);
    const relPath = path.relative(appDb.uploadsDir, fullPath);
    const chunks = chunkText(doc.content);

    appDb.db
      .prepare(
        `INSERT INTO kb_files
         (id, tenant_id, user_id, kb_id, name, file_type, ext, size_bytes, uploader_name, storage_rel_path, external_doc_id, chunk_count, status, updated_at)
         VALUES (?, ?, ?, ?, ?, 'Markdown', '.md', ?, 'Telo 官方', ?, NULL, ?, 'ready', ?)`
      )
      .run(fileId, tenantId, ownerUserId, kbId, doc.name, buf.byteLength, relPath, chunks.length, now);

    const insertChunk = appDb.db.prepare(
      `INSERT INTO kb_chunks (id, tenant_id, kb_id, file_id, file_name, chunk_index, content)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    chunks.forEach((chunk, idx) => {
      insertChunk.run(newId('kbc'), tenantId, kbId, fileId, doc.name, idx + 1, chunk);
    });
    seededAny = true;
  }

  if (seededAny) {
    appDb.db.prepare('UPDATE knowledge_bases SET updated_at = ? WHERE id = ?').run(now, kbId);
  }
}

function mapKbRow(row: KbRow): KnowledgeBaseDTO {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    scope: (row.scope === 'shared' ? 'shared' : 'personal') as KbScope,
    fileCount: Number(row.file_count ?? 0),
    engine: row.engine === 'weknora' ? 'weknora' : 'local',
    isOfficial: row.id.startsWith(OFFICIAL_DOCS_KB_PREFIX),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapKbRowsWithVectorStats(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  rows: KbRow[]
): KnowledgeBaseDTO[] {
  if (rows.length === 0) return [];
  const embCfg = getUserKbModelSlot(appDb, tenantId, userId, 'embedding');
  const kbIds = rows.map((r) => r.id);
  const placeholders = kbIds.map(() => '?').join(',');

  const totalMap = new Map<string, number>();
  const totalRows = appDb.db
    .prepare(
      `SELECT kb_id, COUNT(*) AS cnt
       FROM kb_chunks
       WHERE tenant_id = ? AND kb_id IN (${placeholders})
       GROUP BY kb_id`
    )
    .all(tenantId, ...kbIds) as Array<{ kb_id: string; cnt: number }>;
  for (const r of totalRows) {
    totalMap.set(r.kb_id, Number(r.cnt ?? 0));
  }

  const vectorMap = new Map<string, number>();
  if (embCfg) {
    const vecRows = appDb.db
      .prepare(
        `SELECT e.kb_id, COUNT(*) AS cnt
         FROM kb_chunk_embeddings e
         INNER JOIN kb_chunks c ON c.id = e.chunk_id
         WHERE e.tenant_id = ? AND e.kb_id IN (${placeholders}) AND e.model = ?
         GROUP BY e.kb_id`
      )
      .all(tenantId, ...kbIds, embCfg.model) as Array<{ kb_id: string; cnt: number }>;
    for (const r of vecRows) {
      vectorMap.set(r.kb_id, Number(r.cnt ?? 0));
    }
  }

  return rows.map((row) => {
    const base = mapKbRow(row);
    const totalChunkCount = totalMap.get(row.id) ?? 0;
    const vectorChunkCount = embCfg ? (vectorMap.get(row.id) ?? 0) : 0;
    return {
      ...base,
      totalChunkCount,
      vectorChunkCount,
      vectorModel: embCfg ? embCfg.model : undefined,
      hybridReady: Boolean(embCfg && vectorChunkCount > 0)
    };
  });
}

function mapKbFileRow(row: KbFileRow): KbFileDTO {
  return {
    id: row.id,
    kbId: row.kb_id,
    name: row.name,
    fileType: row.file_type,
    ext: row.ext,
    sizeBytes: row.size_bytes,
    uploaderName: row.uploader_name,
    chunkCount: row.chunk_count,
    status: (row.status === 'indexing' || row.status === 'error' ? row.status : 'ready') as KbFileDTO['status'],
    updatedAt: row.updated_at
  };
}

function getAccessibleKb(appDb: AppDatabase, tenantId: string, userId: string, kbId: string): KbRow | null {
  if (!kbId || PROTECTED_EXTERNAL_KB_IDS.has(kbId)) return null;
  const row = appDb.db
    .prepare(
      `SELECT kb.*, (SELECT COUNT(*) FROM kb_files f WHERE f.kb_id = kb.id) AS file_count
       FROM knowledge_bases kb
       WHERE kb.id = ? AND kb.tenant_id = ? AND (kb.user_id = ? OR kb.scope = 'shared')`
    )
    .get(kbId, tenantId, userId) as unknown as KbRow | undefined;
  if (!row) return null;
  if (row.scope === 'shared' && row.user_id !== userId) {
    const uRow = appDb.db.prepare('SELECT role FROM users WHERE id = ?').get(userId) as { role?: string } | undefined;
    const role = (uRow?.role === 'admin' || uRow?.role === 'student' ? uRow.role : 'teacher') as 'admin' | 'teacher' | 'student';
    if (!canUserAccessSharedKb(appDb, tenantId, userId, role, row.id)) {
      return null;
    }
  }
  return row;
}

async function storeAndIndexKbFile(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  uploaderName: string,
  kb: KbRow,
  rawName: string,
  buffer: Buffer
): Promise<KbFileDTO> {
  const safeName = sanitizeKbFileName(rawName);
  const ext = path.extname(safeName).toLowerCase();
  const fileType = getFileTypeLabel(ext);
  const kbDir = path.join(appDb.uploadsDir, tenantId, 'kb', kb.id);
  fs.mkdirSync(kbDir, { recursive: true });

  const fileId = newId('kbf');
  const diskName = `${fileId}_${safeName}`;
  const fullPath = path.join(kbDir, diskName);
  fs.writeFileSync(fullPath, buffer);
  const relPath = path.relative(appDb.uploadsDir, fullPath);

  let extracted = await extractTextForIndexingAsync(safeName, buffer);
  const isOfficeArchive = ext === '.docx' || ext === '.pptx' || ext === '.xlsx';
  const needsVlm =
    Boolean(VLM_IMAGE_MIME_BY_EXT[ext]) ||
    (ext === '.pdf' && countMeaningfulChars(extracted) < 40) ||
    isOfficeArchive;
  if (needsVlm) {
    const vlmCfg = getUserKbModelSlot(appDb, tenantId, userId, 'vlm');
    if (vlmCfg) {
      const vlmMarkdown = await extractTextWithVlm(vlmCfg, safeName, ext, buffer);
      if (vlmMarkdown) {
        extracted =
          (ext === '.pdf' || isOfficeArchive) && extracted.trim().length > 0
            ? `${extracted.trim()}\n\n${vlmMarkdown}`
            : vlmMarkdown;
      }
    }
  }
  const chunks = chunkText(extracted);

  let externalDocId: string | null = null;
  if (kb.external_kb_id && !PROTECTED_EXTERNAL_KB_IDS.has(kb.external_kb_id)) {
    const cfg = getEngineConfig(appDb, tenantId);
    externalDocId = await uploadToExternalIsolatedKb(cfg.baseUrl, cfg.apiKey, kb.external_kb_id, safeName, buffer);
  }

  const now = new Date().toISOString();
  const initialStatus: 'ready' | 'error' = chunks.length > 0 ? 'ready' : 'error';
  appDb.db
    .prepare(
      `INSERT INTO kb_files
       (id, tenant_id, user_id, kb_id, name, file_type, ext, size_bytes, uploader_name, storage_rel_path, external_doc_id, chunk_count, status, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      fileId,
      tenantId,
      userId,
      kb.id,
      safeName,
      fileType,
      ext,
      buffer.byteLength,
      uploaderName,
      relPath,
      externalDocId,
      chunks.length,
      initialStatus,
      now
    );

  const insertChunk = appDb.db.prepare(
    `INSERT INTO kb_chunks (id, tenant_id, kb_id, file_id, file_name, chunk_index, content)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  const insertedChunks: Array<{ id: string; fileId: string; content: string }> = [];
  if (chunks.length > 0) {
    appDb.db.exec('BEGIN IMMEDIATE');
    try {
      chunks.forEach((chunk, idx) => {
        const chunkId = newId('kbc');
        insertChunk.run(chunkId, tenantId, kb.id, fileId, safeName, idx + 1, chunk);
        insertedChunks.push({ id: chunkId, fileId, content: chunk });
      });
      appDb.db.exec('COMMIT');
    } catch (txErr) {
      appDb.db.exec('ROLLBACK');
      throw txErr;
    }
  }

  if (insertedChunks.length > 0) {
    const embCfg = getUserKbModelSlot(appDb, tenantId, userId, 'embedding');
    if (embCfg) {
      await embedAndStoreChunks(appDb, tenantId, kb.id, embCfg, insertedChunks);
    }
  }

  appDb.db.prepare('UPDATE knowledge_bases SET updated_at = ? WHERE id = ?').run(now, kb.id);

  const created = appDb.db.prepare('SELECT * FROM kb_files WHERE id = ?').get(fileId) as unknown as KbFileRow;
  return mapKbFileRow(created);
}

export function listAccessibleKbIdsForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string
): string[] {
  const uRow = appDb.db.prepare('SELECT role FROM users WHERE id = ?').get(userId) as { role?: string } | undefined;
  const role = (uRow?.role === 'admin' || uRow?.role === 'student' ? uRow.role : 'teacher') as 'admin' | 'teacher' | 'student';
  const rows = appDb.db
    .prepare(
      `SELECT id, scope, user_id FROM knowledge_bases
       WHERE tenant_id = ? AND (user_id = ? OR scope = 'shared')
       ORDER BY updated_at DESC`
    )
    .all(tenantId, userId) as unknown as Array<{ id: string; scope: string; user_id: string }>;
  return rows
    .filter(
      r =>
        !PROTECTED_EXTERNAL_KB_IDS.has(r.id) &&
        (r.scope !== 'shared' || r.user_id === userId || canUserAccessSharedKb(appDb, tenantId, userId, role, r.id))
    )
    .map(r => r.id);
}

const AUTO_KB_STOP_TERMS = new Set([
  '一个', '一下', '帮我', '请问', '可以', '什么', '怎么', '如何', '这个', '那个',
  '进行', '需要', '使用', '任务', '助手', '对话', '会话', '消息', '文件', '项目',
  '高校', '教学', '工作', '空间', '内容', '输出', '一句', '以内', '完成', '简短',
  '汇报', '新建', '创建', '修改', '查看', '现在', '目前', '当前', '已经', '直接',
  '然后', '以及', '或者', '不是', '而是', '关于', '就是', '一下', '文字', '自然',
  '口语', '一句', '话', '润色', '改写', '工具', '提醒', '每周', '早上', '核心',
  '职责', '数量', '安装', '已安', '盘点', '请用', '用工', '具帮', '名为', '专职'
]);

const TELO_PRODUCT_USAGE_RE =
  /\btelo\b|怎么用|使用说明|上手指南|快速上手|个人记忆|记忆.*冲突|冲突管理|免费额度|免费领取|硅基流动|扫码绑定|微信.*绑定|钉钉.*绑定|飞书.*绑定|企微.*绑定|快捷键|更新源|连接器|模型.*配置|知识库.*设置|工作区.*怎么|本地目录.*直连/i;

export function isTeloProductUsageQuery(query: string): boolean {
  return TELO_PRODUCT_USAGE_RE.test(String(query || '').trim());
}

/**
 * Millisecond local pre-check across accessible TeachCub KBs when user didn't pin specific KBs.
 * Returns ONLY high-confidence keyword/phrase matches so unrelated turns never waste tokens.
 */
export function quickLocalSearchAccessibleKbs(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  query: string,
  topK = 3,
  minScore = 5.6
): KbSearchHitDTO[] {
  const trimmed = query.trim();
  if (!trimmed || trimmed.length < 3) return [];
  const kbIds = listAccessibleKbIdsForUser(appDb, tenantId, userId);
  if (kbIds.length === 0) return [];
  const allowOfficialAuto = isTeloProductUsageQuery(trimmed);
  const accessibleKbs = kbIds
    .map(id => getAccessibleKb(appDb, tenantId, userId, id))
    .filter((k): k is KbRow => Boolean(k))
    // Never pull built-in 官方使用说明 into automatic context unless the user is actually asking about Telo usage!
    .filter((k) => allowOfficialAuto || !k.id.startsWith(OFFICIAL_DOCS_KB_PREFIX));
  if (accessibleKbs.length === 0) return [];

  const kbNameMap = new Map(accessibleKbs.map(k => [k.id, k.name]));
  const allowedIds = accessibleKbs.map(k => k.id);
  const rawTerms = tokenizeQuery(trimmed);
  const terms = rawTerms.filter((t) => !AUTO_KB_STOP_TERMS.has(t));
  if (terms.length === 0) return [];

  const chunkRows = fetchCandidateChunksForKeywordSearch(appDb, tenantId, allowedIds, trimmed, terms, 300);
  if (chunkRows.length === 0) return [];

  const qLower = trimmed.toLowerCase();
  const scored: KbSearchHitDTO[] = [];
  for (const row of chunkRows) {
    const contentLower = row.content.toLowerCase();
    const fileStem = row.file_name.replace(/\.[^.]+$/, '').toLowerCase();
    let matchedDistinct = 0;
    let score = 0;

    if (qLower.length >= 4 && contentLower.includes(qLower)) {
      score += 9;
      matchedDistinct += 2;
    }
    if (fileStem.length >= 4 && qLower.includes(fileStem)) {
      score += 8;
      matchedDistinct += 2;
    }
    for (const t of terms) {
      if (contentLower.includes(t)) {
        matchedDistinct += 1;
        score += t.length >= 3 ? 2.6 : 1.4;
      }
    }
    if (matchedDistinct >= 1 && fileStem.length >= 2) {
      for (const t of terms) {
        if (fileStem.includes(t) && !contentLower.includes(t)) {
          matchedDistinct += 1;
          score += t.length >= 3 ? 2.0 : 1.1;
        }
      }
    }
    score = Number(score.toFixed(2));
    if (matchedDistinct >= 2 && score >= minScore) {
      scored.push({
        kbId: row.kb_id,
        kbName: kbNameMap.get(row.kb_id) || '知识库',
        fileId: row.file_id,
        fileName: row.file_name,
        chunkIndex: row.chunk_index,
        snippet: row.content.slice(0, 900),
        score
      });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}

function readKbFileFullText(appDb: AppDatabase, tenantId: string, row: KbFileRow): string {
  const ext = (row.ext || '').toLowerCase();
  if (['.pdf', '.doc', '.docx', '.xlsx', '.xls', '.ppt', '.pptx'].includes(ext)) {
    const chunks = appDb.db
      .prepare('SELECT chunk_index, content FROM kb_chunks WHERE file_id = ? AND tenant_id = ? ORDER BY chunk_index ASC')
      .all(row.id, tenantId) as Array<{ chunk_index: number; content: string }>;
    if (chunks.length > 0) return stitchKbChunks(chunks).fullText;
  }
  const absPath = path.resolve(appDb.uploadsDir, row.storage_rel_path);
  const isText = ['.md', '.markdown', '.txt', '.json', '.csv', '.html', '.htm', '.yaml', '.yml', '.xml', '.ts', '.js', '.py'].includes(ext);
  if (fs.existsSync(absPath)) {
    const buf = fs.readFileSync(absPath);
    const extracted = isText ? decodeTextBufferSmart(buf) : extractTextForIndexing(row.name, buf);
    if (extracted) return extracted;
  }
  const chunks = appDb.db
    .prepare('SELECT chunk_index, content FROM kb_chunks WHERE file_id = ? AND tenant_id = ? ORDER BY chunk_index ASC')
    .all(row.id, tenantId) as Array<{ chunk_index: number; content: string }>;
  return stitchKbChunks(chunks).fullText || '（该文档暂无可展示的纯文本内容）';
}

function findBestMatchingKbFile(
  files: KbFileRow[],
  kbMap: Map<string, KbRow>,
  requestedFilePart: string,
  requestedKbName = ''
): KbFileRow | null {
  const targetNorm = normalizeFileMatchText(requestedFilePart);
  const targetLoose = targetNorm.replace(/[^\p{L}\p{N}]+/gu, '');
  const reqKbNorm = normalizeFileMatchText(requestedKbName);
  let bestFile: KbFileRow | null = null;
  let bestScore = -1;

  for (const f of files) {
    const kb = kbMap.get(f.kb_id);
    if (!kb) continue;
    const fnameLower = f.name.toLowerCase();
    const fnameNorm = normalizeFileMatchText(f.name);
    const fnameLoose = fnameNorm.replace(/[^\p{L}\p{N}]+/gu, '');
    let score = 0;

    if (
      fnameLower === requestedFilePart.toLowerCase() ||
      (targetNorm.length >= 2 && fnameNorm === targetNorm) ||
      (targetLoose.length >= 4 && fnameLoose === targetLoose)
    ) {
      score += 120;
    } else if (
      targetNorm.length >= 2 &&
      (fnameNorm.includes(targetNorm) || targetNorm.includes(fnameNorm))
    ) {
      score += 70 + Math.min(fnameNorm.length, targetNorm.length);
    } else if (
      targetLoose.length >= 4 &&
      (fnameLoose.includes(targetLoose) || targetLoose.includes(fnameLoose))
    ) {
      score += 65 + Math.min(fnameLoose.length, targetLoose.length);
    } else {
      const qTerms = tokenizeQuery(requestedFilePart);
      let hits = 0;
      for (const t of qTerms) {
        if (fnameNorm.includes(t) || fnameLower.includes(t)) hits += 1;
      }
      if (hits >= 2) score += hits * 10;
    }

    if (score > 0 && reqKbNorm) {
      const kbNorm = normalizeFileMatchText(kb.name);
      if (kbNorm === reqKbNorm) score += 25;
      else if (kbNorm.includes(reqKbNorm) || reqKbNorm.includes(kbNorm)) score += 12;
    }

    if (score > bestScore && score >= 20) {
      bestScore = score;
      bestFile = f;
    }
  }
  return bestFile;
}

export interface KbFileReadResult {
  found: boolean;
  reason?: string;
  kbId?: string;
  kbName?: string;
  fileId?: string;
  fileName?: string;
  startChunk?: number;
  endChunk?: number;
  totalChunks?: number;
  content?: string;
  snippet?: string;
  hasMore?: boolean;
  nextStartChunk?: number;
  availableFiles?: Array<{ kbId: string; kbName: string; fileId: string; fileName: string; chunkCount: number }>;
}

/**
 * Allows the AI to continuously read adjacent chunks or a keyword-targeted section
 * of an accessible KB document (without overlap duplication), so long tables/lists
 * like 16-item 培养规格 are never cut off mid-sentence.
 */
export function readKbFileSectionForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  allowedKbIds: string[],
  opts: {
    fileId?: string;
    fileName?: string;
    startChunk?: number;
    endChunk?: number;
    query?: string;
    maxChars?: number;
  }
): KbFileReadResult {
  const effectiveKbIds =
    allowedKbIds.length > 0
      ? allowedKbIds.filter((id) => Boolean(id) && !PROTECTED_EXTERNAL_KB_IDS.has(id))
      : listAccessibleKbIdsForUser(appDb, tenantId, userId);

  const accessibleKbs = effectiveKbIds
    .map((id) => getAccessibleKb(appDb, tenantId, userId, id))
    .filter((k): k is KbRow => Boolean(k));
  if (accessibleKbs.length === 0) {
    return { found: false, reason: '当前没有可访问的知识库。', availableFiles: [] };
  }

  const kbMap = new Map(accessibleKbs.map((k) => [k.id, k]));
  const placeholders = accessibleKbs.map(() => '?').join(',');
  const files = appDb.db
    .prepare(`SELECT * FROM kb_files WHERE tenant_id = ? AND kb_id IN (${placeholders}) ORDER BY updated_at DESC`)
    .all(tenantId, ...accessibleKbs.map((k) => k.id)) as unknown as KbFileRow[];

  const availableFiles = files.map((f) => ({
    kbId: f.kb_id,
    kbName: kbMap.get(f.kb_id)?.name || '知识库',
    fileId: f.id,
    fileName: f.name,
    chunkCount: f.chunk_count || 0
  }));

  let targetFile: KbFileRow | null = null;
  if (opts.fileId && opts.fileId.trim()) {
    targetFile = files.find((f) => f.id === opts.fileId!.trim()) || null;
  }
  if (!targetFile && opts.fileName && opts.fileName.trim()) {
    const cleanedName = opts.fileName
      .trim()
      .replace(/^\[?(?:出处|来源|引自|参考)[：:]\s*/i, '')
      .replace(/\]$/, '')
      .replace(/[｜|].*$/, '')
      .trim();
    let reqKb = '';
    let reqFile = cleanedName;
    if (cleanedName.includes('/')) {
      const parts = cleanedName.split('/').map((p) => p.trim()).filter(Boolean);
      if (parts.length >= 2) {
        reqKb = parts[0]!;
        reqFile = parts.slice(1).join('/');
      }
    }
    targetFile = findBestMatchingKbFile(files, kbMap, reqFile, reqKb);
  }

  if (!targetFile) {
    return {
      found: false,
      reason: opts.fileName || opts.fileId
        ? `未在当前可用知识库中找到文档「${opts.fileName || opts.fileId}」`
        : '请指定要阅读的知识库文档名或 fileId',
      availableFiles: availableFiles.slice(0, 30)
    };
  }

  const kb = kbMap.get(targetFile.kb_id)!;
  const fileChunks = appDb.db
    .prepare('SELECT chunk_index, content FROM kb_chunks WHERE file_id = ? AND tenant_id = ? ORDER BY chunk_index ASC')
    .all(targetFile.id, tenantId) as Array<{ chunk_index: number; content: string }>;

  if (fileChunks.length === 0) {
    const fallbackText = readKbFileFullText(appDb, tenantId, targetFile);
    return {
      found: true,
      kbId: kb.id,
      kbName: kb.name,
      fileId: targetFile.id,
      fileName: targetFile.name,
      startChunk: 1,
      endChunk: 1,
      totalChunks: 1,
      content: fallbackText.slice(0, opts.maxChars || 8500),
      snippet: fallbackText.slice(0, 320),
      hasMore: fallbackText.length > (opts.maxChars || 8500)
    };
  }

  const totalChunks = fileChunks.length;
  const maxChars = Math.min(Math.max(Number(opts.maxChars || 8500), 1200), 14000);
  let startIdx = 0;
  let endIdx = Math.min(totalChunks - 1, 7);

  if (opts.query && opts.query.trim() && opts.startChunk === undefined) {
    const q = opts.query.trim();
    const rawTerms = tokenizeQuery(q);
    const terms = rawTerms.filter((t) => !AUTO_KB_STOP_TERMS.has(t));
    const effectiveTerms = terms.length > 0 ? terms : rawTerms;
    let bestIdx = 0;
    let bestScore = -1;
    for (let i = 0; i < fileChunks.length; i += 1) {
      const s = scoreChunk(fileChunks[i]!.content, q, effectiveTerms);
      if (s > bestScore) {
        bestScore = s;
        bestIdx = i;
      }
    }
    startIdx = Math.max(0, bestIdx - 1);
    endIdx = Math.min(totalChunks - 1, bestIdx + 8);
  } else {
    const reqStart = Math.max(1, Math.floor(Number(opts.startChunk || 1)));
    const foundStartPos = fileChunks.findIndex((c) => c.chunk_index >= reqStart);
    startIdx = foundStartPos >= 0 ? foundStartPos : Math.min(reqStart - 1, totalChunks - 1);
    if (opts.endChunk !== undefined) {
      const reqEnd = Math.max(reqStart, Math.floor(Number(opts.endChunk)));
      const span = Math.min(reqEnd - reqStart + 1, 20);
      endIdx = Math.min(totalChunks - 1, startIdx + span - 1);
    } else {
      endIdx = Math.min(totalChunks - 1, startIdx + 9);
    }
  }

  // Respect maxChars while keeping whole stitched chunks
  const picked: Array<{ chunk_index: number; content: string }> = [];
  let stitchedText = '';
  for (let i = startIdx; i <= endIdx; i += 1) {
    const nextPicked = [...picked, fileChunks[i]!];
    const nextStitched = stitchKbChunks(nextPicked).fullText;
    if (picked.length > 0 && nextStitched.length > maxChars) {
      break;
    }
    picked.push(fileChunks[i]!);
    stitchedText = nextStitched;
    if (stitchedText.length >= maxChars) break;
  }

  const actualStartChunk = picked[0]!.chunk_index;
  const actualEndChunk = picked[picked.length - 1]!.chunk_index;
  const lastChunkIndex = fileChunks[totalChunks - 1]!.chunk_index;
  const hasMore = actualEndChunk < lastChunkIndex;

  return {
    found: true,
    kbId: kb.id,
    kbName: kb.name,
    fileId: targetFile.id,
    fileName: targetFile.name,
    startChunk: actualStartChunk,
    endChunk: actualEndChunk,
    totalChunks,
    content: stitchedText.slice(0, maxChars),
    snippet: picked[0]!.content.slice(0, 320),
    hasMore,
    nextStartChunk: hasMore ? actualEndChunk + 1 : undefined
  };
}

/**
 * Merges contiguous/nearby local KB hits and expands short chunks with ±1 neighbor
 * so search results don't sever numbered clauses mid-sentence.
 */
export function formatExpandedKbHitsForPrompt(
  appDb: AppDatabase,
  tenantId: string,
  hits: KbSearchHitDTO[],
  opts?: { expandNeighbors?: boolean; maxPerBlockChars?: number }
): string {
  if (hits.length === 0) return '';
  const expandNeighbors = opts?.expandNeighbors !== false;
  const maxPerBlockChars = opts?.maxPerBlockChars ?? 1750;

  const getChunksForFile = (fileId: string) =>
    appDb.db
      .prepare('SELECT chunk_index, content FROM kb_chunks WHERE file_id = ? AND tenant_id = ? ORDER BY chunk_index ASC')
      .all(fileId, tenantId) as Array<{ chunk_index: number; content: string }>;

  const covered = new Set<string>();
  const blocks: string[] = [];

  for (const hit of hits) {
    const key = `${hit.fileId}#${hit.chunkIndex}`;
    if (covered.has(key)) continue;

    if (!hit.fileId || hit.fileId === 'ext') {
      covered.add(key);
      blocks.push(`[出处：${hit.kbName} / ${hit.fileName} #片段${hit.chunkIndex}]\n${hit.snippet}`);
      continue;
    }

    const allChunks = getChunksForFile(hit.fileId);
    if (allChunks.length === 0) {
      covered.add(key);
      blocks.push(`[出处：${hit.kbName} / ${hit.fileName} #片段${hit.chunkIndex}]\n${hit.snippet}`);
      continue;
    }

    const pos = allChunks.findIndex((c) => c.chunk_index === hit.chunkIndex);
    if (pos < 0) {
      covered.add(key);
      blocks.push(`[出处：${hit.kbName} / ${hit.fileName} #片段${hit.chunkIndex}（共${allChunks.length}段）]\n${hit.snippet}`);
      continue;
    }

    // Collect contiguous hits in same file + ±1 neighbor when chunks are short (<720 chars)
    let lo = pos;
    let hi = pos;
    const sameFileHitIndices = new Set(
      hits.filter((h) => h.fileId === hit.fileId).map((h) => h.chunkIndex)
    );
    while (lo > 0 && sameFileHitIndices.has(allChunks[lo - 1]!.chunk_index)) lo -= 1;
    while (hi < allChunks.length - 1 && sameFileHitIndices.has(allChunks[hi + 1]!.chunk_index)) hi += 1;

    if (expandNeighbors) {
      const curTextLen = stitchKbChunks(allChunks.slice(lo, hi + 1)).fullText.length;
      if (curTextLen < 720) {
        if (hi < allChunks.length - 1) hi += 1;
        if (lo > 0 && stitchKbChunks(allChunks.slice(lo, hi + 1)).fullText.length < 1150) lo -= 1;
      }
    }

    const slice = allChunks.slice(lo, hi + 1);
    for (const c of slice) {
      covered.add(`${hit.fileId}#${c.chunk_index}`);
    }
    const stitched = stitchKbChunks(slice).fullText;
    const clipped = stitched.length > maxPerBlockChars ? `${stitched.slice(0, maxPerBlockChars)}…` : stitched;
    const startNo = slice[0]!.chunk_index;
    const endNo = slice[slice.length - 1]!.chunk_index;
    const rangeTag = startNo === endNo ? `#片段${startNo}` : `#片段${startNo}-${endNo}`;
    blocks.push(
      `[出处：${hit.kbName} / ${hit.fileName} ${rangeTag}]（全文共 ${allChunks.length} 段，如需继续看前后完整条款请调 read_knowledge_base_file）\n${clipped}`
    );
  }

  return blocks.join('\n\n');
}

export function resolveKbCitationForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  rawCitation: string,
  quote?: string,
  opts?: { kbId?: string; fileId?: string; chunkIndex?: number }
): KbCitationResolveResponse {
  const cleanCitation = String(rawCitation || '').trim();
  const hasExplicitFileId = Boolean(opts?.fileId && opts.fileId.trim());
  if (!cleanCitation && !hasExplicitFileId) {
    return { found: false, citation: '', reason: '缺少引用出处信息' };
  }

  // Parse `[出处：知识库名 / 文件名 #片段N]`, `出处：《文档名》｜章节`, or plain filename
  let inner = cleanCitation
    .replace(/^\[?(?:出处|来源|引自|参考)[：:]\s*/i, '')
    .replace(/\]$/, '')
    .trim();

  // Preserve section suffix after `｜` or `|` as a location hint before matching filename
  let sectionHint = '';
  const pipeIdx = inner.search(/[｜|]/);
  if (pipeIdx > 0) {
    sectionHint = inner.slice(pipeIdx + 1).trim();
    inner = inner.slice(0, pipeIdx).trim();
  }

  let requestedChunkIndex: number | undefined =
    opts?.chunkIndex !== undefined && Number.isFinite(opts.chunkIndex) && opts.chunkIndex > 0
      ? Math.floor(opts.chunkIndex)
      : undefined;
  const chunkMatch = inner.match(/[#＃]\s*(?:片段|第)?\s*(\d+)(?:\s*[-–—~至]\s*\d+)?/);
  if (chunkMatch) {
    if (requestedChunkIndex === undefined) {
      requestedChunkIndex = Number(chunkMatch[1]);
    }
    inner = inner.replace(chunkMatch[0], '').trim();
  }

  let requestedKbName = '';
  let requestedFilePart = inner;
  if (inner.includes('/')) {
    const parts = inner.split('/').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      requestedKbName = parts[0]!;
      requestedFilePart = parts.slice(1).join('/');
    }
  }
  requestedFilePart = requestedFilePart.replace(/^[《「『"']|[》」』"']$/g, '').trim();

  const accessibleIds = listAccessibleKbIdsForUser(appDb, tenantId, userId);
  if (accessibleIds.length === 0) {
    return { found: false, citation: cleanCitation, reason: '当前空间暂无可访问的知识库文档' };
  }

  const accessibleKbs = accessibleIds
    .map((id) => getAccessibleKb(appDb, tenantId, userId, id))
    .filter((k): k is KbRow => Boolean(k));
  const kbMap = new Map(accessibleKbs.map((k) => [k.id, k]));
  const placeholders = accessibleKbs.map(() => '?').join(',');
  const files = appDb.db
    .prepare(`SELECT * FROM kb_files WHERE tenant_id = ? AND kb_id IN (${placeholders})`)
    .all(tenantId, ...accessibleKbs.map((k) => k.id)) as unknown as KbFileRow[];

  let bestFile: KbFileRow | null = null;
  if (hasExplicitFileId) {
    bestFile =
      files.find(
        (f) => f.id === opts!.fileId!.trim() && (!opts?.kbId || f.kb_id === opts.kbId)
      ) || null;
  }
  if (!bestFile && requestedFilePart) {
    bestFile = findBestMatchingKbFile(files, kbMap, requestedFilePart, requestedKbName);
  }

  if (!bestFile) {
    return {
      found: false,
      citation: cleanCitation || opts?.fileId || '',
      reason: `未在当前有权限的知识库中找到文档「${requestedFilePart || inner || opts?.fileId || ''}」`
    };
  }

  const kb = kbMap.get(bestFile.kb_id)!;
  const fileChunks = appDb.db
    .prepare('SELECT chunk_index, content FROM kb_chunks WHERE file_id = ? AND tenant_id = ? ORDER BY chunk_index ASC')
    .all(bestFile.id, tenantId) as Array<{ chunk_index: number; content: string }>;

  const ext = (bestFile.ext || '').toLowerCase();
  const isChunkStitchedDoc =
    fileChunks.length > 0 && ['.pdf', '.doc', '.docx', '.xlsx', '.xls', '.ppt', '.pptx'].includes(ext);
  const stitched = fileChunks.length > 0 ? stitchKbChunks(fileChunks) : null;
  const fullContent = isChunkStitchedDoc && stitched
    ? stitched.fullText
    : readKbFileFullText(appDb, tenantId, bestFile);

  let matchedChunkIndex: number | undefined;
  let highlightSnippet = '';
  let highlightStart: number | undefined;
  let highlightEnd: number | undefined;

  const effectiveQuote = [quote?.trim() || '', sectionHint].filter(Boolean).join(' ').trim();

  if (requestedChunkIndex !== undefined) {
    const exact = fileChunks.find((c) => c.chunk_index === requestedChunkIndex);
    if (exact) {
      matchedChunkIndex = exact.chunk_index;
      highlightSnippet = exact.content.trim();
    }
  }

  if (!highlightSnippet && effectiveQuote.length >= 3 && fileChunks.length > 0) {
    const rawTerms = tokenizeQuery(effectiveQuote);
    const qTerms = rawTerms.filter((t) => !AUTO_KB_STOP_TERMS.has(t));
    let topChunk: { chunk_index: number; content: string } | null = null;
    let topScore = 0;
    for (const c of fileChunks) {
      const s = scoreChunk(c.content, effectiveQuote, qTerms.length ? qTerms : rawTerms);
      if (s > topScore) {
        topScore = s;
        topChunk = c;
      }
    }
    if (topChunk && topScore > 0) {
      matchedChunkIndex = topChunk.chunk_index;
      highlightSnippet = topChunk.content.trim();
    }
  }

  if (!highlightSnippet && fileChunks.length > 0) {
    matchedChunkIndex = fileChunks[0]!.chunk_index;
    highlightSnippet = fileChunks[0]!.content.trim();
  }

  if (matchedChunkIndex !== undefined && isChunkStitchedDoc && stitched) {
    const range = stitched.ranges.get(matchedChunkIndex);
    if (range && range.end > range.start) {
      highlightStart = range.start;
      highlightEnd = range.end;
    }
  } else if (highlightSnippet && fullContent) {
    const directIdx = fullContent.indexOf(highlightSnippet);
    if (directIdx >= 0) {
      highlightStart = directIdx;
      highlightEnd = directIdx + highlightSnippet.length;
    }
  }

  return {
    found: true,
    citation: cleanCitation || `[出处：${kb.name} / ${bestFile.name}${matchedChunkIndex ? ` #片段${matchedChunkIndex}` : ''}]`,
    kbId: kb.id,
    kbName: kb.name,
    fileId: bestFile.id,
    fileName: bestFile.name,
    fileType: bestFile.file_type,
    ext: bestFile.ext,
    updatedAt: bestFile.updated_at,
    content: fullContent,
    matchedChunkIndex,
    totalChunks: fileChunks.length || undefined,
    highlightSnippet: highlightSnippet.slice(0, 760),
    highlightStart,
    highlightEnd
  };
}

export async function searchKnowledgeBasesForUser(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  kbIds: string[],
  query: string,
  topK = 5
): Promise<KbSearchHitDTO[]> {
  const cleanIds = kbIds.filter(id => Boolean(id) && !PROTECTED_EXTERNAL_KB_IDS.has(id));
  if (cleanIds.length === 0 || !query.trim()) return [];

  // Strictly resolve ONLY accessible TeachCub-managed KBs
  const accessibleKbs = cleanIds
    .map(id => getAccessibleKb(appDb, tenantId, userId, id))
    .filter((k): k is KbRow => Boolean(k));
  if (accessibleKbs.length === 0) return [];

  const kbNameMap = new Map(accessibleKbs.map(k => [k.id, k.name]));
  const allowedIds = accessibleKbs.map(k => k.id);

  // 1. Optional live query to mapped isolated external KBs (never touches protected host KBs)
  const hits: KbSearchHitDTO[] = [];
  const cfg = getEngineConfig(appDb, tenantId);
  const mappedExtIds = accessibleKbs
    .map(k => k.external_kb_id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0 && !PROTECTED_EXTERNAL_KB_IDS.has(id));

  if (cfg.apiKey && mappedExtIds.length > 0) {
    const extToLocal = new Map(accessibleKbs.filter(k => k.external_kb_id).map(k => [k.external_kb_id!, k]));
    for (const extKbId of mappedExtIds) {
      const mapped = extToLocal.get(extKbId);
      if (!mapped) continue;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4500);
        const resp = await fetch(`${cfg.baseUrl}/api/v1/knowledge-bases/${encodeURIComponent(extKbId)}/hybrid-search`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-API-Key': cfg.apiKey },
          body: JSON.stringify({
            query_text: query.trim(),
            match_count: topK
          }),
          signal: controller.signal
        });
        clearTimeout(timer);
        if (resp.ok) {
          const json = (await resp.json()) as { data?: Array<Record<string, unknown>> };
          for (const item of json?.data || []) {
            const content = String(item.content || '').trim();
            if (!content) continue;
            hits.push({
              kbId: mapped.id,
              kbName: mapped.name,
              fileId: String(item.knowledge_id || 'ext'),
              fileName: String(item.knowledge_title || item.source || '知识库文档'),
              chunkIndex: Number(item.chunk_index || 1),
              snippet: content.slice(0, 900),
              score: Number(item.score || 1),
              retrievalMode: 'external'
            });
          }
        }
      } catch {
        // Fall back cleanly to local chunk index
      }
    }
  }

  if (hits.length >= topK) return hits.slice(0, topK);

  // 2. Local SQLite hybrid retrieval:
  //    - Keyword-only path uses SQLite FTS5 trigram + SQL instr prefilter (sub-millisecond at 10k+ chunks)
  //    - Vector hybrid path loads embeddings with decoded Float32Array cache
  const placeholders = allowedIds.map(() => '?').join(',');
  const terms = tokenizeQuery(query);

  interface ScoredCandidate {
    hit: KbSearchHitDTO;
    fullContent: string;
    kwScore: number;
    cosSim: number;
  }

  let candidates: ScoredCandidate[] = [];
  let usedVectorSearch = false;

  const embCfg = getUserKbModelSlot(appDb, tenantId, userId, 'embedding');
  if (embCfg) {
    const embRows = appDb.db
      .prepare(
        `SELECT chunk_id, dims, vector_blob, updated_at
         FROM kb_chunk_embeddings
         WHERE tenant_id = ? AND kb_id IN (${placeholders}) AND model = ?`
      )
      .all(tenantId, ...allowedIds, embCfg.model) as unknown as Array<{
      chunk_id: string;
      dims: number;
      vector_blob: Uint8Array;
      updated_at: string;
    }>;

    if (embRows.length > 0) {
      const queryVecs = await requestEmbeddingsBatch(embCfg, [query.trim()]);
      const queryVec = queryVecs?.[0];
      if (queryVec && queryVec.length > 0) {
        const chunkRows = appDb.db
          .prepare(`SELECT * FROM kb_chunks WHERE tenant_id = ? AND kb_id IN (${placeholders})`)
          .all(tenantId, ...allowedIds) as unknown as KbChunkRow[];
        if (chunkRows.length === 0) {
          return hits.slice(0, topK);
        }
        const keywordScores = chunkRows.map((row) => scoreChunk(row.content, query, terms, row.file_name));
        const maxKwScore = keywordScores.reduce((max, s) => (s > max ? s : max), 0);

        usedVectorSearch = true;
        const vecMap = new Map<string, Float32Array>();
        for (const r of embRows) {
          const decoded = decodeFloat32BlobCached(
            `${r.chunk_id}:${r.dims}:${r.updated_at}`,
            r.vector_blob,
            r.dims
          );
          if (decoded && decoded.length === queryVec.length) {
            vecMap.set(r.chunk_id, decoded);
          }
        }
        const kwDenom = Math.max(maxKwScore, 10);
        for (let i = 0; i < chunkRows.length; i++) {
          const row = chunkRows[i]!;
          const kwScore = keywordScores[i]!;
          const normKw = kwScore > 0 ? Math.min(1, kwScore / kwDenom) : 0;
          const chunkVec = vecMap.get(row.id);
          const cosSim = chunkVec ? Math.max(0, cosineSimilarity(queryVec, chunkVec)) : 0;
          const hasSemanticHit = cosSim >= VECTOR_SIM_MIN_THRESHOLD;

          if (hasSemanticHit || kwScore > 0) {
            const fusedScore = Number((0.62 * cosSim + 0.38 * normKw).toFixed(4));
            const mode: KbSearchHitDTO['retrievalMode'] =
              hasSemanticHit && kwScore > 0 ? 'hybrid' : hasSemanticHit ? 'vector' : 'keyword';
            candidates.push({
              fullContent: row.content,
              kwScore,
              cosSim,
              hit: {
                kbId: row.kb_id,
                kbName: kbNameMap.get(row.kb_id) || '知识库',
                fileId: row.file_id,
                fileName: row.file_name,
                chunkIndex: row.chunk_index,
                snippet: row.content.slice(0, 900),
                score: fusedScore,
                retrievalMode: mode
              }
            });
          }
        }
      }
    }
  }

  // Fallback to pure local keyword scoring via FTS5 / SQL prefilter when embedding is disabled, unavailable, or empty
  if (!usedVectorSearch) {
    const candidateRows = fetchCandidateChunksForKeywordSearch(appDb, tenantId, allowedIds, query, terms, 400);
    for (const row of candidateRows) {
      const kwScore = scoreChunk(row.content, query, terms, row.file_name);
      if (kwScore > 0) {
        candidates.push({
          fullContent: row.content,
          kwScore,
          cosSim: 0,
          hit: {
            kbId: row.kb_id,
            kbName: kbNameMap.get(row.kb_id) || '知识库',
            fileId: row.file_id,
            fileName: row.file_name,
            chunkIndex: row.chunk_index,
            snippet: row.content.slice(0, 900),
            score: kwScore,
            retrievalMode: 'keyword'
          }
        });
      }
    }
  }

  // Only fall back to leading chunks when the user explicitly selected a non-official user KB and asked for a general overview;
  // NEVER dump unrelated 官方使用说明 chunks as fake score=0.5 matches!
  const asksOverview = /总结|概览|目录|有哪些|全部内容|大纲|介绍|概貌|列出/i.test(query);
  if (candidates.length === 0 && asksOverview) {
    const nonOfficialKbIds = allowedIds.filter((id) => !id.startsWith(OFFICIAL_DOCS_KB_PREFIX));
    if (nonOfficialKbIds.length > 0) {
      const noPh = nonOfficialKbIds.map(() => '?').join(',');
      const leadingChunks = appDb.db
        .prepare(
          `SELECT * FROM kb_chunks
           WHERE tenant_id = ? AND kb_id IN (${noPh})
           ORDER BY file_id ASC, chunk_index ASC
           LIMIT ?`
        )
        .all(tenantId, ...nonOfficialKbIds, Math.min(topK, 3)) as unknown as KbChunkRow[];
      for (const row of leadingChunks) {
        candidates.push({
          fullContent: row.content,
          kwScore: 0.5,
          cosSim: 0,
          hit: {
            kbId: row.kb_id,
            kbName: kbNameMap.get(row.kb_id) || '知识库',
            fileId: row.file_id,
            fileName: row.file_name,
            chunkIndex: row.chunk_index,
            snippet: row.content.slice(0, 900),
            score: 0.5,
            retrievalMode: 'keyword'
          }
        });
      }
    }
  }

  // Filter out weak / off-topic noise hits so irrelevant docs never pollute 参考来源 chips!
  const isTeloHelpQuery = isTeloProductUsageQuery(query);
  const onlyOfficialSelected = accessibleKbs.every((k) => k.id.startsWith(OFFICIAL_DOCS_KB_PREFIX));
  candidates = candidates.filter((c) => {
    const isOfficial = c.hit.kbId.startsWith(OFFICIAL_DOCS_KB_PREFIX);
    if (isOfficial && !isTeloHelpQuery) {
      // Off-topic business task searching across KBs: require strong keyword match (or strong semantic + keyword corroboration)
      const kwMin = onlyOfficialSelected ? 5.2 : 6.4;
      return c.kwScore >= kwMin || (c.cosSim >= 0.62 && c.kwScore >= 2.0);
    }
    if (asksOverview && c.hit.score >= 0.5) return true;
    if (usedVectorSearch) {
      return c.cosSim >= 0.28 || c.kwScore >= 1.8;
    }
    return c.kwScore >= 1.8;
  });

  candidates.sort((a, b) => b.hit.score - a.hit.score);

  // 3. Optional secondary Rerank over top 12-20 candidates (gracefully falls back on error)
  const rerankCfg = getUserKbModelSlot(appDb, tenantId, userId, 'rerank');
  if (rerankCfg && candidates.length > 0) {
    const poolSize = Math.min(candidates.length, Math.min(Math.max(topK * 3, 12), 20));
    const pool = candidates.slice(0, poolSize);
    const reranked = await requestRerank(
      rerankCfg,
      query.trim(),
      pool.map((c) => `文档：${c.hit.fileName}\n${c.fullContent}`.slice(0, 1500)),
      Math.min(topK, pool.length)
    );
    if (reranked && reranked.length > 0) {
      candidates = reranked
        .filter((item) => {
          const orig = pool[item.index];
          if (!orig) return false;
          const isOfficial = orig.hit.kbId.startsWith(OFFICIAL_DOCS_KB_PREFIX);
          const minRerank = isOfficial && !isTeloHelpQuery ? 0.45 : 0.12;
          return Number(item.score || 0) >= minRerank;
        })
        .map((item) => {
          const orig = pool[item.index]!;
          return {
            fullContent: orig.fullContent,
            kwScore: orig.kwScore,
            cosSim: orig.cosSim,
            hit: {
              ...orig.hit,
              score: Number(item.score.toFixed(4)),
              retrievalMode: 'reranked'
            }
          };
        });
    }
  }

  const existingKeys = new Set(hits.map((h) => `${h.fileName}#${h.chunkIndex}`));
  for (const c of candidates) {
    if (hits.length >= topK) break;
    const key = `${c.hit.fileName}#${c.hit.chunkIndex}`;
    if (!existingKeys.has(key)) {
      hits.push(c.hit);
      existingKeys.add(key);
    }
  }
  return hits.slice(0, topK);
}

const reparsingKbInFlight = new Set<string>();

/**
 * Automatically re-extracts & indexes any legacy KB files stored on disk that have 0 chunks
 * (for example Chinese CIDFont PDFs uploaded prior to the full PDF.js text extractor).
 */
async function reparseZeroChunkFilesForKb(
  appDb: AppDatabase,
  tenantId: string,
  userId: string,
  kbId: string,
  opts: { allowVlm?: boolean; embedSync?: boolean } = {}
): Promise<number> {
  const lockKey = `${tenantId}:${kbId}`;
  if (reparsingKbInFlight.has(lockKey)) return 0;
  reparsingKbInFlight.add(lockKey);
  try {
    const zeroFiles = appDb.db
      .prepare(
        `SELECT * FROM kb_files
         WHERE tenant_id = ? AND kb_id = ? AND chunk_count = 0`
      )
      .all(tenantId, kbId) as unknown as KbFileRow[];
    if (zeroFiles.length === 0) return 0;

    let totalNewChunks = 0;
    const newlyInserted: Array<{ id: string; fileId: string; content: string }> = [];
    const insertChunk = appDb.db.prepare(
      `INSERT INTO kb_chunks (id, tenant_id, kb_id, file_id, file_name, chunk_index, content)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );

    for (const row of zeroFiles) {
      const ext = (row.ext || path.extname(row.name)).toLowerCase();
      const isImg = Boolean(VLM_IMAGE_MIME_BY_EXT[ext]);
      if (isImg && !opts.allowVlm) continue;
      const absPath = path.resolve(appDb.uploadsDir, row.storage_rel_path);
      if (!fs.existsSync(absPath)) continue;
      const buffer = fs.readFileSync(absPath);
      let extracted = await extractTextForIndexingAsync(row.name, buffer);
      const isOfficeArchive = ext === '.docx' || ext === '.pptx' || ext === '.xlsx';
      if (
        opts.allowVlm &&
        (isImg || (ext === '.pdf' && countMeaningfulChars(extracted) < 40) || isOfficeArchive)
      ) {
        const vlmCfg = getUserKbModelSlot(appDb, tenantId, userId, 'vlm');
        if (vlmCfg) {
          const vlmMd = await extractTextWithVlm(vlmCfg, row.name, ext, buffer);
          if (vlmMd) {
            extracted =
              (ext === '.pdf' || isOfficeArchive) && extracted.trim().length > 0
                ? `${extracted.trim()}\n\n${vlmMd}`
                : vlmMd;
          }
        }
      }
      const chunks = chunkText(extracted);
      if (chunks.length === 0) continue;

      appDb.db.prepare('DELETE FROM kb_chunks WHERE file_id = ? AND tenant_id = ?').run(row.id, tenantId);
      chunks.forEach((chunk, idx) => {
        const chunkId = newId('kbc');
        insertChunk.run(chunkId, tenantId, kbId, row.id, row.name, idx + 1, chunk);
        newlyInserted.push({ id: chunkId, fileId: row.id, content: chunk });
      });
      const now = new Date().toISOString();
      appDb.db
        .prepare("UPDATE kb_files SET chunk_count = ?, status = 'ready', updated_at = ? WHERE id = ?")
        .run(chunks.length, now, row.id);
      totalNewChunks += chunks.length;
    }

    if (totalNewChunks > 0) {
      appDb.db.prepare('UPDATE knowledge_bases SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), kbId);
      const embCfg = getUserKbModelSlot(appDb, tenantId, userId, 'embedding');
      if (embCfg && newlyInserted.length > 0) {
        if (opts.embedSync) {
          await embedAndStoreChunks(appDb, tenantId, kbId, embCfg, newlyInserted);
        } else {
          void embedAndStoreChunks(appDb, tenantId, kbId, embCfg, newlyInserted).catch(() => {});
        }
      }
    }
    return totalNewChunks;
  } finally {
    reparsingKbInFlight.delete(lockKey);
  }
}

export function createKnowledgeBaseRouter(appDb: AppDatabase): Router {
  const router = Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 25 * 1024 * 1024 }
  });

  const assertKbWriteAccess = (
    kb: KbRow,
    user: { id: string; role: string },
    res: { status: (code: number) => { json: (body: unknown) => void } }
  ): boolean => {
    if (kb.id.startsWith(OFFICIAL_DOCS_KB_PREFIX) && user.role !== 'admin') {
      res.status(403).json({ error: '官方使用说明仅管理员可修改或增删文档' });
      return false;
    }
    if (kb.scope === 'shared' && kb.user_id !== user.id && user.role !== 'admin') {
      res.status(403).json({ error: '无权修改或增删他人共享知识库中的文档' });
      return false;
    }
    return true;
  };

  // Engine status & configuration (never exposes third-party brand names)
  router.get('/knowledge-bases/engine', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const engine = await getKbEngineStatus(appDb, user.tenantId);
    res.json({ engine });
  });

  router.patch('/knowledge-bases/engine', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: '仅系统管理员可修改知识库文档解析服务地址与密钥' });
      return;
    }
    const body = (req.body || {}) as UpdateKbEngineRequest;
    const current = getEngineConfig(appDb, user.tenantId);
    let baseUrl = current.baseUrl;
    if (body.baseUrl !== undefined && body.baseUrl.trim() !== '') {
      const checked = validateExternalEngineUrl(body.baseUrl);
      if (!checked.ok) {
        res.status(400).json({ error: checked.error });
        return;
      }
      baseUrl = checked.normalized;
    }
    const hostChanged = normalizeUrlOrigin(baseUrl) !== normalizeUrlOrigin(current.baseUrl);
    // Security: if admin changes engine host without supplying a new apiKey, clear stored key to avoid forwarding credentials to a different host
    const nextApiKey =
      body.apiKey !== undefined ? body.apiKey.trim() : hostChanged ? '' : current.apiKey;
    const apiKeyEnc = appDb.secretBox.encrypt(nextApiKey);
    const now = new Date().toISOString();

    appDb.db
      .prepare(
        `INSERT INTO kb_engine_configs (tenant_id, base_url, api_key_enc, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(tenant_id) DO UPDATE SET base_url = excluded.base_url, api_key_enc = excluded.api_key_enc, updated_at = excluded.updated_at`
      )
      .run(user.tenantId, baseUrl, apiKeyEnc, now);

    const engine = await getKbEngineStatus(appDb, user.tenantId);
    res.json({ engine });
  });

  router.post('/knowledge-bases/engine/test', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    if (user.role !== 'admin') {
      res.status(403).json({ error: '仅系统管理员可测试知识库外部解析服务连通性' });
      return;
    }
    const cfg = getEngineConfig(appDb, user.tenantId);
    const probe = await probeExternalEngine(cfg.baseUrl);
    const engine = await getKbEngineStatus(appDb, user.tenantId);
    let ok = probe.reachable;
    let message: string;
    if (!probe.reachable) {
      message = `未检测到 ${cfg.baseUrl} 在线，当前使用内建检索`;
    } else if (!cfg.apiKey) {
      message = `端口在线（${probe.latencyMs}ms），尚未填接口密钥，当前使用内建检索`;
    } else {
      // Read-only key auth probe (never exposes or returns external KB data)
      let keyValid = false;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3500);
        const authResp = await fetch(`${cfg.baseUrl}/api/v1/knowledge-bases`, {
          method: 'GET',
          headers: { 'X-API-Key': cfg.apiKey },
          signal: controller.signal
        });
        clearTimeout(timer);
        keyValid = authResp.ok;
      } catch {
        keyValid = false;
      }
      ok = keyValid;
      message = keyValid
        ? `文档解析服务与密钥均校验通过（${probe.latencyMs}ms）`
        : `端口在线，但接口密钥校验未通过，请核对密钥后重试`;
    }
    res.json({ ok, latencyMs: probe.latencyMs, message, engine });
  });

  router.post('/knowledge-bases/search', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body || {}) as { kbIds?: string[]; query?: string; topK?: number };
    const kbIds = Array.isArray(body.kbIds) ? body.kbIds.map(String) : [];
    const query = String(body.query || '').trim();
    const topK = Math.min(Math.max(Number(body.topK || 5), 1), 15);
    const hits = await searchKnowledgeBasesForUser(appDb, user.tenantId, user.id, kbIds, query, topK);
    res.json({ hits });
  });

  // v0.9.0+: Resolve inline `[出处：...]` or structured `{ kbId, fileId, chunkIndex }` citation into accessible KB document + highlighted chunk
  router.get('/knowledge-bases/resolve-citation', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    ensureOfficialDocsKbForTenant(appDb, user.tenantId, user.id);
    const citation = String(req.query.citation || '').trim();
    const quote = String(req.query.quote || '').trim() || undefined;
    const kbId = String(req.query.kbId || '').trim() || undefined;
    const fileId = String(req.query.fileId || '').trim() || undefined;
    const rawChunk = req.query.chunkIndex !== undefined ? Number(req.query.chunkIndex) : undefined;
    const chunkIndex = rawChunk !== undefined && Number.isFinite(rawChunk) && rawChunk > 0 ? Math.floor(rawChunk) : undefined;
    const result = resolveKbCitationForUser(appDb, user.tenantId, user.id, citation, quote, {
      kbId,
      fileId,
      chunkIndex
    });
    res.json(result);
  });

  router.get('/knowledge-bases', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    ensureOfficialDocsKbForTenant(appDb, user.tenantId, user.id);
    const rows = appDb.db
      .prepare(
        `SELECT kb.*, (SELECT COUNT(*) FROM kb_files f WHERE f.kb_id = kb.id) AS file_count
         FROM knowledge_bases kb
         WHERE kb.tenant_id = ? AND (kb.user_id = ? OR kb.scope = 'shared')
         ORDER BY CASE WHEN kb.id LIKE 'kb_official_%' THEN 0 ELSE 1 END, kb.updated_at DESC`
      )
      .all(user.tenantId, user.id) as unknown as KbRow[];

    const visible = rows.filter(
      r => r.scope !== 'shared' || canUserAccessSharedKb(appDb, user.tenantId, user.id, user.role, r.id)
    );
    const engine = await getKbEngineStatus(appDb, user.tenantId);
    res.json({
      knowledgeBases: mapKbRowsWithVectorStats(appDb, user.tenantId, user.id, visible),
      engine
    });
  });

  router.post('/knowledge-bases', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = (req.body || {}) as Partial<CreateKbRequest>;
    const name = (body.name || '').trim();
    if (!name) {
      res.status(400).json({ error: '请输入知识库名称' });
      return;
    }
    const description = (body.description || '').trim();
    const scope: KbScope = body.scope === 'shared' ? 'shared' : 'personal';

    const cfg = getEngineConfig(appDb, user.tenantId);
    const externalKbId = await createExternalIsolatedKb(cfg.baseUrl, cfg.apiKey, name, description);
    const engine: 'weknora' | 'local' = externalKbId ? 'weknora' : 'local';

    const id = newId('kb');
    const now = new Date().toISOString();
    appDb.db
      .prepare(
        `INSERT INTO knowledge_bases (id, tenant_id, user_id, name, description, scope, external_kb_id, engine, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, user.tenantId, user.id, name, description, scope, externalKbId, engine, now, now);

    const created = getAccessibleKb(appDb, user.tenantId, user.id, id)!;
    const [dto] = mapKbRowsWithVectorStats(appDb, user.tenantId, user.id, [created]);
    res.status(201).json({ knowledgeBase: dto! });
  });

  router.patch('/knowledge-bases/:id', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = getAccessibleKb(appDb, user.tenantId, user.id, req.params.id);
    if (!existing || (existing.user_id !== user.id && user.role !== 'admin')) {
      res.status(404).json({ error: '未找到该知识库或无权修改' });
      return;
    }
    const body = (req.body || {}) as UpdateKbRequest;
    const name = body.name !== undefined ? body.name.trim() || existing.name : existing.name;
    const description = body.description !== undefined ? body.description.trim() : existing.description;
    const scope = body.scope === 'shared' || body.scope === 'personal' ? body.scope : existing.scope;
    const now = new Date().toISOString();

    appDb.db
      .prepare('UPDATE knowledge_bases SET name = ?, description = ?, scope = ?, updated_at = ? WHERE id = ?')
      .run(name, description, scope, now, existing.id);

    const updated = getAccessibleKb(appDb, user.tenantId, user.id, existing.id)!;
    const [dto] = mapKbRowsWithVectorStats(appDb, user.tenantId, user.id, [updated]);
    res.json({ knowledgeBase: dto! });
  });

  router.delete('/knowledge-bases/:id', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const existing = getAccessibleKb(appDb, user.tenantId, user.id, req.params.id);
    if (!existing || (existing.user_id !== user.id && user.role !== 'admin')) {
      res.status(404).json({ error: '未找到该知识库或无权删除' });
      return;
    }
    if (existing.id.startsWith(OFFICIAL_DOCS_KB_PREFIX)) {
      res.status(400).json({ error: '官方使用说明知识库为系统内置指南，不支持删除' });
      return;
    }

    if (existing.external_kb_id && !PROTECTED_EXTERNAL_KB_IDS.has(existing.external_kb_id)) {
      const cfg = getEngineConfig(appDb, user.tenantId);
      await deleteExternalIsolatedKb(cfg.baseUrl, cfg.apiKey, existing.external_kb_id);
    }

    appDb.db.prepare('DELETE FROM kb_chunk_embeddings WHERE kb_id = ? AND tenant_id = ?').run(existing.id, user.tenantId);
    appDb.db.prepare('DELETE FROM kb_chunks WHERE kb_id = ?').run(existing.id);
    appDb.db.prepare('DELETE FROM kb_files WHERE kb_id = ?').run(existing.id);
    appDb.db.prepare('DELETE FROM knowledge_bases WHERE id = ?').run(existing.id);

    const kbDir = path.join(appDb.uploadsDir, user.tenantId, 'kb', existing.id);
    if (fs.existsSync(kbDir)) {
      fs.rmSync(kbDir, { recursive: true, force: true });
    }
    res.json({ ok: true });
  });

  router.post('/knowledge-bases/:kbId/rebuild-vectors', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const kb = getAccessibleKb(appDb, user.tenantId, user.id, req.params.kbId);
    if (!kb) {
      res.status(404).json({ error: '未找到该知识库' });
      return;
    }
    const isOfficial = kb.id.startsWith(OFFICIAL_DOCS_KB_PREFIX);
    const force = Boolean((req.body as { force?: boolean } | undefined)?.force);
    if (!isOfficial && kb.scope === 'shared' && kb.user_id !== user.id && user.role !== 'admin') {
      res.status(403).json({ error: '无权为他人共享知识库重建向量索引' });
      return;
    }
    if (isOfficial && force && user.role !== 'admin') {
      res.status(403).json({ error: '仅系统管理员可强制覆写官方知识库向量索引' });
      return;
    }

    const embCfg = getUserKbModelSlot(appDb, user.tenantId, user.id, 'embedding');
    if (!embCfg) {
      res.status(400).json({ error: '请先在「设置 → 知识库检索模型」中配置并启用向量模型（Embedding）' });
      return;
    }

    const startedAt = Date.now();

    // Re-parse any previously uploaded 0-chunk files (e.g. legacy Chinese PDFs or scans) before embedding
    await reparseZeroChunkFilesForKb(appDb, user.tenantId, user.id, kb.id, {
      allowVlm: true,
      embedSync: false
    });

    // Clean any orphaned embedding rows for this KB
    appDb.db
      .prepare(
        `DELETE FROM kb_chunk_embeddings
         WHERE tenant_id = ? AND kb_id = ?
           AND chunk_id NOT IN (SELECT id FROM kb_chunks WHERE tenant_id = ? AND kb_id = ?)`
      )
      .run(user.tenantId, kb.id, user.tenantId, kb.id);

    const allChunks = appDb.db
      .prepare(
        `SELECT id, file_id, content
         FROM kb_chunks
         WHERE tenant_id = ? AND kb_id = ?
         ORDER BY file_id ASC, chunk_index ASC`
      )
      .all(user.tenantId, kb.id) as Array<{ id: string; file_id: string; content: string }>;

    const totalChunks = allChunks.length;
    if (totalChunks === 0) {
      const resp: KbRebuildVectorsResponse = {
        kbId: kb.id,
        totalChunks: 0,
        embeddedChunks: 0,
        skippedChunks: 0,
        model: embCfg.model,
        durationMs: Date.now() - startedAt,
        message: '当前知识库暂无文档分段，上传资料后将自动生成向量'
      };
      res.json(resp);
      return;
    }

    const existingSameModel = new Set<string>();
    if (!force) {
      // Non-admin users on Official KB can only backfill chunks with NO vector yet (never overwrite existing vectors)
      const existingRows =
        isOfficial && user.role !== 'admin'
          ? (appDb.db
              .prepare(
                `SELECT chunk_id FROM kb_chunk_embeddings
                 WHERE tenant_id = ? AND kb_id = ?`
              )
              .all(user.tenantId, kb.id) as Array<{ chunk_id: string }>)
          : (appDb.db
              .prepare(
                `SELECT chunk_id FROM kb_chunk_embeddings
                 WHERE tenant_id = ? AND kb_id = ? AND model = ?`
              )
              .all(user.tenantId, kb.id, embCfg.model) as Array<{ chunk_id: string }>);
      for (const r of existingRows) existingSameModel.add(r.chunk_id);
    }

    const toEmbed = allChunks
      .filter((c) => force || !existingSameModel.has(c.id))
      .map((c) => ({ id: c.id, fileId: c.file_id, content: c.content }));
    const skippedChunks = totalChunks - toEmbed.length;

    let embeddedChunks = 0;
    let failedChunks = 0;
    if (toEmbed.length > 0) {
      const result = await embedAndStoreChunks(appDb, user.tenantId, kb.id, embCfg, toEmbed);
      embeddedChunks = result.embedded;
      failedChunks = result.failed;
      if (embeddedChunks > 0) {
        appDb.db.prepare('UPDATE knowledge_bases SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), kb.id);
      }
    }

    const durationMs = Date.now() - startedAt;
    let message: string;
    if (toEmbed.length === 0) {
      message = `全部 ${totalChunks} 段已完成向量化（${embCfg.model}），无需重复计算`;
    } else if (failedChunks === 0) {
      message = `已使用「${embCfg.model}」完成 ${embeddedChunks} 段向量计算${skippedChunks > 0 ? `（跳过已有 ${skippedChunks} 段）` : ''}`;
    } else if (embeddedChunks > 0) {
      message = `已完成 ${embeddedChunks}/${toEmbed.length} 段向量计算，其余 ${failedChunks} 段因模型服务异常已保留关键词检索`;
    } else {
      message = `向量模型服务暂不可达，已保留关键词检索分块（0/${toEmbed.length} 段）`;
    }

    const resp: KbRebuildVectorsResponse = {
      kbId: kb.id,
      totalChunks,
      embeddedChunks,
      skippedChunks,
      model: embCfg.model,
      durationMs,
      message
    };
    res.json(resp);
  });

  router.get('/knowledge-bases/:id/files', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const kb = getAccessibleKb(appDb, user.tenantId, user.id, req.params.id);
    if (!kb) {
      res.status(404).json({ error: '未找到该知识库' });
      return;
    }
    // Auto-repair any legacy 0-chunk PDF/Office files stored on disk without blocking on VLM/network
    try {
      await reparseZeroChunkFilesForKb(appDb, user.tenantId, user.id, kb.id, {
        allowVlm: false,
        embedSync: false
      });
    } catch {
      // non-fatal
    }
    const rows = appDb.db
      .prepare('SELECT * FROM kb_files WHERE kb_id = ? AND tenant_id = ? ORDER BY updated_at DESC')
      .all(kb.id, user.tenantId) as unknown as KbFileRow[];
    const [kbDto] = mapKbRowsWithVectorStats(appDb, user.tenantId, user.id, [kb]);
    res.json({ knowledgeBase: kbDto!, files: rows.map(mapKbFileRow) });
  });

  router.get('/knowledge-bases/:id/files/:fileId/content', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const kb = getAccessibleKb(appDb, user.tenantId, user.id, req.params.id);
    if (!kb) {
      res.status(404).json({ error: '未找到该知识库' });
      return;
    }
    const row = appDb.db
      .prepare('SELECT * FROM kb_files WHERE id = ? AND kb_id = ? AND tenant_id = ?')
      .get(req.params.fileId, kb.id, user.tenantId) as unknown as KbFileRow | undefined;
    if (!row) {
      res.status(404).json({ error: '未找到该知识库文档' });
      return;
    }
    const absPath = path.resolve(appDb.uploadsDir, row.storage_rel_path);
    const ext = (row.ext || '').toLowerCase();
    const isPlainEditableText = ['.md', '.markdown', '.txt', '.json', '.csv', '.yaml', '.yml', '.xml', '.ts', '.js', '.py'].includes(ext);
    const isText = isPlainEditableText || ext === '.html' || ext === '.htm';
    let content = '';
    if (fs.existsSync(absPath)) {
      const buf = fs.readFileSync(absPath);
      content = isPlainEditableText ? decodeTextBufferSmart(buf) : await extractTextForIndexingAsync(row.name, buf);
    }
    if (!content.trim()) {
      const chunks = appDb.db
        .prepare('SELECT content FROM kb_chunks WHERE file_id = ? AND tenant_id = ? ORDER BY chunk_index ASC')
        .all(row.id, user.tenantId) as Array<{ content: string }>;
      content = chunks.map((c) => c.content).join('\n\n');
    }
    const resp: KbFileContentResponse = {
      file: mapKbFileRow(row),
      content: content || '（该文档暂无可展示的纯文本内容）',
      isText
    };
    res.json(resp);
  });

  // v0.7.0: Inline Markdown / Text editing inside Knowledge Base (re-writes file & re-indexes chunks + vectors)
  router.put('/knowledge-bases/:id/files/:fileId/content', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const kb = getAccessibleKb(appDb, user.tenantId, user.id, req.params.id);
    if (!kb) {
      res.status(404).json({ error: '未找到该知识库' });
      return;
    }
    if (!assertKbWriteAccess(kb, user, res)) {
      return;
    }
    const row = appDb.db
      .prepare('SELECT * FROM kb_files WHERE id = ? AND kb_id = ? AND tenant_id = ?')
      .get(req.params.fileId, kb.id, user.tenantId) as unknown as KbFileRow | undefined;
    if (!row) {
      res.status(404).json({ error: '未找到该知识库文档' });
      return;
    }
    const ext = (row.ext || '').toLowerCase();
    const editable = ['.md', '.markdown', '.txt', '.json', '.csv', '.html', '.htm', '.yaml', '.yml', '.xml'].includes(ext);
    if (!editable) {
      res.status(400).json({ error: '当前格式暂不支持直接在线编辑，仅支持 Markdown 与纯文本类文件' });
      return;
    }

    const body = (req.body || {}) as { content?: string };
    const nextContent = typeof body.content === 'string' ? body.content : '';
    const absPath = path.resolve(appDb.uploadsDir, row.storage_rel_path);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    const buf = Buffer.from(nextContent, 'utf8');
    fs.writeFileSync(absPath, buf);

    const chunks = chunkText(nextContent);
    const now = new Date().toISOString();
    appDb.db
      .prepare('UPDATE kb_files SET size_bytes = ?, chunk_count = ?, updated_at = ? WHERE id = ?')
      .run(buf.byteLength, chunks.length, now, row.id);
    appDb.db.prepare('DELETE FROM kb_chunk_embeddings WHERE file_id = ? AND tenant_id = ?').run(row.id, user.tenantId);
    appDb.db.prepare('DELETE FROM kb_chunks WHERE file_id = ? AND tenant_id = ?').run(row.id, user.tenantId);
    const insertChunk = appDb.db.prepare(
      `INSERT INTO kb_chunks (id, tenant_id, kb_id, file_id, file_name, chunk_index, content)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    const insertedChunks: Array<{ id: string; fileId: string; content: string }> = [];
    chunks.forEach((chunk, idx) => {
      const chunkId = newId('kbc');
      insertChunk.run(chunkId, user.tenantId, kb.id, row.id, row.name, idx + 1, chunk);
      insertedChunks.push({ id: chunkId, fileId: row.id, content: chunk });
    });
    if (insertedChunks.length > 0) {
      const embCfg = getUserKbModelSlot(appDb, user.tenantId, user.id, 'embedding');
      if (embCfg) {
        await embedAndStoreChunks(appDb, user.tenantId, kb.id, embCfg, insertedChunks);
      }
    }
    appDb.db.prepare('UPDATE knowledge_bases SET updated_at = ? WHERE id = ?').run(now, kb.id);

    const updated = appDb.db.prepare('SELECT * FROM kb_files WHERE id = ?').get(row.id) as unknown as KbFileRow;
    const resp: KbFileContentResponse = {
      file: mapKbFileRow(updated),
      content: nextContent,
      isText: true
    };
    res.json(resp);
  });

  router.post('/knowledge-bases/:id/files', upload.single('file'), async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const kb = getAccessibleKb(appDb, user.tenantId, user.id, req.params.id);
    if (!kb) {
      res.status(404).json({ error: '未找到该知识库' });
      return;
    }
    if (!assertKbWriteAccess(kb, user, res)) {
      return;
    }
    try {
      const uploaderName = user.displayName || user.username;
      if (req.file) {
        // Fix UTF-8 filenames sent via latin1 multipart headers
        let decodedName = req.file.originalname;
        try {
          const utf8Candidate = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
          if (/[\u4e00-\u9fa5]/.test(utf8Candidate)) decodedName = utf8Candidate;
        } catch {
          // keep original
        }
        const saved = await storeAndIndexKbFile(
          appDb,
          user.tenantId,
          user.id,
          uploaderName,
          kb,
          decodedName,
          req.file.buffer
        );
        res.status(201).json({ file: saved });
        return;
      }

      const body = (req.body || {}) as { name?: string; content?: string };
      const name = String(body.name || '').trim();
      const content = String(body.content ?? '');
      if (!name) {
        res.status(400).json({ error: '请提供文件或文件名' });
        return;
      }
      const saved = await storeAndIndexKbFile(
        appDb,
        user.tenantId,
        user.id,
        uploaderName,
        kb,
        name,
        Buffer.from(content, 'utf8')
      );
      res.status(201).json({ file: saved });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '导入知识库文件失败' });
    }
  });

  router.post('/knowledge-bases/:id/deposit-project-file', async (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const kb = getAccessibleKb(appDb, user.tenantId, user.id, req.params.id);
    if (!kb) {
      res.status(404).json({ error: '未找到目标知识库' });
      return;
    }
    if (!assertKbWriteAccess(kb, user, res)) {
      return;
    }
    const body = (req.body || {}) as { projectId?: string; fileId?: string };
    const projectId = String(body.projectId || '').trim();
    const fileId = String(body.fileId || '').trim();
    if (!projectId || !fileId) {
      res.status(400).json({ error: '请指定要存入的项目文件' });
      return;
    }
    const loaded = readProjectFileBufferForUser(appDb, user.tenantId, user.id, projectId, fileId);
    if (!loaded) {
      res.status(404).json({ error: '未找到该项目文件或无权访问' });
      return;
    }
    try {
      const saved = await storeAndIndexKbFile(
        appDb,
        user.tenantId,
        user.id,
        user.displayName || user.username,
        kb,
        loaded.file.name,
        loaded.buffer
      );
      res.status(201).json({ file: saved });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '存入知识库失败' });
    }
  });

  router.delete('/knowledge-bases/:id/files/:fileId', (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const kb = getAccessibleKb(appDb, user.tenantId, user.id, req.params.id);
    if (!kb) {
      res.status(404).json({ error: '未找到该知识库' });
      return;
    }
    if (!assertKbWriteAccess(kb, user, res)) {
      return;
    }
    const fileRow = appDb.db
      .prepare('SELECT * FROM kb_files WHERE id = ? AND kb_id = ? AND tenant_id = ?')
      .get(req.params.fileId, kb.id, user.tenantId) as unknown as KbFileRow | undefined;
    if (!fileRow) {
      res.status(404).json({ error: '未找到该知识库文件' });
      return;
    }
    const fullPath = path.join(appDb.uploadsDir, fileRow.storage_rel_path);
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
    appDb.db.prepare('DELETE FROM kb_chunk_embeddings WHERE file_id = ? AND tenant_id = ?').run(fileRow.id, user.tenantId);
    appDb.db.prepare('DELETE FROM kb_chunks WHERE file_id = ?').run(fileRow.id);
    appDb.db.prepare('DELETE FROM kb_files WHERE id = ?').run(fileRow.id);
    appDb.db.prepare('UPDATE knowledge_bases SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), kb.id);
    res.json({ ok: true });
  });

  return router;
}

/**
 * Silently embeds any un-vectorized chunks in the built-in Official Guide KB
 * right after a user enables/saves an Embedding model, so it immediately becomes
 * semantic-vector ready instead of staying at 0/12.
 */
export async function autoEmbedOfficialGuideIfNeeded(
  appDb: AppDatabase,
  user: { tenantId: string; id: string }
): Promise<void> {
  try {
    const embCfg = getUserKbModelSlot(appDb, user.tenantId, user.id, 'embedding');
    if (!embCfg) return;
    const officialKbs = appDb.db
      .prepare('SELECT id FROM knowledge_bases WHERE tenant_id = ? AND id LIKE ?')
      .all(user.tenantId, `${OFFICIAL_DOCS_KB_PREFIX}%`) as Array<{ id: string }>;
    for (const kb of officialKbs) {
      const allChunks = appDb.db
        .prepare(
          `SELECT id, file_id, content
           FROM kb_chunks
           WHERE tenant_id = ? AND kb_id = ?
           ORDER BY file_id ASC, chunk_index ASC`
        )
        .all(user.tenantId, kb.id) as Array<{ id: string; file_id: string; content: string }>;
      if (allChunks.length === 0) continue;
      const existingRows = appDb.db
        .prepare(
          `SELECT chunk_id FROM kb_chunk_embeddings
           WHERE tenant_id = ? AND kb_id = ? AND model = ?`
        )
        .all(user.tenantId, kb.id, embCfg.model) as Array<{ chunk_id: string }>;
      const existingSet = new Set(existingRows.map((r) => r.chunk_id));
      const missing = allChunks
        .filter((c) => !existingSet.has(c.id))
        .map((c) => ({ id: c.id, fileId: c.file_id, content: c.content }));
      if (missing.length > 0) {
        await embedAndStoreChunks(appDb, user.tenantId, kb.id, embCfg, missing);
      }
    }
  } catch {
    // Non-blocking best-effort background warmup; never fail model save
  }
}
