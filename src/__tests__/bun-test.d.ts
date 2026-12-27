declare module 'bun:test' {
  export interface TestOptions {
    timeout?: number;
    retry?: number;
  }

  export function describe(label: string, fn: () => void): void;
  export function test(
    label: string,
    fn: () => void | Promise<void>,
    options?: number | TestOptions,
  ): void;
  export function it(
    label: string,
    fn: () => void | Promise<void>,
    options?: number | TestOptions,
  ): void;
  export function beforeAll(fn: () => void | Promise<void>): void;
  export function beforeEach(fn: () => void | Promise<void>): void;
  export function afterEach(fn: () => void | Promise<void>): void;
  export function afterAll(fn: () => void | Promise<void>): void;

  export interface Mock<T extends (...args: never[]) => unknown = (...args: unknown[]) => unknown> {
    (...args: Parameters<T>): ReturnType<T>;
    mock: {
      calls: Parameters<T>[];
      results: Array<{ type: 'return' | 'throw'; value: unknown }>;
    };
    mockClear(): this;
    mockReset(): this;
    mockRestore(): void;
    mockImplementation(fn: T): this;
    mockReturnValue(value: ReturnType<T>): this;
    mockResolvedValue(value: Awaited<ReturnType<T>>): this;
    mockRejectedValue(reason: unknown): this;
  }

  export function mock<T extends (...args: never[]) => unknown>(fn?: T): Mock<T>;
  export namespace mock {
    function restore(): void;
    function clearAllMocks(): void;
    function module(id: string, factory: () => unknown): void;
  }

  export function spyOn<T extends object, K extends keyof T>(
    target: T,
    method: K,
  ): T[K] extends (...args: never[]) => unknown ? Mock<T[K]> : Mock;

  interface AsyncMatchers<T> {
    toBe(expected: T): Promise<void>;
    toBeNull(): Promise<void>;
    toBeUndefined(): Promise<void>;
    toEqual(expected: unknown): Promise<void>;
    toContain(expected: unknown): Promise<void>;
    toThrow(pattern?: string | RegExp): Promise<void>;
    toHaveLength(expected: number): Promise<void>;
    toBeTruthy(): Promise<void>;
    toBeFalsy(): Promise<void>;
    toMatch(pattern: string | RegExp): Promise<void>;
    toMatchObject(expected: object): Promise<void>;
    readonly not: AsyncMatchers<T>;
  }

  interface Matchers<T> {
    toBe(expected: T): void;
    toBeNull(): void;
    toEqual(expected: unknown): void;
    toBeUndefined(): void;
    toBeInstanceOf(ctor: new (...args: never[]) => unknown): void;
    toContain(expected: unknown): void;
    toHaveLength(expected: number): void;
    toBeTruthy(): void;
    toBeFalsy(): void;
    toThrow(pattern?: string | RegExp): void;
    toBeGreaterThan(expected: number): void;
    toBeLessThan(expected: number): void;
    toBeGreaterThanOrEqual(expected: number): void;
    toBeLessThanOrEqual(expected: number): void;
    toBeCloseTo(expected: number, numDigits?: number): void;
    toMatch(pattern: string | RegExp): void;
    toMatchObject(expected: object): void;
    toHaveBeenCalled(): void;
    toHaveBeenCalledTimes(expected: number): void;
    toHaveBeenCalledWith(...args: unknown[]): void;
    readonly rejects: AsyncMatchers<unknown>;
    readonly resolves: AsyncMatchers<Awaited<T>>;
    readonly not: Matchers<T>;
  }

  export function expect<T>(actual: T): Matchers<T>;
}

declare module 'bun:sqlite' {
  export interface Statement<ReturnType = unknown> {
    run(...params: unknown[]): void;
    get(...params: unknown[]): ReturnType | null;
    all(...params: unknown[]): ReturnType[];
  }

  export class Database {
    constructor(filename?: string);
    exec(sql: string): void;
    query<ReturnType = unknown>(sql: string): Statement<ReturnType>;
    close(): void;
  }
}

declare const Bun: {
  file(path: string | URL): {
    text(): Promise<string>;
  };
  TOML: {
    parse(input: string): unknown;
  };
  JSONC: {
    parse(input: string): unknown;
  };
};
