import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';

interface PageHeaderProps {
  title: string;
  description?: ReactNode;
  /** Next to the title, e.g. a copy button. */
  titleActions?: ReactNode;
  /** Status badge shown after the title. */
  badge?: ReactNode;
  /** Parent page link shown before the title, e.g. { label: 'Runs', to: '/test-runs' }. */
  parent?: { label: string; to: string };
  actions?: ReactNode;
}

export default function PageHeader({ title, description, titleActions, badge, parent, actions }: PageHeaderProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="min-w-0 flex-1 basis-80">
        <div className="flex min-w-0 items-center gap-2">
          {parent && (
            <>
              <Link to={parent.to} className="shrink-0 text-sm text-muted-foreground hover:text-foreground">
                {parent.label}
              </Link>
              <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            </>
          )}
          <h1 className="min-w-0 truncate text-xl font-semibold tracking-tight">{title}</h1>
          {titleActions}
          {badge}
        </div>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
