import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from './app.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = process.env.TEACHCUB_REPO_ROOT
  ? path.resolve(process.env.TEACHCUB_REPO_ROOT)
  : path.resolve(__dirname, '..', '..', '..');

const PORT = Number(process.env.PORT || 3100);
const HOST = process.env.HOST || '127.0.0.1';

const bundle = createServer({
  repoRoot,
  dataDir: process.env.TEACHCUB_DATA_DIR || undefined
});

bundle.app.listen(PORT, HOST, () => {
  const mode = process.env.TELO_RUNTIME_TARGET === 'desktop' ? 'desktop' : 'web';
  console.log(`[Telo Server v0.12.6] listening on http://${HOST}:${PORT} (${mode})`);
  console.log('[Telo Server] 默认管理员初始账号：admin / admin123（首次运行自动初始化）');
});

let shuttingDown = false;
function gracefulShutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  bundle.close();
  process.exit(0);
}

process.on('SIGINT', gracefulShutdown);
process.on('SIGTERM', gracefulShutdown);
