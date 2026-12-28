import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const EXPECTED_CAPABILITY_WINDOWS = ['main'];
const EXPECTED_CAPABILITY_PERMISSIONS = [
  'core:default',
  'updater:default',
  'process:allow-restart',
];

const SOURCE_FILE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mts',
  '.mjs',
  '.cts',
  '.cjs',
]);

function isRustCharLiteralStart(source, idx) {
  const next = source[idx + 1];
  if (!next) return false;
  if (next === '\\') {
    const maxLookahead = Math.min(source.length, idx + 12);
    for (let j = idx + 2; j < maxLookahead; j += 1) {
      if (source[j] === '\\') {
        j += 1;
        continue;
      }
      if (source[j] === "'") return true;
      if (source[j] === '\n' || source[j] === '\r') return false;
    }
    return false;
  }
  return source[idx + 2] === "'";
}

function matchRustRawStringOpen(source, idx) {
  let cursor = idx;
  if (source[cursor] === 'b' && source[cursor + 1] === 'r') {
    cursor += 2;
  } else if (source[cursor] === 'r') {
    cursor += 1;
  } else {
    return null;
  }

  let hashes = 0;
  while (source[cursor] === '#') {
    hashes += 1;
    cursor += 1;
  }
  if (source[cursor] !== '"') {
    return null;
  }
  return { openEnd: cursor + 1, hashes };
}

/**
 * Strips `//` and block comments while preserving string, raw-string, char, and
 * template literals so tokens like `https://` inside strings are never corrupted.
 */
export function stripComments(source, options = {}) {
  const isRust = Boolean(options.rust);
  let out = '';
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    // Single-line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') {
        i += 1;
      }
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      let newlines = 0;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') newlines += 1;
        i += 1;
      }
      i += 2;
      out += newlines > 0 ? '\n'.repeat(newlines) : ' ';
      continue;
    }

    // Rust raw string literals: r"...", r#"..."#, br#"..."#
    if (isRust && (ch === 'r' || (ch === 'b' && next === 'r'))) {
      const prev = i > 0 ? source[i - 1] : '';
      const isIdentContinuation = /[A-Za-z0-9_]/.test(prev);
      if (!isIdentContinuation) {
        const rawOpen = matchRustRawStringOpen(source, i);
        if (rawOpen) {
          const closing = `"${'#'.repeat(rawOpen.hashes)}`;
          const closeIdx = source.indexOf(closing, rawOpen.openEnd);
          if (closeIdx === -1) {
            out += source.slice(i);
            break;
          }
          const endIdx = closeIdx + closing.length;
          out += source.slice(i, endIdx);
          i = endIdx;
          continue;
        }
      }
    }

    // Double-quoted string literal
    if (ch === '"') {
      let j = i + 1;
      while (j < len) {
        if (source[j] === '\\') {
          j += 2;
          continue;
        }
        if (source[j] === '"') {
          j += 1;
          break;
        }
        j += 1;
      }
      out += source.slice(i, j);
      i = j;
      continue;
    }

    // Single-quoted string (JS/TS) or char literal (Rust; ignores lifetimes like 'a)
    if (ch === "'") {
      if (!isRust) {
        let j = i + 1;
        while (j < len) {
          if (source[j] === '\\') {
            j += 2;
            continue;
          }
          if (source[j] === "'") {
            j += 1;
            break;
          }
          j += 1;
        }
        out += source.slice(i, j);
        i = j;
        continue;
      }
      if (isRustCharLiteralStart(source, i)) {
        let j = i + 1;
        while (j < len) {
          if (source[j] === '\\') {
            j += 2;
            continue;
          }
          if (source[j] === "'") {
            j += 1;
            break;
          }
          j += 1;
        }
        out += source.slice(i, j);
        i = j;
        continue;
      }
    }

    // Template literal (JS/TS)
    if (!isRust && ch === '`') {
      let j = i + 1;
      while (j < len) {
        if (source[j] === '\\') {
          j += 2;
          continue;
        }
        if (source[j] === '`') {
          j += 1;
          break;
        }
        j += 1;
      }
      out += source.slice(i, j);
      i = j;
      continue;
    }

    // Regex literal (JS/TS) so `/*`, `//`, `'`, `"` inside `/.../` never corrupt comment stripping.
    if (!isRust && ch === '/' && next !== '/' && next !== '*') {
      let back = out.length - 1;
      while (back >= 0 && /\s/.test(out[back])) back -= 1;
      const prevChar = back >= 0 ? out[back] : '';
      const prevWordMatch = /[A-Za-z0-9_$]+$/.exec(out.slice(0, back + 1));
      const prevWord = prevWordMatch?.[0] ?? '';
      const canStartRegex =
        back < 0 ||
        '(=,:;[!&|?+-*~%^<>({'.includes(prevChar) ||
        prevWord === 'return' ||
        prevWord === 'throw' ||
        prevWord === 'case' ||
        prevWord === 'typeof' ||
        prevWord === 'void' ||
        prevWord === 'in' ||
        prevWord === 'of';
      if (canStartRegex) {
        let j = i + 1;
        let inCharClass = false;
        let closed = false;
        while (j < len && source[j] !== '\n' && source[j] !== '\r') {
          const rch = source[j];
          if (rch === '\\') {
            j += 2;
            continue;
          }
          if (rch === '[') {
            inCharClass = true;
          } else if (rch === ']') {
            inCharClass = false;
          } else if (rch === '/' && !inCharClass) {
            j += 1;
            while (j < len && /[a-z]/i.test(source[j])) j += 1;
            closed = true;
            break;
          }
          j += 1;
        }
        if (closed) {
          out += source.slice(i, j);
          i = j;
          continue;
        }
      }
    }

    out += ch;
    i += 1;
  }

  return out;
}

function extractBalancedBlock(source, startBraceIdx, openChar, closeChar) {
  let depth = 0;
  for (let i = startBraceIdx; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return source.slice(startBraceIdx + 1, i);
      }
    }
  }
  throw new Error(`Unbalanced delimiter '${openChar}${closeChar}' in source.`);
}

export function extractRustCommands(libRsContent) {
  const cleaned = stripComments(libRsContent, { rust: true });
  const marker = 'tauri::generate_handler![';
  const markerIdx = cleaned.indexOf(marker);
  if (markerIdx === -1) {
    throw new Error('Could not find tauri::generate_handler![ in src-tauri/src/lib.rs.');
  }

  const bracketIdx = markerIdx + marker.length - 1;
  const body = extractBalancedBlock(cleaned, bracketIdx, '[', ']');

  const commands = [];
  const duplicates = [];
  const seen = new Set();

  for (const rawEntry of body.split(',')) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const parts = entry.split('::');
    const name = parts[parts.length - 1]?.trim();
    if (!name || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
      throw new Error(`Invalid Rust handler entry: "${entry}"`);
    }
    if (seen.has(name)) {
      duplicates.push(name);
    } else {
      seen.add(name);
      commands.push(name);
    }
  }

  return { commands, duplicates };
}

export function extractTsIpcMapCommands(commandsTsContent) {
  const cleaned = stripComments(commandsTsContent);
  const markerMatch = /export\s+interface\s+IpcCommandMap\s*\{/.exec(cleaned);
  if (!markerMatch) {
    throw new Error('Could not find export interface IpcCommandMap in src/ipc/commands.ts.');
  }

  const braceIdx = cleaned.indexOf('{', markerMatch.index);
  const body = extractBalancedBlock(cleaned, braceIdx, '{', '}');

  const commands = [];
  const duplicates = [];
  const seen = new Set();

  let depth = 0;
  let token = '';

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === '{') {
      if (depth === 0) {
        const match = /^\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*$/.exec(token);
        if (match) {
          const name = match[1];
          if (name) {
            if (seen.has(name)) {
              duplicates.push(name);
            } else {
              seen.add(name);
              commands.push(name);
            }
          }
        }
        token = '';
      }
      depth += 1;
      continue;
    }

    if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        token = '';
      }
      continue;
    }

    if (depth === 0) {
      if (ch === ';' || ch === '\n' || ch === '\r') {
        token = '';
      } else {
        token += ch;
      }
    }
  }

  return { commands, duplicates };
}

export function extractTsBinaryCommands(clientTsContent) {
  const cleaned = stripComments(clientTsContent);
  const fnNames = ['invokeBinaryRead', 'invokeBinaryWrite'];
  const commands = [];

  for (const fnName of fnNames) {
    const fnRegex = new RegExp(`function\\s+${fnName}\\s*\\(([^)]*)\\)`, 'm');
    const fnMatch = fnRegex.exec(cleaned);
    if (!fnMatch) {
      throw new Error(`Could not find ${fnName}(...) in src/ipc/client.ts.`);
    }
    const paramsBlock = fnMatch[1] ?? '';
    const cmdParamMatch = /command\s*:\s*([^,)]+)/.exec(paramsBlock);
    if (!cmdParamMatch) {
      throw new Error(`Could not parse command parameter union in ${fnName}.`);
    }
    const unionText = cmdParamMatch[1] ?? '';
    for (const literalMatch of unionText.matchAll(/['"]([a-zA-Z0-9_]+)['"]/g)) {
      const name = literalMatch[1];
      if (name && !commands.includes(name)) {
        commands.push(name);
      }
    }
  }

  return commands;
}

function collectSourceFiles(dirPath, rootDir) {
  if (!existsSync(dirPath)) return [];
  const entries = readdirSync(dirPath, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const abs = path.join(dirPath, entry.name);
    const rel = path.relative(rootDir, abs).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      if (rel === 'src/__tests__' || entry.name === 'node_modules') continue;
      files.push(...collectSourceFiles(abs, rootDir));
    } else if (entry.isFile() && SOURCE_FILE_EXTENSIONS.has(path.extname(entry.name))) {
      files.push({ abs, rel });
    }
  }

  return files;
}

function specifierImportsInvoke(specifierList) {
  return specifierList
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .some((part) => {
      const normalized = part.replace(/^type\s+/, '');
      const imported = normalized.split(/\s+as\s+/)[0]?.trim();
      return imported === 'invoke';
    });
}

export function findRawIpcBypasses(rootDir = ROOT_DIR) {
  const srcDir = path.join(rootDir, 'src');
  const files = collectSourceFiles(srcDir, rootDir);
  const violations = [];

  const staticImportRe =
    /\b(?:import|export)\s+([^;'"`]+?)\s+from\s+['"]@tauri-apps\/api\/core['"]/g;
  const dynamicImportRe = /\b(?:import|require)\s*\(\s*['"]@tauri-apps\/api\/core['"]\s*\)/;
  const tauriInternalsRe =
    /\b__TAURI_INTERNALS__\b|\b__TAURI__\s*(?:\.\s*core|\[\s*['"]core['"]\s*\])/;

  for (const file of files) {
    if (file.rel === 'src/ipc/client.ts') continue;
    const raw = readFileSync(file.abs, 'utf8');
    const cleaned = stripComments(raw);

    for (const match of cleaned.matchAll(staticImportRe)) {
      const clause = (match[1] ?? '').trim();
      if (/^type\s/.test(clause)) continue;
      if (clause.startsWith('*')) {
        violations.push(`${file.rel}: namespace import/export from @tauri-apps/api/core`);
        continue;
      }
      const braceMatch = /\{([\s\S]*?)\}/.exec(clause);
      if (braceMatch && specifierImportsInvoke(braceMatch[1] ?? '')) {
        violations.push(`${file.rel}: direct "invoke" import/export from @tauri-apps/api/core`);
        continue;
      }
      if (!braceMatch) {
        violations.push(`${file.rel}: non-named import/export from @tauri-apps/api/core`);
      }
    }

    if (dynamicImportRe.test(cleaned)) {
      violations.push(`${file.rel}: dynamic import/require of @tauri-apps/api/core`);
    }
    if (tauriInternalsRe.test(cleaned)) {
      violations.push(`${file.rel}: direct reference to __TAURI_INTERNALS__ / __TAURI__.core`);
    }
  }

  return violations;
}

export function verifyCapabilitiesConfig(rootDir = ROOT_DIR) {
  const capDir = path.join(rootDir, 'src-tauri/capabilities');
  const capPath = path.join(capDir, 'default.json');
  const problems = [];

  if (existsSync(capDir)) {
    const extraCaps = readdirSync(capDir, { withFileTypes: true })
      .filter((entry) => entry.name !== 'default.json')
      .map((entry) => entry.name);
    if (extraCaps.length > 0) {
      problems.push(
        `Unexpected extra capability files in src-tauri/capabilities/: ${extraCaps.join(', ')}`,
      );
    }
  }

  let cap;
  try {
    cap = JSON.parse(readFileSync(capPath, 'utf8'));
  } catch (error) {
    return [
      `Failed to parse src-tauri/capabilities/default.json: ${error instanceof Error ? error.message : String(error)}`,
    ];
  }

  if (cap?.remote !== undefined) {
    problems.push('capabilities/default.json must not declare a "remote" IPC scope.');
  }

  if (
    !Array.isArray(cap?.windows) ||
    cap.windows.length !== EXPECTED_CAPABILITY_WINDOWS.length ||
    cap.windows.some((win, idx) => win !== EXPECTED_CAPABILITY_WINDOWS[idx])
  ) {
    problems.push(
      `capabilities/default.json windows must be exactly ${JSON.stringify(EXPECTED_CAPABILITY_WINDOWS)} (got ${JSON.stringify(cap?.windows)}).`,
    );
  }

  if (!Array.isArray(cap?.permissions)) {
    problems.push('capabilities/default.json permissions must be an array of strings.');
    return problems;
  }

  const nonStringPermissions = cap.permissions.filter((perm) => typeof perm !== 'string');
  if (nonStringPermissions.length > 0) {
    problems.push(
      'capabilities/default.json must not contain object-scoped or non-string permissions.',
    );
  }

  const expectedSet = new Set(EXPECTED_CAPABILITY_PERMISSIONS);
  const actualSet = new Set(cap.permissions.filter((perm) => typeof perm === 'string'));

  const extra = [...actualSet].filter((perm) => !expectedSet.has(perm));
  const missing = [...expectedSet].filter((perm) => !actualSet.has(perm));
  if (extra.length > 0) {
    problems.push(`capabilities/default.json grants unexpected permissions: ${extra.join(', ')}.`);
  }
  if (missing.length > 0) {
    problems.push(
      `capabilities/default.json is missing expected permissions: ${missing.join(', ')}.`,
    );
  }

  return problems;
}

function parseCspDirectives(csp) {
  const directives = new Map();
  for (const part of csp.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const name = tokens[0]?.toLowerCase() ?? '';
    if (!name) continue;
    directives.set(name, tokens.slice(1));
  }
  return directives;
}

export function verifyTauriSecurityConfig(rootDir = ROOT_DIR) {
  const confPath = path.join(rootDir, 'src-tauri/tauri.conf.json');
  const problems = [];

  let conf;
  try {
    conf = JSON.parse(readFileSync(confPath, 'utf8'));
  } catch (error) {
    return [
      `Failed to parse src-tauri/tauri.conf.json: ${error instanceof Error ? error.message : String(error)}`,
    ];
  }

  if (conf?.app?.security?.freezePrototype !== true) {
    problems.push('tauri.conf.json app.security.freezePrototype must be true.');
  }

  if (conf?.plugins?.updater?.requireSignedVersion !== true) {
    problems.push('tauri.conf.json plugins.updater.requireSignedVersion must be true.');
  }

  const endpoints = conf?.plugins?.updater?.endpoints;
  if (!Array.isArray(endpoints) || endpoints.length === 0) {
    problems.push('tauri.conf.json plugins.updater.endpoints must be a non-empty HTTPS array.');
  } else {
    for (const endpoint of endpoints) {
      if (typeof endpoint !== 'string' || !endpoint.trim()) {
        problems.push('tauri.conf.json contains an invalid empty updater endpoint.');
        continue;
      }
      let parsed;
      try {
        parsed = new URL(endpoint);
      } catch {
        problems.push(`tauri.conf.json updater endpoint is not a valid URL: "${endpoint}".`);
        continue;
      }
      if (
        parsed.protocol !== 'https:' ||
        parsed.username !== '' ||
        parsed.password !== '' ||
        parsed.search !== '' ||
        parsed.hash !== ''
      ) {
        problems.push(`tauri.conf.json updater endpoint must be a clean HTTPS URL: "${endpoint}".`);
      }
    }
  }

  const csp = conf?.app?.security?.csp;
  if (typeof csp !== 'string' || !csp.trim()) {
    problems.push('tauri.conf.json app.security.csp must be a non-empty string.');
  } else {
    const directives = parseCspDirectives(csp);
    for (const requiredNone of ['base-uri', 'object-src', 'frame-ancestors', 'form-action']) {
      const values = directives.get(requiredNone);
      if (values?.length !== 1 || values[0] !== "'none'") {
        problems.push(
          `tauri.conf.json CSP directive "${requiredNone}" must be strictly 'none' (got ${JSON.stringify(values ?? null)}).`,
        );
      }
    }
    for (const [directiveName, values] of directives.entries()) {
      if (values.includes("'unsafe-eval'")) {
        problems.push(
          `tauri.conf.json CSP directive "${directiveName}" must not allow 'unsafe-eval'.`,
        );
      }
    }
  }

  return problems;
}

export function verifyIpcContract(rootDir = ROOT_DIR) {
  const libRs = readFileSync(path.join(rootDir, 'src-tauri/src/lib.rs'), 'utf8');
  const commandsTs = readFileSync(path.join(rootDir, 'src/ipc/commands.ts'), 'utf8');
  const clientTs = readFileSync(path.join(rootDir, 'src/ipc/client.ts'), 'utf8');

  const rust = extractRustCommands(libRs);
  const tsMap = extractTsIpcMapCommands(commandsTs);
  const tsBinary = extractTsBinaryCommands(clientTs);

  const overlap = tsBinary.filter((name) => tsMap.commands.includes(name));
  const tsAll = [...new Set([...tsMap.commands, ...tsBinary])];

  const rustSet = new Set(rust.commands);
  const tsSet = new Set(tsAll);

  const missingInTs = rust.commands.filter((name) => !tsSet.has(name));
  const missingInRust = tsAll.filter((name) => !rustSet.has(name));

  const rawIpcBypasses = findRawIpcBypasses(rootDir);
  const capabilityProblems = verifyCapabilitiesConfig(rootDir);
  const securityConfigProblems = verifyTauriSecurityConfig(rootDir);

  return {
    rustCount: rust.commands.length,
    tsMapCount: tsMap.commands.length,
    tsBinaryCount: tsBinary.length,
    tsTotalCount: tsAll.length,
    rustDuplicates: rust.duplicates,
    tsDuplicates: [...tsMap.duplicates, ...overlap],
    missingInTs,
    missingInRust,
    rawIpcBypasses,
    capabilityProblems,
    securityConfigProblems,
  };
}

const isCliEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCliEntrypoint) {
  const report = verifyIpcContract();
  const problems = [];

  if (report.rustCount === 0) {
    problems.push('No Rust Tauri commands found in generate_handler![].');
  }
  if (report.rustDuplicates.length > 0) {
    problems.push(`Duplicate Rust handlers: ${report.rustDuplicates.join(', ')}`);
  }
  if (report.tsDuplicates.length > 0) {
    problems.push(`Duplicate TypeScript IPC keys: ${report.tsDuplicates.join(', ')}`);
  }
  if (report.missingInTs.length > 0) {
    problems.push(
      `Commands registered in Rust but missing in TS (${report.missingInTs.length}): ${report.missingInTs.join(', ')}`,
    );
  }
  if (report.missingInRust.length > 0) {
    problems.push(
      `Commands declared in TS but missing in Rust (${report.missingInRust.length}): ${report.missingInRust.join(', ')}`,
    );
  }
  for (const bypass of report.rawIpcBypasses) {
    problems.push(`Raw IPC bypass: ${bypass}`);
  }
  for (const problem of report.capabilityProblems) {
    problems.push(problem);
  }
  for (const problem of report.securityConfigProblems) {
    problems.push(problem);
  }

  if (problems.length > 0) {
    for (const problem of problems) {
      console.error(`[verify-ipc-contract] ERROR: ${problem}`);
    }
    process.exit(1);
  }

  console.log(
    `[verify-ipc-contract] OK: ${report.rustCount} commands aligned (${report.tsMapCount} IpcCommandMap + ${report.tsBinaryCount} binary), zero raw IPC bypasses, capabilities and tauri.conf.json hardened.`,
  );
}
