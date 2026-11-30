import { toast, type ExternalToast } from 'sonner';
import { Toaster } from '@/components/ui/sonner';

/**
 * App-wide toast notifications. Mount <AppToaster /> once at the root; anywhere else call
 * `notify.success(...)`, `notify.error(...)`, `notify.progress(...)` -- never sonner directly,
 * so position, duration and error wording stay consistent.
 */
export function AppToaster() {
  return <Toaster position="bottom-right" richColors closeButton duration={4000} />;
}

type Id = string | number;
const message = (e: unknown) => (e instanceof Error ? e.message : typeof e === 'string' ? e : 'Something went wrong.');

export const notify = {
  success: (title: string, opts?: ExternalToast) => toast.success(title, opts),
  info: (title: string, opts?: ExternalToast) => toast.info(title, opts),
  warning: (title: string, opts?: ExternalToast) => toast.warning(title, opts),
  /** Error toast; pass the caught error as `cause` and its message becomes the description. */
  error: (title: string, cause?: unknown, opts?: ExternalToast) =>
    toast.error(title, { description: cause === undefined ? undefined : message(cause), duration: 8000, ...opts }),
  /** A spinner toast for a long action; finish it with notify.done / notify.fail using the returned id. */
  progress: (title: string, opts?: ExternalToast): Id => toast.loading(title, { duration: Infinity, ...opts }),
  done: (id: Id, title: string, opts?: ExternalToast) => toast.success(title, { id, duration: 4000, ...opts }),
  fail: (id: Id, title: string, cause?: unknown, opts?: ExternalToast) =>
    toast.error(title, { id, description: cause === undefined ? undefined : message(cause), duration: 8000, ...opts }),
  dismiss: (id?: Id) => toast.dismiss(id),
};
