import { Fragment, useEffect, useRef, type ComponentType, type ReactNode } from 'react';
import { AlertTriangle, Loader2, type LucideProps } from 'lucide-react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from '@/components/ui/pagination';
import EmptyState from '@/components/reusables/EmptyState';
import { cn } from '@/lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

export interface Column<T> {
  key: string;
  label: string;
  cell?: (row: T) => ReactNode;
  align?: 'left' | 'right' | 'center';
  width?: string;
  nowrap?: boolean;
  /** Top-align the cell (for multi-line content such as prompts/outputs). */
  top?: boolean;
}

interface DataTableProps<T> {
  columns: Column<T>[];
  rows: T[];
  label: string;
  rowKey: (row: T) => string;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  empty?: { icon?: ComponentType<LucideProps>; title: string; text?: string };
  page?: { page: number; size: number; total: number };
  onPage?: (page: number) => void;
  /** Infinite scroll instead of page controls: provide these, not page/onPage. A sentinel
      row fires onLoadMore via IntersectionObserver once it scrolls into view. */
  onLoadMore?: () => void;
  hasMore?: boolean;
  loadingMore?: boolean;
  scrollable?: boolean;
  /** Extra row rendered directly under a row when expanded (e.g. raw JSON detail). */
  expandedRowKey?: string | null;
  renderExpanded?: (row: T) => ReactNode;
  onRowClick?: (row: T) => void;
}

const cellClass = <T,>(c: Column<T>) =>
  cn(c.align === 'right' && 'text-right', c.align === 'center' && 'text-center', c.nowrap && 'whitespace-nowrap', c.top && 'align-top');

function pageList(page: number, pages: number): (number | 'gap')[] {
  const out: (number | 'gap')[] = [];
  for (let p = 1; p <= pages; p++) {
    if (p === 1 || p === pages || Math.abs(p - page) <= 1) out.push(p);
    else if (out[out.length - 1] !== 'gap') out.push('gap');
  }
  return out;
}

// The app's table: a loading/error/empty state, and (unlike a stock data table) an
// optional expandable detail row per record -- what this app's raw-result inspection needs.
export default function DataTable<T>({
  columns,
  rows,
  label,
  rowKey,
  loading = false,
  error = '',
  onRetry,
  empty = { title: 'Nothing here yet.' },
  page,
  onPage,
  onLoadMore,
  hasMore,
  loadingMore,
  scrollable = false,
  expandedRowKey,
  renderExpanded,
  onRowClick,
}: DataTableProps<T>) {
  const sentinelRef = useRef<HTMLTableRowElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!onLoadMore || !hasMore) return;
    const el = sentinelRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) onLoadMore();
      },
      { root: scrollable ? scrollContainerRef.current : null, rootMargin: '200px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [onLoadMore, hasMore, scrollable]);

  if (error) {
    return (
      <div className="flex items-center gap-2 p-4 text-sm text-destructive" role="alert">
        <AlertTriangle className="size-4 shrink-0" />
        <span>
          {error}
          {onRetry && (
            <>
              {' '}
              <button type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={onRetry}>
                Try again
              </button>
            </>
          )}
        </span>
      </div>
    );
  }

  return (
    <>
      <div
        ref={scrollContainerRef}
        role={scrollable ? 'region' : undefined}
        aria-label={scrollable ? `${label} scroll area` : undefined}
        tabIndex={scrollable ? 0 : undefined}
        onScroll={(event) => {
          const element = event.currentTarget;
          if (scrollable && element.scrollHeight - element.scrollTop - element.clientHeight <= 200) {
            onLoadMore?.();
          }
        }}
        className={cn('overflow-hidden rounded-lg border', scrollable && 'max-h-[70vh] overflow-auto')}
      >
        <Table
          aria-label={label}
          aria-busy={loading || undefined}
          className={cn(
            'transition-opacity [&_td]:px-4 [&_td]:py-3 [&_th]:px-4 [&_th]:py-3',
            loading && rows.length > 0 && 'opacity-60'
          )}
        >
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              {columns.map((c) => (
                <TableHead
                  key={c.key}
                  className={cn('text-xs font-medium text-muted-foreground', cellClass(c))}
                  style={c.width ? { width: c.width } : undefined}
                >
                  {c.label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 && loading ? (
              Array.from({ length: 5 }, (_, rowIndex) => (
                <TableRow key={`loading-${rowIndex}`} aria-hidden="true">
                  {columns.map((column) => (
                    <TableCell key={column.key}>
                      <div className="h-4 w-3/4 animate-pulse rounded bg-muted" />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={columns.length}>
                  <EmptyState icon={empty.icon} title={empty.title} text={empty.text} compact />
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row) => {
                const k = rowKey(row);
                const expanded = expandedRowKey === k;
                return (
                  <Fragment key={k}>
                    <TableRow
                      className={onRowClick ? 'cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring' : ''}
                      tabIndex={onRowClick ? 0 : undefined}
                      onClick={() => onRowClick?.(row)}
                      onKeyDown={(event) => {
                        if (onRowClick && (event.key === 'Enter' || event.key === ' ')) {
                          event.preventDefault();
                          onRowClick(row);
                        }
                      }}
                    >
                      {columns.map((c) => (
                        <TableCell key={c.key} className={cellClass(c)} style={c.width ? { width: c.width } : undefined}>
                          {c.cell?.(row)}
                        </TableCell>
                      ))}
                    </TableRow>
                    {expanded && renderExpanded && (
                      <TableRow>
                        <TableCell colSpan={columns.length} className="p-0">
                          {renderExpanded(row)}
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                );
              })
            )}
            {onLoadMore && hasMore && (
              <TableRow ref={sentinelRef}>
                <TableCell colSpan={columns.length} className="py-4 text-center text-sm text-muted-foreground">
                  {loadingMore && (
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="size-4 animate-spin" /> Loading more&hellip;
                    </span>
                  )}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
      {page && page.total > 0 && onPage && (
        <div className="flex flex-col gap-3 border-t px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-muted-foreground">
            Showing <strong className="font-medium text-foreground">{(page.page - 1) * page.size + 1}</strong>&#8211;
            <strong className="font-medium text-foreground">{Math.min(page.page * page.size, page.total)}</strong> of{' '}
            <strong className="font-medium text-foreground">{page.total}</strong>
          </p>
          <Pagination className="mx-0 w-auto">
            <PaginationContent>
              <PaginationItem>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <PaginationPrevious
                        href="#"
                        onClick={(e) => {
                          e.preventDefault();
                          if (page.page > 1) onPage(page.page - 1);
                        }}
                        className={page.page <= 1 ? 'pointer-events-none opacity-40' : ''}
                      />
                    }
                  />
                  <TooltipContent>Previous page</TooltipContent>
                </Tooltip>
              </PaginationItem>
              {pageList(page.page, Math.max(1, Math.ceil(page.total / page.size))).map((p, i) =>
                p === 'gap' ? (
                  <PaginationItem key={`gap-${i}`}>
                    <PaginationEllipsis />
                  </PaginationItem>
                ) : (
                  <PaginationItem key={p}>
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <PaginationLink
                            href="#"
                            isActive={p === page.page}
                            onClick={(e) => {
                              e.preventDefault();
                              onPage(p);
                            }}
                          >
                            {p}
                          </PaginationLink>
                        }
                      />
                      <TooltipContent>Go to page {p}</TooltipContent>
                    </Tooltip>
                  </PaginationItem>
                )
              )}
              <PaginationItem>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <PaginationNext
                        href="#"
                        onClick={(e) => {
                          e.preventDefault();
                          if (page.page * page.size < page.total) onPage(page.page + 1);
                        }}
                        className={page.page * page.size >= page.total ? 'pointer-events-none opacity-40' : ''}
                      />
                    }
                  />
                  <TooltipContent>Next page</TooltipContent>
                </Tooltip>
              </PaginationItem>
            </PaginationContent>
          </Pagination>
        </div>
      )}
    </>
  );
}
