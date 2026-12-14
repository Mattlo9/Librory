export function formatIntervalShort(days: number): string {
  if (!Number.isFinite(days) || days <= 0) return 'hoy';
  const rounded = Math.round(days);
  if (rounded === 1) return '1 d';
  if (rounded < 14) return `${rounded} d`;
  if (rounded < 30) return `${Math.round(rounded / 7)} sem`;
  if (rounded < 365) return `${Math.max(1, Math.round(rounded / 30))} m`;
  const years = Number((rounded / 365).toFixed(1));
  return `${years} a`;
}
