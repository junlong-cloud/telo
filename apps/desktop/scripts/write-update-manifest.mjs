/**
 * Generates `latest.json` update manifest (with exact SHA-256 and sizeBytes)
 * for a built Windows NSIS installer and copies both installer + manifest into
 * one or more release/update feed directories (e.g. Downloads\Telo-Updates).
 *
 * Usage:
 *   node apps/desktop/scripts/write-update-manifest.mjs <installerExePath> <version> [--notes-file=<json>] [--dest=<dir> ...]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const installerPath = positional[0] ? path.resolve(positional[0]) : '';
const version = (positional[1] || '').trim();

if (!installerPath || !fs.existsSync(installerPath) || !version) {
  console.error('Usage: node write-update-manifest.mjs <installerExePath> <version> [--notes="a|b"] [--dest=<dir>]');
  process.exit(1);
}

const destDirs = args
  .filter((a) => a.startsWith('--dest='))
  .map((a) => path.resolve(a.slice('--dest='.length)));

const notesArg = args.find((a) => a.startsWith('--notes='));
const notes = notesArg
  ? notesArg
      .slice('--notes='.length)
      .split('|')
      .map((s) => s.trim())
      .filter(Boolean)
  : [`升级至 Telo v${version}`];

const downloadUrlArg = args.find((a) => a.startsWith('--download-url='));
const downloadUrl = downloadUrlArg ? downloadUrlArg.slice('--download-url='.length).trim() : '';

const buf = fs.readFileSync(installerPath);
const sha256 = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
const installerFile = path.basename(installerPath);

const manifest = {
  version,
  releasedAt: new Date().toISOString(),
  installerFile,
  ...(downloadUrl ? { downloadUrl } : {}),
  sizeBytes: buf.length,
  sha256,
  notes
};

const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;

// Always write next to source installer too
const srcDir = path.dirname(installerPath);
fs.writeFileSync(path.join(srcDir, 'latest.json'), manifestJson, 'utf8');

for (const dir of destDirs) {
  fs.mkdirSync(dir, { recursive: true });
  const dstInstaller = path.join(dir, installerFile);
  if (path.resolve(dstInstaller) !== path.resolve(installerPath)) {
    fs.copyFileSync(installerPath, dstInstaller);
  }
  fs.writeFileSync(path.join(dir, 'latest.json'), manifestJson, 'utf8');
}

console.log(
  `[write-update-manifest] v${version} (${installerFile}, ${(buf.length / (1024 * 1024)).toFixed(2)} MB, sha256=${sha256.slice(0, 12)}…) -> ${[srcDir, ...destDirs].join(', ')}`
);
