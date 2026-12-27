import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '../..');
const STALE_BIOME_DIRECTIVE = ['biome', 'ignore'].join('-');

interface PackageJson {
  version?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

interface OxlintConfig {
  plugins?: string[];
  rules?: Record<string, unknown>;
  ignorePatterns?: string[];
}

interface Bunfig {
  fmt?: {
    endOfLine?: string;
    ignorePatterns?: string[];
  };
  test?: {
    root?: string;
  };
}

interface CargoToml {
  package?: {
    version?: string;
  };
}

function readRepoFile(relPath: string): string {
  return readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function readPackageJson(): PackageJson {
  return JSON.parse(readRepoFile('package.json')) as PackageJson;
}

function collectFilesRecursively(dirPath: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursively(fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('Toolchain migration contract (Bun + Oxlint + bun check + bun fmt)', () => {
  test('removes Biome config, Biome package, and TypeScript compiler package/scripts', () => {
    expect(existsSync(path.join(REPO_ROOT, 'biome.json'))).toBe(false);

    const pkg = readPackageJson();
    expect(pkg.dependencies?.['@biomejs/biome']).toBeUndefined();
    expect(pkg.devDependencies?.['@biomejs/biome']).toBeUndefined();
    expect(pkg.dependencies?.typescript).toBeUndefined();
    expect(pkg.devDependencies?.typescript).toBeUndefined();

    for (const [name, script] of Object.entries(pkg.scripts ?? {})) {
      expect({ name, usesBiome: /\bbiome\b/.test(script) }).toEqual({ name, usesBiome: false });
      expect({ name, usesTsc: /\btsc\b/.test(script) }).toEqual({ name, usesTsc: false });
    }
  });

  test('configures Oxlint with React/TS/a11y plugins, rules-of-hooks error, and build ignores', () => {
    const pkg = readPackageJson();
    expect(pkg.devDependencies?.oxlint).toBeTruthy();

    const config = Bun.JSONC.parse(readRepoFile('.oxlintrc.json')) as OxlintConfig;
    expect(config.plugins).toContain('typescript');
    expect(config.plugins).toContain('react');
    expect(config.plugins).toContain('jsx-a11y');
    expect(config.rules?.['react/rules-of-hooks']).toBe('error');
    expect(config.ignorePatterns).toContain('dist/**');
    expect(config.ignorePatterns).toContain('src-tauri/**');
    expect(config.ignorePatterns).toContain('node_modules/**');
  });

  test('keeps package.json scripts complete and guarded against Bun script recursion', () => {
    const scripts = readPackageJson().scripts ?? {};

    expect(scripts.lint).toMatch(/\boxlint\b/);
    expect(scripts.check).toContain('bun check --no-script');
    expect(scripts.typecheck).toContain('bun check --no-script');
    expect(scripts.build).toContain('bun check --no-script');
    expect(scripts.fmt).toContain('bun fmt --no-script');
    expect(scripts['fmt:check']).toContain('bun fmt --no-script');
    expect(scripts.test).toContain('bun test');
    expect(scripts['test:isolate']).toContain('bun test --isolate');
    expect(scripts['test:check']).toContain('bun test --check');
  });

  test('configures bunfig.toml [fmt] and [test] with cross-OS line endings and Rust/release ignores', () => {
    const config = Bun.TOML.parse(readRepoFile('bunfig.toml')) as Bunfig;

    expect(config.fmt?.endOfLine).toBe('auto');
    expect(config.fmt?.ignorePatterns).toContain('src-tauri/');
    expect(config.fmt?.ignorePatterns).toContain('rust-toolchain.toml');
    expect(config.fmt?.ignorePatterns).toContain('.github/release-notes/');
    expect(config.fmt?.ignorePatterns).toContain('dist/');
    expect(config.test?.root).toBe('src');
  });

  test('contains zero stale Biome suppression directives under src/', () => {
    const srcFiles = collectFilesRecursively(path.join(REPO_ROOT, 'src'));
    const offenders = srcFiles
      .filter((filePath) => readFileSync(filePath, 'utf8').includes(STALE_BIOME_DIRECTIVE))
      .map((filePath) => path.relative(REPO_ROOT, filePath).replaceAll('\\', '/'));

    expect(offenders).toEqual([]);
  });

  test('wires ci.yml and release.yml to Oxlint, Bun fmt, Bun check, isolated tests, and Bun scripts', () => {
    const requiredSteps = [
      'bun run lint',
      'bun run fmt:check',
      'bun run check',
      'bun test --isolate',
      'bun scripts/verify-ipc-contract.mjs',
      'bun scripts/smoke-dist.mjs',
    ];

    for (const relPath of ['.github/workflows/ci.yml', '.github/workflows/release.yml']) {
      const workflow = readRepoFile(relPath);
      expect({ relPath, hasBiome: /\bbiome\b/i.test(workflow) }).toEqual({
        relPath,
        hasBiome: false,
      });
      for (const step of requiredSteps) {
        expect({ relPath, step, present: workflow.includes(step) }).toEqual({
          relPath,
          step,
          present: true,
        });
      }
    }
  });

  test('keeps package.json, tauri.conf.json, and Cargo.toml versions synchronized', () => {
    const pkgVersion = readPackageJson().version;
    const tauriConfig = JSON.parse(readRepoFile('src-tauri/tauri.conf.json')) as {
      version?: string;
    };
    const cargo = Bun.TOML.parse(readRepoFile('src-tauri/Cargo.toml')) as CargoToml;

    expect(pkgVersion).toBeTruthy();
    expect(tauriConfig.version).toBe(pkgVersion);
    expect(cargo.package?.version).toBe(pkgVersion);
  });
});
