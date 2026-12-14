import { isSafeStoredBookPath } from '@/lib/validation';
import type { FileFormat } from '@/types/domain';

export function isPdfReadableLocally(
  filePath: string,
  fileFormat: FileFormat,
): boolean {
  return fileFormat === 'pdf' && isSafeStoredBookPath(filePath);
}

export function isItemReadableLocally(
  filePath: string,
  fileFormat: FileFormat,
): boolean {
  return (
    (fileFormat === 'pdf' || fileFormat === 'epub') &&
    isSafeStoredBookPath(filePath)
  );
}
