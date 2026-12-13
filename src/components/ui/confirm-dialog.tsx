import { lazy, Suspense, useEffect, useState } from 'react';

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  isPending?: boolean;
  errorMessage?: string | null;
  onConfirm: () => void | Promise<void>;
}

const LazyConfirmDialogContent = lazy(
  () => import('@/components/ui/confirm-dialog-content'),
);

export function ConfirmDialog(props: ConfirmDialogProps) {
  const [hasOpened, setHasOpened] = useState(props.open);

  useEffect(() => {
    if (props.open) {
      setHasOpened(true);
    }
  }, [props.open]);

  if (!props.open && !hasOpened) {
    return null;
  }

  return (
    <Suspense fallback={null}>
      <LazyConfirmDialogContent {...props} />
    </Suspense>
  );
}
