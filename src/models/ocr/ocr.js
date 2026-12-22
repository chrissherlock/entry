/**
 * Receipt text and bounding-box extraction across PDF text layers,
 * compiled macOS Apple Vision helpers, and Tesseract TSV output, with
 * 2D visual row reconstruction.
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VISION_SOURCE_PATH = path.resolve(__dirname, 'ocr-vision.swift');
/**
 * Resolve the compiled-helper cache outside the application/release tree.
 * macOS uses ~/Library/Caches; Linux honours XDG_CACHE_HOME; Windows uses
 * LOCALAPPDATA. The cache is disposable and never contains accounting data.
 */
export function resolveVisionCacheDir({
  platform = process.platform,
  home = os.homedir(),
  env = process.env,
} = {}) {
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const serviceCacheDirectory = env.CACHE_DIRECTORY;
  if (pathApi.isAbsolute(serviceCacheDirectory || '')) {
    return pathApi.join(serviceCacheDirectory, 'ocr');
  }
  if (platform === 'darwin') {
    return pathApi.join(home, 'Library', 'Caches', 'Entry', 'ocr');
  }
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA;
    return pathApi.join(
      pathApi.isAbsolute(localAppData || '') ? localAppData : pathApi.join(home, 'AppData', 'Local'),
      'Entry',
      'Cache',
      'ocr'
    );
  }
  const xdgCacheHome = env.XDG_CACHE_HOME;
  const cacheRoot = pathApi.isAbsolute(xdgCacheHome || '')
    ? xdgCacheHome
    : pathApi.join(home, '.cache');
  return pathApi.join(cacheRoot, 'entry', 'ocr');
}

/**
 * Source digest + platform/architecture prevents incompatible helper reuse
 * across source revisions, architectures and operating systems.
 */
export function createVisionCacheKey({
  source,
  platform = process.platform,
  arch = process.arch,
} = {}) {
  return createHash('sha256')
    .update(source)
    .update('\\0')
    .update(platform)
    .update('\\0')
    .update(arch)
    .digest('hex')
    .slice(0, 24);
}

export function resolveVisionBinaryPath({
  cacheDir,
  source,
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const key = createVisionCacheKey({ source, platform, arch });
  return path.join(cacheDir, `vision-${key}`);
}

export function isReusableVisionBinary(binaryPath) {
  try {
    const stat = fs.statSync(binaryPath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

let visionCompilePromise = null;
let visionDisabledReason = null;

function extensionForMime(mimeType) {
  switch (mimeType) {
    case 'image/jpeg':
      return '.jpg';
    case 'image/png':
      return '.png';
    case 'image/webp':
      return '.webp';
    case 'image/gif':
      return '.gif';
    case 'application/pdf':
      return '.pdf';
    default:
      return '.bin';
  }
}

/**
 * Reconstruct visually aligned horizontal rows from 2D OCR bounding boxes.
 * Input coordinates are normalized [0..1] with top-down y.
 */
export function reconstructVisualRows(observations) {
  if (!Array.isArray(observations) || observations.length === 0) return [];

  const byPage = new Map();
  for (const obs of observations) {
    const text = String(obs.text || '').trim();
    if (!text) continue;
    const page = Number(obs.page || 1);
    if (!byPage.has(page)) byPage.set(page, []);
    byPage.get(page).push({
      text,
      x: Number(obs.x || 0),
      y: Number(obs.y || 0),
      width: Math.max(0.001, Number(obs.width || 0.01)),
      height: Math.max(0.005, Number(obs.height || 0.02)),
      confidence: Number.isFinite(Number(obs.confidence)) ? Number(obs.confidence) : 1,
      page,
    });
  }

  const pageNumbers = [...byPage.keys()].sort((a, b) => a - b);
  const allRows = [];

  for (const page of pageNumbers) {
    const items = byPage.get(page);
    // Sort top-to-bottom by vertical midpoint, then left-to-right
    items.sort((a, b) => {
      const midA = a.y + a.height / 2;
      const midB = b.y + b.height / 2;
      if (Math.abs(midA - midB) > 0.004) return midA - midB;
      return a.x - b.x;
    });

    const rowGroups = [];
    for (const item of items) {
      const itemMid = item.y + item.height / 2;
      let bestRow = null;
      let bestDist = Infinity;

      for (const row of rowGroups) {
        const tolerance = Math.max(0.011, Math.min(row.avgHeight, item.height) * 0.62);
        const dist = Math.abs(itemMid - row.midY);
        if (dist <= tolerance && dist < bestDist) {
          bestDist = dist;
          bestRow = row;
        }
      }

      if (bestRow) {
        bestRow.items.push(item);
        const count = bestRow.items.length;
        bestRow.midY = (bestRow.midY * (count - 1) + itemMid) / count;
        bestRow.avgHeight = (bestRow.avgHeight * (count - 1) + item.height) / count;
      } else {
        rowGroups.push({
          midY: itemMid,
          avgHeight: item.height,
          items: [item],
        });
      }
    }

    rowGroups.sort((a, b) => a.midY - b.midY);

    for (const group of rowGroups) {
      group.items.sort((a, b) => a.x - b.x);
      let line = '';
      for (let i = 0; i < group.items.length; i += 1) {
        const cur = group.items[i];
        if (i === 0) {
          line = cur.text;
        } else {
          const prev = group.items[i - 1];
          const gap = cur.x - (prev.x + prev.width);
          // Preserve wide column gaps (e.g. item name on left, price on right)
          line += gap > 0.05 ? '    ' : ' ';
          line += cur.text;
        }
      }
      const trimmed = line.trim();
      if (trimmed) {
        const avgConf =
          group.items.reduce((sum, it) => sum + it.confidence, 0) / group.items.length;
        allRows.push({
          text: trimmed,
          page,
          y: group.midY,
          confidence: Number(avgConf.toFixed(3)),
          segments: group.items.map((it) => ({
            text: it.text,
            x: it.x,
            width: it.width,
          })),
        });
      }
    }
  }

  return allRows;
}

/**
 * Parse Tesseract TSV output into normalized 2D observations.
 */
export function parseTesseractTsv(tsvText, pageIndex = 1) {
  const lines = String(tsvText || '').split(/\r?\n/);
  if (lines.length < 2) return [];

  let pageWidth = 1000;
  let pageHeight = 1000;
  const rawWords = [];

  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i].split('\t');
    if (cols.length < 12) continue;
    const level = Number(cols[0]);
    const left = Number(cols[6]);
    const top = Number(cols[7]);
    const width = Number(cols[8]);
    const height = Number(cols[9]);
    const conf = Number(cols[10]);
    const text = cols.slice(11).join('\t').trim();

    if (level === 1 && width > 0 && height > 0) {
      pageWidth = width;
      pageHeight = height;
      continue;
    }

    if (level === 5 && text && conf >= 0) {
      rawWords.push({ left, top, width, height, conf, text });
    }
  }

  return rawWords.map((w) => ({
    text: w.text,
    x: w.left / pageWidth,
    y: w.top / pageHeight,
    width: w.width / pageWidth,
    height: w.height / pageHeight,
    confidence: Math.max(0, Math.min(1, w.conf / 100)),
    page: pageIndex,
  }));
}

async function ensureVisionBinary() {
  if (process.platform !== 'darwin') {
    throw new Error('Apple Vision OCR is only available on macOS.');
  }
  if (visionDisabledReason) {
    throw new Error(visionDisabledReason);
  }
  if (!fs.existsSync(VISION_SOURCE_PATH)) {
    visionDisabledReason = 'Vision OCR source file is missing.';
    throw new Error(visionDisabledReason);
  }

  const source = fs.readFileSync(VISION_SOURCE_PATH);
  const cacheDir = resolveVisionCacheDir();
  fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
  const binaryPath = resolveVisionBinaryPath({ cacheDir, source });

  if (isReusableVisionBinary(binaryPath)) {
    return binaryPath;
  }

  if (!visionCompilePromise) {
    visionCompilePromise = (async () => {
      const tmpBin = `${binaryPath}.${process.pid}.${Date.now()}.tmp`;
      try {
        await execFileAsync(
          'swiftc',
          ['-O', VISION_SOURCE_PATH, '-o', tmpBin],
          { timeout: 60000, maxBuffer: 4 * 1024 * 1024 }
        );
        fs.renameSync(tmpBin, binaryPath);
        return binaryPath;
      } catch (err) {
        try {
          if (fs.existsSync(tmpBin)) fs.unlinkSync(tmpBin);
        } catch {
          // ignore cleanup failure
        }
        visionDisabledReason = `Could not compile Apple Vision OCR helper: ${err.message}`;
        throw new Error(visionDisabledReason);
      } finally {
        visionCompilePromise = null;
      }
    })();
  }

  return visionCompilePromise;
}

async function runPdfToText(filePath) {
  const { stdout } = await execFileAsync(
    'pdftotext',
    ['-layout', '-enc', 'UTF-8', filePath, '-'],
    { timeout: 15000, maxBuffer: 8 * 1024 * 1024 }
  );
  const cleaned = String(stdout || '').replace(/\r\n/g, '\n');
  const pages = cleaned.split('\f');
  const rows = [];

  pages.forEach((pageText, idx) => {
    const lines = pageText.split('\n');
    lines.forEach((line, lineIdx) => {
      const trimmed = line.trim();
      if (trimmed) {
        rows.push({
          text: trimmed,
          page: idx + 1,
          y: lineIdx / Math.max(1, lines.length),
          confidence: 1,
          segments: [{ text: trimmed, x: 0, width: 1 }],
        });
      }
    });
  });

  const nonWsCount = rows.map((r) => r.text).join('').replace(/\s+/g, '').length;
  return {
    engine: 'pdftotext',
    engineLabel: 'PDF Text',
    pages: Math.max(1, pages.filter((p) => p.trim()).length),
    rows,
    rawText: rows.map((r) => r.text).join('\n'),
    averageConfidence: 1,
    nonWsCount,
  };
}

async function runAppleVision(filePath) {
  const binaryPath = await ensureVisionBinary();
  const { stdout } = await execFileAsync(binaryPath, [filePath], {
    timeout: 30000,
    maxBuffer: 12 * 1024 * 1024,
  });
  const parsed = JSON.parse(stdout);
  const rows = reconstructVisualRows(parsed.lines || []);
  const avgConf =
    rows.length > 0
      ? Number((rows.reduce((s, r) => s + r.confidence, 0) / rows.length).toFixed(3))
      : 0;

  return {
    engine: 'apple-vision',
    engineLabel: 'Apple Vision',
    pages: Number(parsed.pages || 1),
    rows,
    rawText: rows.map((r) => r.text).join('\n'),
    averageConfidence: avgConf,
  };
}

async function runTesseract(filePath, mimeType, tmpDir) {
  const imagePaths = [];

  if (mimeType === 'application/pdf') {
    const prefix = path.join(tmpDir, 'page');
    await execFileAsync('pdftoppm', ['-png', '-r', '250', '-l', '5', filePath, prefix], {
      timeout: 25000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const generated = fs
      .readdirSync(tmpDir)
      .filter((name) => /^page-\d+\.png$/.test(name))
      .sort()
      .map((name) => path.join(tmpDir, name));
    imagePaths.push(...generated);
  } else {
    imagePaths.push(filePath);
  }

  if (imagePaths.length === 0) {
    throw new Error('Could not render PDF pages for OCR.');
  }

  const allObservations = [];
  for (let i = 0; i < imagePaths.length; i += 1) {
    const { stdout } = await execFileAsync(
      'tesseract',
      [imagePaths[i], 'stdout', '--psm', '6', 'tsv'],
      { timeout: 30000, maxBuffer: 12 * 1024 * 1024 }
    );
    const pageObs = parseTesseractTsv(stdout, i + 1);
    allObservations.push(...pageObs);
  }

  const rows = reconstructVisualRows(allObservations);
  const avgConf =
    rows.length > 0
      ? Number((rows.reduce((s, r) => s + r.confidence, 0) / rows.length).toFixed(3))
      : 0;

  return {
    engine: 'tesseract',
    engineLabel: 'Tesseract OCR',
    pages: imagePaths.length,
    rows,
    rawText: rows.map((r) => r.text).join('\n'),
    averageConfidence: avgConf,
  };
}

/**
 * Extract structured visual text rows from a receipt image or PDF buffer.
 */
export async function extractTextFromReceiptBuffer({
  buffer,
  mimeType,
  engine = process.env.OCR_ENGINE || 'auto',
}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    const err = new Error('Receipt file is empty.');
    err.status = 400;
    throw err;
  }

  const normalizedEngine = String(engine || 'auto').trim().toLowerCase();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-ocr-'));
  const filePath = path.join(tmpDir, `receipt${extensionForMime(mimeType)}`);

  try {
    // Include the initial write in the cleanup scope: write failures must not
    // leave a request-scoped temporary directory behind.
    fs.writeFileSync(filePath, buffer);

    // 1. Digital PDFs: prefer exact text layer via pdftotext before image OCR
    if (
      mimeType === 'application/pdf' &&
      (normalizedEngine === 'auto' || normalizedEngine === 'pdftotext')
    ) {
      try {
        const pdfResult = await runPdfToText(filePath);
        if (pdfResult.nonWsCount >= 25 || normalizedEngine === 'pdftotext') {
          return {
            engine: pdfResult.engine,
            engineLabel: pdfResult.engineLabel,
            pages: pdfResult.pages,
            rows: pdfResult.rows,
            rawText: pdfResult.rawText,
            averageConfidence: pdfResult.averageConfidence,
          };
        }
      } catch (err) {
        if (normalizedEngine === 'pdftotext') throw err;
        // Scanned PDF or pdftotext unavailable: fall through to image OCR
      }
    }

    const errors = [];

    // 2. macOS Apple Vision (accurate neural OCR + bounding boxes)
    if (
      (normalizedEngine === 'auto' || normalizedEngine === 'vision' || normalizedEngine === 'apple-vision') &&
      process.platform === 'darwin'
    ) {
      try {
        return await runAppleVision(filePath);
      } catch (err) {
        errors.push(`Apple Vision: ${err.message}`);
        if (normalizedEngine === 'vision' || normalizedEngine === 'apple-vision') {
          const outErr = new Error(err.message);
          outErr.status = 500;
          throw outErr;
        }
      }
    }

    // 3. Cross-platform Tesseract fallback
    if (normalizedEngine === 'auto' || normalizedEngine === 'tesseract') {
      try {
        return await runTesseract(filePath, mimeType, tmpDir);
      } catch (err) {
        errors.push(`Tesseract: ${err.message}`);
      }
    }

    const err = new Error(
      `Local OCR could not process this receipt. Ensure macOS Vision or Tesseract is installed. (${errors.join('; ')})`
    );
    err.status = 500;
    throw err;
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }
}
