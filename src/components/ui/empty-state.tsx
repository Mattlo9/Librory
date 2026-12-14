import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description: string;
  actions?: ReactNode;
  className?: string;
}

/**
 * Minimalist card empty state modeled after ShadcnSpace empty-state-01.
 */
export function EmptyState({
  icon,
  title,
  description,
  actions,
  className,
}: EmptyStateProps) {
  return (
    <div className={cn('mx-auto w-full max-w-md', className)}>
      <div className="rounded-2xl border border-border bg-card p-8 shadow-sm">
        <div
          data-slot="empty"
          className="flex min-w-0 flex-1 flex-col items-center justify-center gap-5 rounded-lg border-none p-0 text-center text-balance"
        >
          <div
            data-slot="empty-header"
            className="flex max-w-sm flex-col items-center gap-3 text-center"
          >
            {icon ? (
              <div
                data-slot="empty-icon"
                data-variant="icon"
                className="mb-0 flex size-11 shrink-0 items-center justify-center rounded-xl bg-accent-brand/12 text-accent-brand [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-5"
              >
                {icon}
              </div>
            ) : null}
            <div
              data-slot="empty-title"
              className="text-base font-semibold tracking-tight text-foreground"
            >
              {title}
            </div>
            <div
              data-slot="empty-description"
              className="text-xs leading-relaxed text-muted-foreground [&>a]:underline [&>a]:underline-offset-4 [&>a:hover]:text-primary"
            >
              {description}
            </div>
          </div>
          {actions ? (
            <div
              data-slot="empty-content"
              className="flex w-full max-w-sm min-w-0 flex-row flex-wrap items-center justify-center gap-2 text-sm text-balance"
            >
              {actions}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
