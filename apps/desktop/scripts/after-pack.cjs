/**
 * Telo Desktop `afterPack` hook (offline PE icon + VersionInfo patcher via `resedit`)
 *
 * Replaces Electron's default atom icon & "Electron" metadata embedded inside `Telo.exe`
 * with Telo's multi-size `build/icon.ico` (256/128/64/48/32/16) and official product strings,
 * working 100% offline with zero external `rcedit`/`winCodeSign` downloads while preserving
 * Electron's `INTEGRITY/ELECTRONASAR` resource intact.
 */
const fs = require('node:fs');
const path = require('node:path');
const ResEdit = require('resedit');

function parseVersionTuple(ver) {
  const parts = String(ver || '0.11.4')
    .replace(/^v/i, '')
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map((n) => Math.max(0, Math.min(65535, Number.parseInt(n, 10) || 0)));
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0, parts[3] || 0];
}

function patchWindowsExecutable({ exePath, icoPath, version, productName, description, copyright }) {
  if (!fs.existsSync(exePath)) {
    throw new Error(`[after-pack] Executable not found: ${exePath}`);
  }
  if (!fs.existsSync(icoPath)) {
    throw new Error(`[after-pack] Icon file not found: ${icoPath}`);
  }

  const exeBuf = fs.readFileSync(exePath);
  const exe = ResEdit.NtExecutable.from(exeBuf, { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(exe);

  // 1. Replace embedded EXE icon group with Telo's multi-size .ico
  const icoBuf = fs.readFileSync(icoPath);
  const iconFile = ResEdit.Data.IconFile.from(icoBuf);
  const existingGroups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const primaryGroupId = existingGroups.length > 0 ? existingGroups[0].id : 1;
  const primaryLang = existingGroups.length > 0 ? existingGroups[0].lang : 1033;

  // Remove any secondary icon groups if present, then replace primary group cleanly
  for (let i = 1; i < existingGroups.length; i++) {
    const g = existingGroups[i];
    ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
      res.entries,
      g.id,
      g.lang,
      iconFile.icons.map((item) => item.data)
    );
  }
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    primaryGroupId,
    primaryLang,
    iconFile.icons.map((item) => item.data)
  );

  // 2. Patch Windows PE VersionInfo so Explorer / Taskbar / Task Manager display "Telo"
  const viList = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  if (viList.length > 0) {
    const vi = viList[0];
    const [v0, v1, v2, v3] = parseVersionTuple(version);
    vi.setFileVersion(v0, v1, v2, v3, primaryLang);
    vi.setProductVersion(v0, v1, v2, v3, primaryLang);

    const langs = vi.getAllLanguagesForStringValues();
    const targetLangs = langs.length > 0 ? langs : [{ lang: 1033, codepage: 1200 }];
    for (const langObj of targetLangs) {
      vi.setStringValues(langObj, {
        FileDescription: description || `${productName} — 高校 AI 工作伙伴`,
        ProductName: productName || 'Telo',
        OriginalFilename: `${productName || 'Telo'}.exe`,
        InternalName: productName || 'Telo',
        CompanyName: 'Telo',
        LegalCopyright: copyright || 'Copyright © 2026 Telo',
        FileVersion: `${v0}.${v1}.${v2}.${v3}`,
        ProductVersion: `${v0}.${v1}.${v2}`
      });
    }
    vi.outputToResourceEntries(res.entries);
  }

  res.outputResource(exe);
  const outBuf = Buffer.from(exe.generate());
  fs.writeFileSync(exePath, outBuf);
  return {
    iconFrames: iconFile.icons.length,
    iconGroupId: primaryGroupId,
    outputBytes: outBuf.length
  };
}

exports.patchWindowsExecutable = patchWindowsExecutable;

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const productFilename = context.packager.appInfo.productFilename || 'Telo';
  const version = context.packager.appInfo.version || '0.11.4';
  const productName = context.packager.appInfo.productName || 'Telo';
  const copyright = context.packager.appInfo.copyright || 'Copyright © 2026 Telo';
  const exePath = path.join(context.appOutDir, `${productFilename}.exe`);
  const icoPath = path.resolve(__dirname, '..', 'build', 'icon.ico');

  const result = patchWindowsExecutable({
    exePath,
    icoPath,
    version,
    productName,
    description: 'Telo — 高校 AI 工作伙伴',
    copyright
  });
  console.log(
    `[after-pack] Embedded Telo icon (${result.iconFrames} sizes, group=${result.iconGroupId}) & VersionInfo (${version}) into ${path.basename(exePath)} (${(result.outputBytes / 1024 / 1024).toFixed(1)} MB)`
  );
};
