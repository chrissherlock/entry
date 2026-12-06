/**
 * Parser, compile-time validator, serializer, and file/directory loader
 * for declarative `.tutorial` curriculum scripts.
 */

import fs from 'node:fs';
import path from 'node:path';

export class TutorialDslError extends Error {
  constructor(message, { filename = '<inline>', line = null } = {}) {
    const loc = line ? `${filename}:${line}` : filename;
    super(`Tutorial DSL error (${loc}): ${message}`);
    this.name = 'TutorialDslError';
    this.filename = filename;
    this.line = line;
  }
}

const VALID_ACCOUNT_TYPES = new Set(['asset', 'liability', 'equity', 'income', 'expense']);

function unquote(raw) {
  const s = String(raw || '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\');
  }
  return s;
}

function parseInstructionLine(rawVal) {
  const trimmed = String(rawVal || '').trim();
  // Match: "Text..." -> "#sel1" [-> "#sel2" ...]  (or -> none / -> false)
  const arrowMatch = trimmed.match(/^("(?:\\.|[^"\\])*")\s*->\s*(.+)$/);
  if (arrowMatch) {
    const text = unquote(arrowMatch[1]);
    const rhs = arrowMatch[2].trim();
    const parts = rhs
      .split(/\s*->\s*/)
      .map((p) => unquote(p))
      .filter(Boolean);
    if (
      parts.length === 0 ||
      (parts.length === 1 && ['none', 'false', 'off'].includes(parts[0].toLowerCase()))
    ) {
      return { text, target: '', targets: [], spotlight: false };
    }
    return { text, target: parts[0], targets: parts, spotlight: true };
  }
  return { text: unquote(trimmed), target: '', targets: [], spotlight: true };
}

function quote(str) {
  const s = String(str ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, '\\n');
  return `"${s}"`;
}

function parseCentsStrict(raw, ctx) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[$,\s]/g, '');
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) {
    throw new TutorialDslError(`Invalid monetary amount "${raw}". Expected e.g. 1000.00`, ctx);
  }
  const [whole, frac = ''] = cleaned.split('.');
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    throw new TutorialDslError(`Amount must be greater than 0.00 (got "${raw}").`, ctx);
  }
  return cents;
}

function formatCentsPlain(cents) {
  const n = Math.round(Number(cents || 0));
  const whole = Math.floor(n / 100);
  const frac = String(n % 100).padStart(2, '0');
  return `${whole}.${frac}`;
}

/**
 * Parses a declarative `.tutorial` DSL file into Entry's executable tutorial curriculum
 * and runs compile-time accounting checks (balanced DR/CR, valid account codes, valid quizzes).
 */
export function parseTutorialDsl(source, filename = '<inline>') {
  if (typeof source !== 'string' || !source.trim()) {
    throw new TutorialDslError('Tutorial source is empty.', { filename });
  }

  const curriculum = {
    key: '',
    title: '',
    currency: 'AUD',
    fiscalYearStart: '',
    fiscalYearEnd: '',
    spotlightEnabled: true,
    background: {
      businessName: '',
      founderName: '',
      location: '',
      tagline: '',
      founderBio: '',
      businessRundown: '',
      highlights: [],
    },
    setupSteps: [],
    accounts: [],
    months: [],
    steps: [],
    quizzes: [],
  };

  let section = null; // 'tutorial' | 'accounts' | 'setup' | 'month' | 'step' | 'quiz'
  let currentSetup = null;
  let currentMonth = null;
  let currentStep = null;
  let currentQuiz = null;

  const lines = source.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const ctx = { filename, line: lineNum };
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    // Top-level / block headers
    let m;
    if ((m = trimmed.match(/^TUTORIAL\s+(".*")$/))) {
      curriculum.title = unquote(m[1]);
      section = 'tutorial';
      continue;
    }

    if (trimmed === 'ACCOUNTS') {
      section = 'accounts';
      continue;
    }

    if ((m = trimmed.match(/^SETUP\s+([A-Za-z0-9._-]+)\s+(".*")$/))) {
      currentSetup = {
        id: m[1],
        short: '',
        title: unquote(m[2]),
        targetUrl: '/',
        requiresAdmin: false,
        story: '',
        concept: '',
        actionLabel: 'Continue',
        spotlight: '',
        spotlightEnabled: null,
        instructions: [],
        instructionSteps: [],
        expects: [],
        autoAction: null,
      };
      curriculum.setupSteps.push(currentSetup);
      section = 'setup';
      continue;
    }

    if (
      (m = trimmed.match(
        /^MONTH\s+(\d+)\s+(".*")\s+\(([^)]+)\)(?:\s+quarter=(\d+))?$/
      ))
    ) {
      const monthNum = Number(m[1]);
      const quarterNum = m[4] ? Number(m[4]) : Math.ceil(monthNum / 3);
      currentMonth = {
        month: monthNum,
        quarter: quarterNum,
        calendarLabel: m[3].trim(),
        title: unquote(m[2]),
        story: '',
      };
      curriculum.months.push(currentMonth);
      currentStep = null;
      section = 'month';
      continue;
    }

    if (
      (m = trimmed.match(
        /^STEP\s+([A-Za-z0-9._-]+)\s+(".*")\s+on\s+(\d{4}-\d{2}-\d{2})(\s+year_end_close)?$/
      ))
    ) {
      if (!currentMonth) {
        throw new TutorialDslError('STEP must appear inside a MONTH block.', ctx);
      }
      currentStep = {
        id: m[1],
        month: currentMonth.month,
        quarter: currentMonth.quarter,
        entryDate: m[3],
        title: unquote(m[2]),
        description: unquote(m[2]),
        concept: '',
        spotlight: '',
        spotlightEnabled: null,
        instructions: [],
        instructionSteps: [],
        ...(m[4] ? { isYearEndClose: true } : {}),
        lines: [],
      };
      curriculum.steps.push(currentStep);
      section = 'step';
      continue;
    }

    if (
      (m = trimmed.match(
        /^QUIZ\s+Q(\d+)\s+after\s+MONTH\s+(\d+)\s+badge\s+(".*")$/
      ))
    ) {
      currentQuiz = {
        quarter: Number(m[1]),
        afterMonth: Number(m[2]),
        topic: '',
        badgeTitle: unquote(m[3]),
        question: '',
        options: [],
        correctKey: '',
        explanation: '',
      };
      curriculum.quizzes.push(currentQuiz);
      section = 'quiz';
      continue;
    }

    // Section-specific body statements
    if (section === 'tutorial') {
      const kv = trimmed.match(/^([a-z_]+)\s*:\s*(.+)$/);
      if (!kv) throw new TutorialDslError(`Unexpected line in TUTORIAL block: "${trimmed}"`, ctx);
      const [, key, rawVal] = kv;
      const val = unquote(rawVal);
      if (key === 'id') curriculum.key = val;
      else if (key === 'business') curriculum.background.businessName = val;
      else if (key === 'founder') curriculum.background.founderName = val;
      else if (key === 'location') curriculum.background.location = val;
      else if (key === 'currency') curriculum.currency = val.toUpperCase();
      else if (key === 'tagline') curriculum.background.tagline = val;
      else if (key === 'founder_bio') curriculum.background.founderBio = val;
      else if (key === 'business_rundown') curriculum.background.businessRundown = val;
      else if (key === 'highlight') curriculum.background.highlights.push(val);
      else if (key === 'spotlight') {
        curriculum.spotlightEnabled = val.toLowerCase() !== 'false' && val.toLowerCase() !== 'off';
      } else if (key === 'fiscal_year') {
        const fy = val.match(/^(\d{4}-\d{2}-\d{2})\s*\.\.\s*(\d{4}-\d{2}-\d{2})$/);
        if (!fy) {
          throw new TutorialDslError(
            `Invalid fiscal_year "${val}". Expected YYYY-MM-DD .. YYYY-MM-DD`,
            ctx
          );
        }
        curriculum.fiscalYearStart = fy[1];
        curriculum.fiscalYearEnd = fy[2];
      } else {
        throw new TutorialDslError(`Unknown TUTORIAL property "${key}".`, ctx);
      }
      continue;
    }

    if (section === 'accounts') {
      // CODE  "Name"  type  subtype  bucket=... [contra] [non_cash] [system]
      const am = trimmed.match(
        /^([A-Za-z0-9_-]+)\s+(".*?")\s+([a-z]+)\s+([a-z_]+)\s+bucket=([a-z_]+)(.*)$/
      );
      if (!am) {
        throw new TutorialDslError(
          `Invalid ACCOUNT row: "${trimmed}". Expected: CODE "Name" type subtype bucket=... [contra] [non_cash] [system]`,
          ctx
        );
      }
      const [, code, quotedName, type, subtype, bucket, flagsRaw] = am;
      if (!VALID_ACCOUNT_TYPES.has(type)) {
        throw new TutorialDslError(`Invalid account type "${type}" on account ${code}.`, ctx);
      }
      const flags = new Set(flagsRaw.trim().split(/\s+/).filter(Boolean));
      const acc = {
        code,
        name: unquote(quotedName),
        type,
        subtype,
        cashFlowBucket: bucket,
        isContra: flags.has('contra'),
        isNonCash: flags.has('non_cash'),
      };
      if (flags.has('system')) acc.isSystem = true;
      curriculum.accounts.push(acc);
      continue;
    }

    if (section === 'setup' && currentSetup) {
      if ((m = trimmed.match(/^open\s+(.+)$/))) {
        currentSetup.targetUrl = unquote(m[1]);
        continue;
      }
      if ((m = trimmed.match(/^auto\s+([a-z_]+)(?:\s+(.*))?$/))) {
        const kind = m[1];
        const rest = (m[2] || '').trim();
        if (kind === 'set_regional') {
          currentSetup.autoAction = { kind, country: unquote(rest || 'AU').toUpperCase() };
        } else if (kind === 'provision_accounts' || kind === 'verify_only') {
          currentSetup.autoAction = { kind };
        } else if (kind === 'create_user') {
          const tokens = rest.match(/(?:[^\s"]+|"[^"]*")+/g) || [];
          const username = unquote(tokens[0] || '');
          const params = { kind, username, role: 'owner', password: '', givenName: '', familyName: '' };
          for (const tok of tokens.slice(1)) {
            const eq = tok.indexOf('=');
            if (eq === -1) continue;
            const k = tok.slice(0, eq);
            const v = unquote(tok.slice(eq + 1));
            if (k === 'role') params.role = v;
            else if (k === 'password') params.password = v;
            else if (k === 'given') params.givenName = v;
            else if (k === 'family') params.familyName = v;
          }
          currentSetup.autoAction = params;
        } else {
          throw new TutorialDslError(`Unknown auto action "${kind}".`, ctx);
        }
        continue;
      }
      if ((m = trimmed.match(/^expect\s+([a-z_]+)\s+([A-Za-z0-9_.-]+)\s*(?:==\s*(".*?"|\S+))?(?:\s+hint\s+(".*"))?$/))) {
        currentSetup.expects.push({
          kind: m[1],
          target: m[2],
          expected: m[3] !== undefined ? unquote(m[3]) : null,
          hint: m[4] ? unquote(m[4]) : '',
        });
        continue;
      }
      const kv = trimmed.match(/^([a-z_]+)\s*:\s*(.+)$/);
      if (!kv) throw new TutorialDslError(`Unexpected line in SETUP block: "${trimmed}"`, ctx);
      const [, key, rawVal] = kv;
      const val = unquote(rawVal);
      if (key === 'requires_admin') currentSetup.requiresAdmin = val === 'true';
      else if (key === 'short') currentSetup.short = val;
      else if (key === 'story') currentSetup.story = val;
      else if (key === 'concept') currentSetup.concept = val;
      else if (key === 'action') currentSetup.actionLabel = val;
      else if (key === 'spotlight') {
        const lower = val.toLowerCase();
        if (lower === 'false' || lower === 'off' || lower === 'none') {
          currentSetup.spotlightEnabled = false;
          currentSetup.spotlight = '';
        } else if (lower === 'true' || lower === 'on') {
          currentSetup.spotlightEnabled = true;
        } else {
          currentSetup.spotlightEnabled = true;
          currentSetup.spotlight = val;
        }
      } else if (key === 'instruction') {
        const parsed = parseInstructionLine(rawVal);
        currentSetup.instructions.push(parsed.text);
        currentSetup.instructionSteps.push(parsed);
      } else throw new TutorialDslError(`Unknown SETUP property "${key}".`, ctx);
      continue;
    }

    if (section === 'month' && currentMonth) {
      const kv = trimmed.match(/^([a-z_]+)\s*:\s*(.+)$/);
      if (!kv) throw new TutorialDslError(`Unexpected line in MONTH block: "${trimmed}"`, ctx);
      const [, key, rawVal] = kv;
      if (key === 'story') currentMonth.story = unquote(rawVal);
      else throw new TutorialDslError(`Unknown MONTH property "${key}".`, ctx);
      continue;
    }

    if (section === 'step' && currentStep) {
      if ((m = trimmed.match(/^(DR|CR)\s+([A-Za-z0-9_-]+)\s+([0-9$,.]+)(?:\s+#.*)?$/))) {
        const side = m[1] === 'DR' ? 'debit' : 'credit';
        const code = m[2];
        const amountCents = parseCentsStrict(m[3], ctx);
        currentStep.lines.push({ code, side, amountCents });
        continue;
      }
      const kv = trimmed.match(/^([a-z_]+)\s*:\s*(.+)$/);
      if (!kv) throw new TutorialDslError(`Unexpected line in STEP block: "${trimmed}"`, ctx);
      const [, key, rawVal] = kv;
      const val = unquote(rawVal);
      if (key === 'description') currentStep.description = val;
      else if (key === 'concept') currentStep.concept = val;
      else if (key === 'spotlight') {
        const lower = val.toLowerCase();
        if (lower === 'false' || lower === 'off' || lower === 'none') {
          currentStep.spotlightEnabled = false;
          currentStep.spotlight = '';
        } else if (lower === 'true' || lower === 'on') {
          currentStep.spotlightEnabled = true;
        } else {
          currentStep.spotlightEnabled = true;
          currentStep.spotlight = val;
        }
      } else if (key === 'instruction') {
        const parsed = parseInstructionLine(rawVal);
        currentStep.instructions.push(parsed.text);
        currentStep.instructionSteps.push(parsed);
      } else throw new TutorialDslError(`Unknown STEP property "${key}".`, ctx);
      continue;
    }

    if (section === 'quiz' && currentQuiz) {
      if ((m = trimmed.match(/^([A-Z])(\*)?\s*:\s*(.+)$/))) {
        const optKey = m[1];
        const isCorrect = Boolean(m[2]);
        currentQuiz.options.push({ key: optKey, text: unquote(m[3]) });
        if (isCorrect) {
          if (currentQuiz.correctKey) {
            throw new TutorialDslError(
              `Quiz Q${currentQuiz.quarter} has multiple correct answers marked with "*".`,
              ctx
            );
          }
          currentQuiz.correctKey = optKey;
        }
        continue;
      }
      const kv = trimmed.match(/^([a-z_]+)\s*:\s*(.+)$/);
      if (!kv) throw new TutorialDslError(`Unexpected line in QUIZ block: "${trimmed}"`, ctx);
      const [, key, rawVal] = kv;
      const val = unquote(rawVal);
      if (key === 'topic') currentQuiz.topic = val;
      else if (key === 'question') currentQuiz.question = val;
      else if (key === 'explain') currentQuiz.explanation = val;
      else throw new TutorialDslError(`Unknown QUIZ property "${key}".`, ctx);
      continue;
    }

    throw new TutorialDslError(`Unexpected directive outside any block: "${trimmed}"`, ctx);
  }

  // Compile-time validation
  if (!curriculum.key) {
    throw new TutorialDslError('Missing required "id:" inside TUTORIAL header.', { filename });
  }
  if (!curriculum.fiscalYearStart || !curriculum.fiscalYearEnd) {
    throw new TutorialDslError('Missing required "fiscal_year:" inside TUTORIAL header.', { filename });
  }

  const accountCodes = new Set();
  for (const acc of curriculum.accounts) {
    if (accountCodes.has(acc.code)) {
      throw new TutorialDslError(`Duplicate account code "${acc.code}" in ACCOUNTS.`, { filename });
    }
    accountCodes.add(acc.code);
  }

  for (const step of curriculum.steps) {
    if (step.isYearEndClose) continue;
    if (step.lines.length < 2) {
      throw new TutorialDslError(
        `Step ${step.id} ("${step.title}") must have at least 2 DR/CR lines.`,
        { filename }
      );
    }
    let totalDr = 0;
    let totalCr = 0;
    for (const l of step.lines) {
      if (accountCodes.size > 0 && !accountCodes.has(l.code)) {
        throw new TutorialDslError(
          `Step ${step.id} references unknown account code "${l.code}" not declared in ACCOUNTS.`,
          { filename }
        );
      }
      if (l.side === 'debit') totalDr += l.amountCents;
      else totalCr += l.amountCents;
    }
    if (totalDr !== totalCr) {
      throw new TutorialDslError(
        `Step ${step.id} ("${step.title}") is out of balance: DR ${formatCentsPlain(totalDr)} != CR ${formatCentsPlain(totalCr)}.`,
        { filename }
      );
    }
  }

  for (const q of curriculum.quizzes) {
    if (q.options.length < 2) {
      throw new TutorialDslError(`Quiz Q${q.quarter} must have at least 2 answer options.`, { filename });
    }
    if (!q.correctKey) {
      throw new TutorialDslError(
        `Quiz Q${q.quarter} has no correct option marked with "*" (e.g. "B*: ...").`,
        { filename }
      );
    }
  }

  return curriculum;
}

/**
 * Serializes a curriculum object into canonical `.tutorial` DSL text.
 */
export function serializeTutorialDsl(cur) {
  const out = [];
  out.push('# Entry Interactive Tutorial Script (Declarative Tutorial DSL)');
  out.push('# Edit this plain-text file to customize steps, accounts, hints, or quizzes — no JavaScript required.');
  out.push('');
  out.push(`TUTORIAL ${quote(cur.title || cur.background?.businessName || cur.key)}`);
  out.push(`  id: ${cur.key}`);
  if (cur.background?.businessName) out.push(`  business: ${quote(cur.background.businessName)}`);
  if (cur.background?.founderName) out.push(`  founder: ${quote(cur.background.founderName)}`);
  if (cur.background?.location) out.push(`  location: ${quote(cur.background.location)}`);
  out.push(`  currency: ${cur.currency || 'AUD'}`);
  out.push(`  fiscal_year: ${cur.fiscalYearStart} .. ${cur.fiscalYearEnd}`);
  if (cur.spotlightEnabled === false) out.push(`  spotlight: false`);
  if (cur.background?.tagline) out.push(`  tagline: ${quote(cur.background.tagline)}`);
  if (cur.background?.founderBio) out.push(`  founder_bio: ${quote(cur.background.founderBio)}`);
  if (cur.background?.businessRundown) out.push(`  business_rundown: ${quote(cur.background.businessRundown)}`);
  for (const h of cur.background?.highlights || []) {
    out.push(`  highlight: ${quote(h)}`);
  }
  out.push('');

  out.push('ACCOUNTS');
  for (const a of cur.accounts || []) {
    const flags = [
      a.isContra ? 'contra' : '',
      a.isNonCash ? 'non_cash' : '',
      a.isSystem ? 'system' : '',
    ]
      .filter(Boolean)
      .join(' ');
    out.push(
      `  ${a.code}  ${quote(a.name)}  ${a.type}  ${a.subtype}  bucket=${a.cashFlowBucket}${flags ? `  ${flags}` : ''}`
    );
  }
  out.push('');

  for (const s of cur.setupSteps || []) {
    out.push(`SETUP ${s.id} ${quote(s.title)}`);
    if (s.short) out.push(`  short: ${quote(s.short)}`);
    out.push(`  open ${s.targetUrl || '/'}`);
    out.push(`  requires_admin: ${s.requiresAdmin ? 'true' : 'false'}`);
    out.push(`  action: ${quote(s.actionLabel || 'Continue')}`);
    if (s.spotlightEnabled === false) out.push(`  spotlight: false`);
    else if (s.spotlight) out.push(`  spotlight: ${quote(s.spotlight)}`);
    if (s.story) out.push(`  story: ${quote(s.story)}`);
    if (s.concept) out.push(`  concept: ${quote(s.concept)}`);
    if (Array.isArray(s.instructionSteps) && s.instructionSteps.length) {
      for (const inst of s.instructionSteps) {
        const tgts = Array.isArray(inst.targets) && inst.targets.length
          ? inst.targets
          : inst.target
            ? [inst.target]
            : [];
        if (inst.spotlight === false) out.push(`  instruction: ${quote(inst.text)} -> none`);
        else if (tgts.length) out.push(`  instruction: ${quote(inst.text)} -> ${tgts.map(quote).join(' -> ')}`);
        else out.push(`  instruction: ${quote(inst.text)}`);
      }
    } else {
      for (const inst of s.instructions || []) {
        out.push(`  instruction: ${quote(inst)}`);
      }
    }
    for (const ex of s.expects || []) {
      const valBit = ex.expected !== null && ex.expected !== undefined ? ` == ${quote(ex.expected)}` : '';
      const hintBit = ex.hint ? ` hint ${quote(ex.hint)}` : '';
      out.push(`  expect ${ex.kind} ${ex.target}${valBit}${hintBit}`);
    }
    if (s.autoAction) {
      const a = s.autoAction;
      if (a.kind === 'set_regional') out.push(`  auto set_regional ${a.country || 'AU'}`);
      else if (a.kind === 'provision_accounts' || a.kind === 'verify_only') out.push(`  auto ${a.kind}`);
      else if (a.kind === 'create_user') {
        const parts = [`auto create_user ${a.username}`, `role=${a.role || 'owner'}`];
        if (a.password) parts.push(`password=${quote(a.password)}`);
        if (a.givenName) parts.push(`given=${quote(a.givenName)}`);
        if (a.familyName) parts.push(`family=${quote(a.familyName)}`);
        out.push(`  ${parts.join(' ')}`);
      }
    }
    out.push('');
  }

  for (const m of cur.months || []) {
    out.push(`MONTH ${m.month} ${quote(m.title)} (${m.calendarLabel}) quarter=${m.quarter}`);
    if (m.story) out.push(`  story: ${quote(m.story)}`);
    out.push('');
    const monthSteps = (cur.steps || []).filter((st) => st.month === m.month);
    for (const st of monthSteps) {
      out.push(
        `  STEP ${st.id} ${quote(st.title)} on ${st.entryDate}${st.isYearEndClose ? ' year_end_close' : ''}`
      );
      if (st.description && st.description !== st.title) {
        out.push(`    description: ${quote(st.description)}`);
      }
      if (st.concept) out.push(`    concept: ${quote(st.concept)}`);
      if (st.spotlightEnabled === false) out.push(`    spotlight: false`);
      else if (st.spotlight) out.push(`    spotlight: ${quote(st.spotlight)}`);
      if (Array.isArray(st.instructionSteps) && st.instructionSteps.length) {
        for (const inst of st.instructionSteps) {
          const tgts = Array.isArray(inst.targets) && inst.targets.length
            ? inst.targets
            : inst.target
              ? [inst.target]
              : [];
          if (inst.spotlight === false) out.push(`    instruction: ${quote(inst.text)} -> none`);
          else if (tgts.length) out.push(`    instruction: ${quote(inst.text)} -> ${tgts.map(quote).join(' -> ')}`);
          else out.push(`    instruction: ${quote(inst.text)}`);
        }
      }
      for (const l of st.lines || []) {
        out.push(`    ${l.side === 'debit' ? 'DR' : 'CR'} ${l.code} ${formatCentsPlain(l.amountCents)}`);
      }
      out.push('');
    }
  }

  for (const q of cur.quizzes || []) {
    out.push(`QUIZ Q${q.quarter} after MONTH ${q.afterMonth} badge ${quote(q.badgeTitle)}`);
    if (q.topic) out.push(`  topic: ${quote(q.topic)}`);
    if (q.question) out.push(`  question: ${quote(q.question)}`);
    for (const opt of q.options || []) {
      const star = opt.key === q.correctKey ? '*' : '';
      out.push(`  ${opt.key}${star}: ${quote(opt.text)}`);
    }
    if (q.explanation) out.push(`  explain: ${quote(q.explanation)}`);
    out.push('');
  }

  return `${out.join('\n').trimEnd()}\n`;
}

export function loadTutorialFile(filePath) {
  const source = fs.readFileSync(filePath, 'utf8');
  const parsed = parseTutorialDsl(source, path.basename(filePath));
  return { ...parsed, filePath, filename: path.basename(filePath) };
}

export function loadTutorialsDirectory(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const files = fs
    .readdirSync(dirPath)
    .filter((f) => f.endsWith('.tutorial'))
    .sort((a, b) => a.localeCompare(b));
  return files.map((f) => loadTutorialFile(path.join(dirPath, f)));
}
