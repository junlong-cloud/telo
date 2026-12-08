import fs from 'node:fs';
import path from 'node:path';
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
import { createSessionsRouter } from './sessions.js';
import { BrowserEngineManager, createBrowserRouter } from './browser-engine.js';

export interface CreateServerOptions {
  dataDir?: string;
  repoRoot?: string;
}

export interface ServerBundle {
  app: express.Express;
  appDb: AppDatabase;
  runtime: PiRuntimeManager;
  browserEngine: BrowserEngineManager;
  close(): void;
}

export function createServer(options?: CreateServerOptions): ServerBundle {
  const defaultRoot = process.env.TEACHCUB_REPO_ROOT
    ? path.resolve(process.env.TEACHCUB_REPO_ROOT)
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const repoRoot = options?.repoRoot ?? defaultRoot;
  const appDb = initDatabase({ dataDir: options?.dataDir, repoRoot });
  cleanupInterruptedRuns(appDb);
  const browserEngine = new BrowserEngineManager({
    profilesDir: path.join(appDb.dataDir, 'browser-profiles')
  });
  const runtime = new PiRuntimeManager(appDb, browserEngine);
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
      version: '0.12.5',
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
  apiRouter.use(createChannelsRouter(appDb, runtime));
  apiRouter.use(createSessionsRouter(appDb, runtime));
  apiRouter.use(createBrowserRouter(browserEngine, appDb));
  app.use('/api', apiRouter);

  // Serve built web assets when available
  const webDist = path.join(repoRoot, 'apps', 'web', 'dist');
  if (fs.existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(webDist, 'index.html'));
    });
  }

  return {
    app,
    appDb,
    runtime,
    browserEngine,
    close() {
      void browserEngine.closeAll();
      wechatManager.stopAll();
      scheduler.stop();
      appDb.close();
    }
  };
}
