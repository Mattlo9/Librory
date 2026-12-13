declare module 'bun:test' {
  export function describe(label: string, fn: () => void): void;
  export function test(label: string, fn: () => void | Promise<void>): void;
  export function afterEach(fn: () => void | Promise<void>): void;

  interface Matchers<T> {
    toBe(expected: T): void;
    toBeNull(): void;
    toEqual(expected: unknown): void;
    toBeUndefined(): void;
    toBeInstanceOf(ctor: new (...args: never[]) => unknown): void;
    toContain(substr: string): void;
    toThrow(pattern?: string | RegExp): void;
    toBeLessThan(expected: number): void;
    toBeGreaterThanOrEqual(expected: number): void;
    toBeLessThanOrEqual(expected: number): void;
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
};
