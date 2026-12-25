import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TITLE_MIN = 45;
const TITLE_MAX = 65;
const DESC_MIN = 120;
const DESC_MAX = 155;
const SOURCE_URL = 'https://agentseo-guard.applecore-mcp.workers.dev/';
const SKIP_DIRS = new Set(['.git', 'node_modules']);

/**
 * Normalize CRLF/CR line endings to LF.
 */
export function normalizeLineEndings(text) {
  return String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function decodeBasicEntities(str) {
  return String(str ?? '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseAttributes(tagOpen) {
  const attrs = {};
  const attrRegex = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match;
  while ((match = attrRegex.exec(tagOpen)) !== null) {
    const name = match[1].toLowerCase();
    const value = decodeBasicEntities(match[2] ?? match[3] ?? match[4] ?? '');
    attrs[name] = value;
  }
  return attrs;
}

function stripTags(htmlFragment) {
  return decodeBasicEntities(String(htmlFragment ?? '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function stripNonRenderedBlocks(html) {
  return String(html ?? '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<textarea\b[^>]*>[\s\S]*?<\/textarea>/gi, '');
}

function isPrivateIpv4(hostname) {
  const m = hostname.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map((n) => Number(n));
  if ([a, b, c, d].some((n) => n < 0 || n > 255)) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isPrivateIpv6(hostname) {
  const clean = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!clean.includes(':')) return false;
  if (clean === '::1' || clean === '::') return true;
  if (clean.startsWith('fc') || clean.startsWith('fd')) return true;
  if (
    clean.startsWith('fe8') ||
    clean.startsWith('fe9') ||
    clean.startsWith('fea') ||
    clean.startsWith('feb')
  ) {
    return true;
  }
  if (clean.includes('::ffff:')) {
    const v4Part = clean.split('::ffff:').pop();
    if (v4Part && isPrivateIpv4(v4Part)) return true;
  }
  return false;
}

/**
 * Validate that a URL is an absolute public https:// address.
 */
export function validatePublicUrl(rawUrl, options = {}) {
  const { requireHttps = true } = options;
  const input = String(rawUrl ?? '').trim();
  if (!input) {
    return { ok: false, reason: 'URL is empty.' };
  }
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    return { ok: false, reason: 'URL is not a valid absolute URL.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, reason: `Unsupported URL protocol "${parsed.protocol}".` };
  }
  if (requireHttps && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'URL must use https://.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    !host.includes('.')
  ) {
    if (!host.includes(':')) {
      return { ok: false, reason: `Blocked non-public hostname "${host}".` };
    }
  }
  if (isPrivateIpv4(host) || isPrivateIpv6(host)) {
    return { ok: false, reason: `Blocked private or metadata IP address "${host}".` };
  }
  return { ok: true, normalized: parsed.toString() };
}

/**
 * Extract the 6 core static HTML SEO & GEO signals without JS execution.
 */
export function extractSeoSignals(rawHtml) {
  const html = normalizeLineEndings(rawHtml);
  const markupOnly = stripNonRenderedBlocks(html);

  const titleMatch = markupOnly.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? stripTags(titleMatch[1]) : null;

  let description = null;
  let ogImage = null;
  const metaRegex = /<meta\b[^>]*>/gi;
  let m;
  while ((m = metaRegex.exec(markupOnly)) !== null) {
    const attrs = parseAttributes(m[0]);
    const nameKey = (attrs.name || '').toLowerCase();
    const propKey = (attrs.property || '').toLowerCase();
    const content = attrs.content ?? null;
    if (nameKey === 'description' && description === null) {
      description = content !== null ? content.trim() : null;
    }
    if ((propKey === 'og:image' || nameKey === 'og:image') && ogImage === null) {
      ogImage = content !== null ? content.trim() : null;
    }
  }

  let canonical = null;
  const linkRegex = /<link\b[^>]*>/gi;
  while ((m = linkRegex.exec(markupOnly)) !== null) {
    const attrs = parseAttributes(m[0]);
    const relTokens = (attrs.rel || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (relTokens.includes('canonical') && canonical === null) {
      canonical = attrs.href ? attrs.href.trim() : '';
    }
  }

  const jsonLdBlocks = [];
  const jsonLdRegex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  while ((m = jsonLdRegex.exec(html)) !== null) {
    const attrs = parseAttributes(`<script ${m[1]}>`);
    if ((attrs.type || '').toLowerCase() === 'application/ld+json') {
      const rawContent = m[2].trim();
      try {
        const parsed = JSON.parse(rawContent);
        const hasContext = Boolean(parsed && typeof parsed === 'object' && parsed['@context']);
        const hasType = Boolean(parsed && typeof parsed === 'object' && parsed['@type']);
        jsonLdBlocks.push({ valid: true, hasContext, hasType, error: null });
      } catch (err) {
        jsonLdBlocks.push({ valid: false, hasContext: false, hasType: false, error: err.message });
      }
    }
  }

  const h1List = [];
  const h1Regex = /<h1\b[^>]*>([\s\S]*?)<\/h1>/gi;
  while ((m = h1Regex.exec(markupOnly)) !== null) {
    h1List.push(stripTags(m[1]));
  }

  return {
    title,
    description,
    canonical,
    ogImage,
    jsonLdBlocks,
    h1List
  };
}

/**
 * Run the 6-signal static HTML SEO & GEO audit on a single HTML string.
 */
export function auditHtmlSeo(rawHtml, options = {}) {
  const filePath = String(options.filePath || 'index.html').replace(/\\/g, '/');
  const extracted = extractSeoSignals(rawHtml);
  const checks = [];
  const issues = [];

  const record = (id, label, passed, severity, message, recommendation) => {
    checks.push({ id, label, passed, severity });
    if (!passed) {
      issues.push({ id, label, severity, message, recommendation });
    }
  };

  // 1. Document Title (45-65 characters)
  if (!extracted.title) {
    record(
      'title_present',
      'Document Title',
      false,
      'error',
      'Missing or empty <title> element.',
      `Add a descriptive <title> between ${TITLE_MIN} and ${TITLE_MAX} characters.`
    );
  } else if (extracted.title.length < TITLE_MIN || extracted.title.length > TITLE_MAX) {
    record(
      'title_length',
      'Document Title',
      false,
      'warning',
      `<title> length is ${extracted.title.length} characters (recommended ${TITLE_MIN}-${TITLE_MAX}).`,
      `Adjust <title> to stay within ${TITLE_MIN}-${TITLE_MAX} characters without truncation.`
    );
  } else {
    record('title_valid', 'Document Title', true, 'ok', '', '');
  }

  // 2. Meta Description (120-155 characters)
  if (!extracted.description) {
    record(
      'meta_description_present',
      'Meta Description',
      false,
      'error',
      'Missing or empty <meta name="description"> element.',
      `Add a concise <meta name="description"> between ${DESC_MIN} and ${DESC_MAX} characters.`
    );
  } else if (extracted.description.length < DESC_MIN || extracted.description.length > DESC_MAX) {
    record(
      'meta_description_length',
      'Meta Description',
      false,
      'warning',
      `Meta description length is ${extracted.description.length} characters (recommended ${DESC_MIN}-${DESC_MAX}).`,
      `Edit <meta name="description"> to stay within ${DESC_MIN}-${DESC_MAX} characters.`
    );
  } else {
    record('meta_description_valid', 'Meta Description', true, 'ok', '', '');
  }

  // 3. Canonical URL (public https://)
  if (!extracted.canonical) {
    record(
      'canonical_present',
      'Canonical URL',
      false,
      'error',
      'Missing <link rel="canonical"> element.',
      'Add an absolute https:// canonical URL pointing to the preferred page address.'
    );
  } else {
    const checkUrl = validatePublicUrl(extracted.canonical, { requireHttps: true });
    if (!checkUrl.ok) {
      record(
        'canonical_valid_url',
        'Canonical URL',
        false,
        'error',
        `Canonical URL is invalid: ${checkUrl.reason}`,
        'Replace href with a public https:// canonical URL.'
      );
    } else {
      record('canonical_valid', 'Canonical URL', true, 'ok', '', '');
    }
  }

  // 4. Open Graph Image (public https://)
  if (!extracted.ogImage) {
    record(
      'og_image_present',
      'Open Graph Image',
      false,
      'warning',
      'Missing <meta property="og:image"> element.',
      'Add a public https:// og:image URL (typically 1200x630 PNG/WebP) for link previews.'
    );
  } else {
    const checkOg = validatePublicUrl(extracted.ogImage, { requireHttps: true });
    if (!checkOg.ok) {
      record(
        'og_image_valid_url',
        'Open Graph Image',
        false,
        'error',
        `og:image URL is invalid: ${checkOg.reason}`,
        'Replace og:image content with a public https:// image URL.'
      );
    } else {
      record('og_image_valid', 'Open Graph Image', true, 'ok', '', '');
    }
  }

  // 5. JSON-LD Structured Data (@context and @type)
  if (extracted.jsonLdBlocks.length === 0) {
    record(
      'json_ld_present',
      'JSON-LD Structured Data',
      false,
      'warning',
      'No <script type="application/ld+json"> block detected.',
      'Add a valid JSON-LD block containing @context and @type matching the page content.'
    );
  } else {
    const invalidBlock = extracted.jsonLdBlocks.find((b) => !b.valid);
    const incompleteBlock = extracted.jsonLdBlocks.find(
      (b) => b.valid && (!b.hasContext || !b.hasType)
    );
    if (invalidBlock) {
      record(
        'json_ld_syntax',
        'JSON-LD Structured Data',
        false,
        'error',
        `Invalid JSON-LD syntax: ${invalidBlock.error}`,
        'Fix malformed JSON syntax inside <script type="application/ld+json">.'
      );
    } else if (incompleteBlock) {
      record(
        'json_ld_schema',
        'JSON-LD Structured Data',
        false,
        'warning',
        'JSON-LD block is missing required "@context" or "@type" fields.',
        'Ensure the JSON-LD object includes "@context": "https://schema.org" and an accurate "@type".'
      );
    } else {
      record('json_ld_valid', 'JSON-LD Structured Data', true, 'ok', '', '');
    }
  }

  // 6. Primary H1 Heading (exactly one non-empty)
  if (extracted.h1List.length === 0) {
    record(
      'h1_present',
      'Primary H1 Heading',
      false,
      'error',
      'No <h1> element found in document.',
      'Include one clear <h1> heading summarizing the main topic of the page.'
    );
  } else if (extracted.h1List.length > 1) {
    record(
      'h1_single',
      'Primary H1 Heading',
      false,
      'warning',
      `Found ${extracted.h1List.length} <h1> elements; expected a single primary <h1>.`,
      'Keep one primary <h1> and demote secondary section headings to <h2>.'
    );
  } else if (!extracted.h1List[0]) {
    record(
      'h1_non_empty',
      'Primary H1 Heading',
      false,
      'error',
      'Primary <h1> element is empty.',
      'Add readable text inside the <h1> heading.'
    );
  } else {
    record('h1_valid', 'Primary H1 Heading', true, 'ok', '', '');
  }

  const totalChecks = checks.length;
  const passedChecks = checks.filter((c) => c.passed).length;
  const score = Math.round((passedChecks / totalChecks) * 100);
  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;

  return {
    filePath,
    score,
    passedChecks,
    totalChecks,
    errorCount,
    warningCount,
    checks,
    issues
  };
}

/**
 * Parse comma- or newline-separated ignore path fragments.
 */
export function parseIgnorePaths(raw) {
  if (!raw) return [];
  return String(raw)
    .split(/[\r\n,]+/)
    .map((item) => item.trim().replace(/\\/g, '/'))
    .filter(Boolean);
}

function shouldIgnore(relPosixPath, ignorePatterns) {
  const withLeadingSlash = relPosixPath.startsWith('/') ? relPosixPath : `/${relPosixPath}`;
  const lowerFull = withLeadingSlash.toLowerCase();
  return ignorePatterns.some((pattern) => {
    const clean = pattern.toLowerCase();
    return lowerFull.includes(clean) || relPosixPath.toLowerCase().includes(clean);
  });
}

/**
 * Recursively collect local HTML files under targetDir (read-only, skips symlinks).
 */
export function collectHtmlFiles(targetDir, ignorePatterns = []) {
  const rootAbs = path.resolve(targetDir);
  const results = [];

  function walk(currentDir) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const absPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(absPath);
      } else if (entry.isFile() && /\.html?$/i.test(entry.name)) {
        const relPosix = path.relative(rootAbs, absPath).split(path.sep).join('/');
        if (!shouldIgnore(relPosix, ignorePatterns)) {
          results.push({ absPath, relPosix });
        }
      }
    }
  }

  walk(rootAbs);
  return results;
}

function escapeCommandValue(value) {
  return String(value ?? '')
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A');
}

function escapeCommandProperty(value) {
  return escapeCommandValue(value).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

function escapeMarkdownCell(value) {
  return String(value ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ');
}

function formatAnnotation(level, file, title, message) {
  if (file) {
    return `::${level} file=${escapeCommandProperty(file)},title=${escapeCommandProperty(title)}::${escapeCommandValue(message)}`;
  }
  return `::${level}::${escapeCommandValue(message)}`;
}

/**
 * Build a Markdown diagnostic report suitable for $GITHUB_STEP_SUMMARY.
 */
export function renderMarkdownSummary(summary) {
  const lines = [];
  lines.push('## AgentSEO Guard — Static HTML Audit');
  lines.push('');
  lines.push(
    `| Metric | Value |`
  );
  lines.push('| :--- | :--- |');
  lines.push(`| Status | \`${summary.status}\` |`);
  lines.push(`| Score | **${summary.score}/100** (min: ${summary.minScore}) |`);
  lines.push(`| Pages Checked | ${summary.pagesChecked} |`);
  lines.push(`| Issues | ${summary.issuesCount} (${summary.errorCount} error, ${summary.warningCount} warning) |`);
  lines.push('');

  if (summary.pages.length > 0) {
    lines.push('### Page Scores');
    lines.push('');
    lines.push('| File | Score | Passed | Errors | Warnings |');
    lines.push('| :--- | :---: | :---: | :---: | :---: |');
    for (const page of summary.pages) {
      lines.push(
        `| \`${escapeMarkdownCell(page.filePath)}\` | ${page.score}/100 | ${page.passedChecks}/${page.totalChecks} | ${page.errorCount} | ${page.warningCount} |`
      );
    }
    lines.push('');
  }

  const allIssues = summary.pages.flatMap((p) =>
    p.issues.map((issue) => ({ filePath: p.filePath, ...issue }))
  );
  if (allIssues.length > 0) {
    lines.push('### Findings');
    lines.push('');
    lines.push('| Severity | File | Signal | Message | Recommendation |');
    lines.push('| :--- | :--- | :--- | :--- | :--- |');
    for (const item of allIssues) {
      lines.push(
        `| \`${item.severity}\` | \`${escapeMarkdownCell(item.filePath)}\` | ${escapeMarkdownCell(item.label)} | ${escapeMarkdownCell(item.message)} | ${escapeMarkdownCell(item.recommendation)} |`
      );
    }
    lines.push('');
  } else if (summary.pages.length > 0) {
    lines.push('All 6 static HTML SEO & GEO signals passed across every audited page.');
    lines.push('');
  }

  lines.push(`<sub>Static offline audit by [AgentSEO Guard](${SOURCE_URL}). No files modified and no data uploaded.</sub>`);
  lines.push('');
  return lines.join('\n');
}

function parseBooleanInput(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const val = String(raw).trim().toLowerCase();
  if (val === 'true' || val === '1' || val === 'yes') return true;
  if (val === 'false' || val === '0' || val === 'no') return false;
  return fallback;
}

function parseMinScore(raw, fallback = 80) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function readInput(env, key, cliArgs, fallback) {
  if (Object.prototype.hasOwnProperty.call(cliArgs, key)) {
    return cliArgs[key];
  }
  const upperHyphen = `INPUT_${key.toUpperCase()}`;
  const upperUnderscore = `INPUT_${key.toUpperCase().replace(/-/g, '_')}`;
  if (env[upperHyphen] !== undefined && env[upperHyphen] !== '') return env[upperHyphen];
  if (env[upperUnderscore] !== undefined && env[upperUnderscore] !== '') return env[upperUnderscore];
  return fallback;
}

function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const eqIdx = token.indexOf('=');
    if (eqIdx !== -1) {
      args[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      args[token.slice(2)] = argv[i + 1];
      i += 1;
    } else {
      args[token.slice(2)] = 'true';
    }
  }
  return args;
}

function writeOutputFile(filePath, outputs) {
  if (!filePath) return;
  const lines = Object.entries(outputs).map(([k, v]) => `${k}=${String(v).replace(/\r?\n/g, ' ')}`);
  fs.appendFileSync(filePath, `${lines.join('\n')}\n`, 'utf8');
}

function appendSummaryFile(filePath, markdown) {
  if (!filePath) return;
  fs.appendFileSync(filePath, `${markdown}\n`, 'utf8');
}

/**
 * Execute the full directory audit and return structured results.
 */
export function runAudit(config) {
  const dirInput = String(config.dir || './dist').trim();
  if (!dirInput || /[\0\r\n]/.test(dirInput)) {
    throw new Error('Invalid dir input.');
  }
  const baseCwd = path.resolve(config.cwd || process.cwd());
  const targetAbs = path.resolve(baseCwd, dirInput);

  // Guard against accidental traversal outside workspace cwd when relative path is used
  const isAbsoluteInput = path.isAbsolute(dirInput);
  if (!isAbsoluteInput) {
    const rel = path.relative(baseCwd, targetAbs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`Relative directory "${dirInput}" resolves outside the working directory.`);
    }
  }

  const minScore = parseMinScore(config.minScore, 80);
  const failOnError = parseBooleanInput(config.failOnError, true);
  const ignorePatterns = parseIgnorePaths(config.ignorePaths);

  if (!fs.existsSync(targetAbs) || !fs.statSync(targetAbs).isDirectory()) {
    return {
      status: 'error',
      score: 0,
      minScore,
      failOnError,
      pagesChecked: 0,
      issuesCount: 1,
      errorCount: 1,
      warningCount: 0,
      exitCode: failOnError ? 1 : 0,
      pages: [],
      annotations: [formatAnnotation('error', '', 'Directory Missing', `Directory not found: ${dirInput}`)],
      errorMessage: `Directory not found: ${dirInput}`
    };
  }

  const htmlFiles = collectHtmlFiles(targetAbs, ignorePatterns);
  if (htmlFiles.length === 0) {
    return {
      status: 'skipped',
      score: 0,
      minScore,
      failOnError,
      pagesChecked: 0,
      issuesCount: 0,
      errorCount: 0,
      warningCount: 0,
      exitCode: 0,
      pages: [],
      annotations: [
        formatAnnotation('warning', '', 'No HTML Files', `No HTML files found to audit in ${dirInput}.`)
      ]
    };
  }

  const pages = [];
  const annotations = [];
  let totalScore = 0;
  let errorCount = 0;
  let warningCount = 0;

  const displayDir = path.relative(baseCwd, targetAbs).split(path.sep).join('/');

  for (const file of htmlFiles) {
    const html = fs.readFileSync(file.absPath, 'utf8');
    const annotationPath = displayDir ? `${displayDir}/${file.relPosix}` : file.relPosix;
    const result = auditHtmlSeo(html, { filePath: annotationPath });
    pages.push(result);
    totalScore += result.score;
    errorCount += result.errorCount;
    warningCount += result.warningCount;

    for (const issue of result.issues) {
      const level = issue.severity === 'error' ? 'error' : 'warning';
      annotations.push(formatAnnotation(level, annotationPath, issue.label, issue.message));
    }
  }

  const pagesChecked = pages.length;
  const score = Math.round(totalScore / pagesChecked);
  const issuesCount = errorCount + warningCount;
  const failed = score < minScore || (failOnError && errorCount > 0) || errorCount > 0;
  const status = failed ? 'fail' : 'pass';
  const exitCode = failed && failOnError ? 1 : 0;

  return {
    status,
    score,
    minScore,
    failOnError,
    pagesChecked,
    issuesCount,
    errorCount,
    warningCount,
    exitCode,
    pages,
    annotations
  };
}

export function main(argv = process.argv.slice(2), env = process.env) {
  const cliArgs = parseCliArgs(argv);
  const dir = readInput(env, 'dir', cliArgs, './dist');
  const minScore = readInput(env, 'min-score', cliArgs, '80');
  const failOnError = readInput(env, 'fail-on-error', cliArgs, 'true');
  const ignorePaths = readInput(env, 'ignore-paths', cliArgs, '/thank-you/');

  let summary;
  try {
    summary = runAudit({
      dir,
      minScore,
      failOnError,
      ignorePaths,
      cwd: process.cwd()
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stdout.write(`${formatAnnotation('error', '', 'Configuration Error', message)}\n`);
    writeOutputFile(env.GITHUB_OUTPUT, {
      score: 0,
      'pages-checked': 0,
      'issues-count': 1,
      status: 'error'
    });
    process.exitCode = 1;
    return 1;
  }

  for (const line of summary.annotations) {
    process.stdout.write(`${line}\n`);
  }

  const markdown = renderMarkdownSummary(summary);
  appendSummaryFile(env.GITHUB_STEP_SUMMARY, markdown);

  writeOutputFile(env.GITHUB_OUTPUT, {
    score: summary.score,
    'pages-checked': summary.pagesChecked,
    'issues-count': summary.issuesCount,
    status: summary.status
  });

  process.stdout.write(
    `AgentSEO Guard: status=${summary.status} score=${summary.score}/100 pages=${summary.pagesChecked} issues=${summary.issuesCount} (errors=${summary.errorCount}, warnings=${summary.warningCount})\n`
  );

  process.exitCode = summary.exitCode;
  return summary.exitCode;
}

const isMainModule =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  main();
}
