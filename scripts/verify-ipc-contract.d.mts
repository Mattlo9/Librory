export function stripComments(
  source: string,
  options?: { rust?: boolean },
): string;

export function findRawIpcBypasses(rootDir?: string): string[];
export function verifyCapabilitiesConfig(rootDir?: string): string[];
export function verifyTauriSecurityConfig(rootDir?: string): string[];
