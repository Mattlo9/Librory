import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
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
  const cleaned = stripComments(libRsContent);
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

  // Walk body at top-level depth (0) relative to IpcCommandMap's inner contents.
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

  return {
    rustCount: rust.commands.length,
    tsMapCount: tsMap.commands.length,
    tsBinaryCount: tsBinary.length,
    tsTotalCount: tsAll.length,
    rustDuplicates: rust.duplicates,
    tsDuplicates: [...tsMap.duplicates, ...overlap],
    missingInTs,
    missingInRust,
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

  if (problems.length > 0) {
    for (const problem of problems) {
      console.error(`[verify-ipc-contract] ERROR: ${problem}`);
    }
    process.exit(1);
  }

  console.log(
    `[verify-ipc-contract] OK: ${report.rustCount} commands aligned (${report.tsMapCount} IpcCommandMap + ${report.tsBinaryCount} binary).`,
  );
}
