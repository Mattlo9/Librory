import { invokeCommand } from '@/ipc/client';
import { formatLocalDateKey } from '@/lib/date';
import { hasSampleItems } from '@/services/bookRepository';

export { hasSampleItems };

export async function seedSampleLibrary(): Promise<void> {
  const localDate = formatLocalDateKey(new Date());
  await invokeCommand('db_seed_sample_library', { localDate });
}

export async function clearSampleLibrary(): Promise<string[]> {
  return invokeCommand('db_clear_sample_library');
}
