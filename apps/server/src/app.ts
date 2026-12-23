import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import type { HealthResponse } from '@teachcub/shared';
import { initDatabase, type AppDatabase } from './db.js';
import { createAuthMiddleware, createAuthRouter } from './auth.js';
import { createSettingsRouter } from './settings.js';
import { createProjectsRouter } from './files.js';
import { createCatalogRouter } from './catalog.js';
import { createKnowledgeBaseRouter } from './kb.js';
import { createMemoriesRouter } from './memories.js';
import { createAdminRouter } from './admin.js';
import { createScheduledTasksRouter, startSchedulerLoop } from './scheduled.js';
import { createImRouter, createImWebhookRouter } from './im.js';
import { WeChatILinkManager } from './wechat-ilink.js';
import { createPluginsRouter } from './plugins.js';
import { createConnectorsRouter } from './connectors.js';
import { createBotsRouter } from './bots.js';
import { createChannelsRouter } from './channels.js';
import { createLibraryRouter } from './library.js';
import { cleanupInterruptedRuns, getRuntimeCapabilities } from './harness.js';
import { PiRuntimeManager } from './pi-runtime.js';
import { BackgroundRunManager } from './run-manager.js';
import { createSessionsRouter } from './sessions.js';
import { BrowserEngineManager, createBrowserRouter } from './browser-engine.js';
import {
  BrowserExtensionBridge,
  createBrowserExtAdminRouter,
  createBrowserExtPublicRouter
} from './browser-ext-bridge.js';

export interface CreateServerOptions {
  dataDir?: string;
  repoRoot?: string;
}

export interface ServerBundle {
  app: express.Express;
  appDb: AppDatabase;
  runtime: PiRuntimeManager;
  runManager: BackgroundRunManager;
  browserEngine: BrowserEngineManager;
  browserExtBridge: BrowserExtensionBridge;
  close(): void;
}

export function createServer(options?: CreateServerOptions): ServerBundle {
  const defaultRoot = process.env.TEACHCUB_REPO_ROOT
    ? path.resolve(process.env.TEACHCUB_REPO_ROOT)
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const repoRoot = options?.repoRoot ?? defaultRoot;
  const appDb = initDatabase({ dataDir: options?.dataDir, repoRoot });
  cleanupInterruptedRuns(appDb);
  const browserExtBridge = new BrowserExtensionBridge({
    dataDir: appDb.dataDir,
    repoRoot
  });
  const browserEngine = new BrowserEngineManager({
    profilesDir: path.join(appDb.dataDir, 'browser-profiles'),
    extBridge: browserExtBridge
  });
  const runtime = new PiRuntimeManager(appDb, browserEngine);
  const runManager = new BackgroundRunManager();
  const scheduler = startSchedulerLoop(appDb, runtime);
  const wechatManager = new WeChatILinkManager(appDb, runtime);
  wechatManager.resumeAllConnectedBots();
  const { requireAuth } = createAuthMiddleware(appDb);

  const app = express();
  app.use(
    cors({
      origin: true,
      credentials: true
    })
  );
  app.use(cookieParser());
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    const capabilities = getRuntimeCapabilities();
    const body: HealthResponse = {
      ok: true,
      brand: 'Telo',
      version: '0.18.2',
      piEngine: '@earendil-works/pi-agent-core@1.8.0',
      runtimeTarget: capabilities.target,
      capabilities,
      timestamp: new Date().toISOString()
    };
    res.json(body);
  });

  app.use('/api/auth', createAuthRouter(appDb));
  // Public token-authenticated IM webhook callbacks (DingTalk / Feishu / WeCom / WeChat)
  app.use('/api', createImWebhookRouter(appDb, runtime));
  // Loopback-only Chrome / Edge extension bridge (pairing code + Bearer token)
  app.use('/api/browser-ext', createBrowserExtPublicRouter(browserExtBridge));

  // Protected API routes
  const apiRouter = express.Router();
  apiRouter.use(requireAuth);
  apiRouter.use(createSettingsRouter(appDb));
  apiRouter.use(createProjectsRouter(appDb));
  apiRouter.use(createCatalogRouter(appDb));
  apiRouter.use(createLibraryRouter(appDb));
  apiRouter.use(createKnowledgeBaseRouter(appDb));
  apiRouter.use(createMemoriesRouter(appDb));
  apiRouter.use(createAdminRouter(appDb));
  apiRouter.use(createScheduledTasksRouter(appDb, runtime));
  apiRouter.use(createImRouter(appDb, runtime, wechatManager));
  apiRouter.use(createPluginsRouter(appDb));
  apiRouter.use(createConnectorsRouter(appDb));
  apiRouter.use(createBotsRouter(appDb));
  apiRouter.use(createChannelsRouter(appDb, runtime, runManager));
  apiRouter.use(createSessionsRouter(appDb, runtime, runManager));
  apiRouter.use(createBrowserRouter(browserEngine, appDb));
  apiRouter.use(createBrowserExtAdminRouter(browserExtBridge));
  app.use('/api', apiRouter);

  // Serve built web assets when available (with brotli/gzip compression + immutable cache for Vite hashed assets)
  const webDist = path.join(repoRoot, 'apps', 'web', 'dist');
  if (fs.existsSync(webDist)) {
    const compressibleExts = new Set(['.js', '.css', '.html', '.svg', '.json', '.txt', '.xml', '.wasm']);
    const compressedCache = new Map<string, { mtimeMs: number; buf: Buffer }>();
    const webDistResolved = path.resolve(webDist);

    app.use((req, res, next) => {
      if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.startsWith('/api/')) {
        next();
        return;
      }
      const acceptEnc = String(req.headers['accept-encoding'] || '');
      const enc: 'br' | 'gzip' | null = acceptEnc.includes('br')
        ? 'br'
        : acceptEnc.includes('gzip')
          ? 'gzip'
          : null;
      if (!enc) {
        next();
        return;
      }
      const rel = req.path === '/' ? 'index.html' : req.path.replace(/^\/+/, '');
      const absPath = path.resolve(webDistResolved, rel);
      if (!absPath.startsWith(webDistResolved + path.sep) && absPath !== webDistResolved) {
        next();
        return;
      }
      const ext = path.extname(absPath).toLowerCase();
      if (!compressibleExts.has(ext)) {
        next();
        return;
      }
      let stat: fs.Stats;
      try {
        stat = fs.statSync(absPath);
        if (!stat.isFile() || stat.size < 1024) {
          next();
          return;
        }
      } catch {
        next();
        return;
      }
      const cacheKey = `${enc}:${absPath}`;
      let entry = compressedCache.get(cacheKey);
      if (!entry || entry.mtimeMs !== stat.mtimeMs) {
        const raw = fs.readFileSync(absPath);
        const buf =
          enc === 'br'
            ? zlib.brotliCompressSync(raw, {
                params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 }
              })
            : zlib.gzipSync(raw, { level: 6 });
        if (compressedCache.size >= 128) {
          const oldest = compressedCache.keys().next().value;
          if (oldest) compressedCache.delete(oldest);
        }
        entry = { mtimeMs: stat.mtimeMs, buf };
        compressedCache.set(cacheKey, entry);
      }
      const isHashedAsset = req.path.startsWith('/assets/');
      res.setHeader(
        'Cache-Control',
        isHashedAsset ? 'public, max-age=31536000, immutable' : 'no-cache'
      );
      res.setHeader('Content-Encoding', enc);
      res.setHeader('Vary', 'Accept-Encoding');
      res.type(absPath);
      res.setHeader('Content-Length', String(entry.buf.byteLength));
      if (req.method === 'HEAD') {
        res.status(200).end();
      } else {
        res.status(200).send(entry.buf);
      }
    });

    app.use(
      express.static(webDist, {
        setHeaders: (res, filePath) => {
          const normalized = filePath.replace(/\\/g, '/');
          if (normalized.includes('/assets/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else if (normalized.endsWith('/index.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        }
      })
    );
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(webDist, 'index.html'));
    });
  }

  return {
    app,
    appDb,
    runtime,
    runManager,
    browserEngine,
    browserExtBridge,
    close() {
      browserExtBridge.close();
      runManager.closeAll();
      void browserEngine.closeAll();
      wechatManager.stopAll();
      scheduler.stop();
      appDb.close();
    }
  };
}
