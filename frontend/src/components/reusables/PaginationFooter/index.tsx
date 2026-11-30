import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import Select from '@/components/reusables/Select';

export const PAGE_SIZES = [10, 25, 50, 100] as const;

interface PaginationFooterProps {
  total: number;
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
  /** Noun for the count, e.g. "results", "test cases". */
  noun?: string;
}

/** promptfoo-style table footer: range, page N of M, page size, go-to and prev/next. */
export default function PaginationFooter({ total, page, pageSize, onPage, onPageSize, noun = 'results' }: PaginationFooterProps) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  const [goTo, setGoTo] = useState(String(page));
  useEffect(() => setGoTo(String(page)), [page]);

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 text-sm">
      <span>
        Showing <strong>{from.toLocaleString()}</strong> to <strong>{to.toLocaleString()}</strong> of <strong>{total.toLocaleString()}</strong> {noun}
      </span>
      <span>
        Page <strong>{page.toLocaleString()}</strong> of <strong>{pages.toLocaleString()}</strong>
      </span>
      <div className="flex items-center gap-3">
        <label className="flex items-center gap-2">
          <span className="whitespace-nowrap text-muted-foreground">Per page:</span>
          <Select size="sm" aria-label={`${noun} per page`} value={String(pageSize)} onValueChange={(v) => onPageSize(Number(v))} options={PAGE_SIZES.map(String)} className="w-20" />
        </label>
        <label className="flex items-center gap-2">
          <span className="whitespace-nowrap text-muted-foreground">Go to:</span>
          <Input
            type="number"
            min={1}
            max={pages}
            value={goTo}
            onChange={(e) => setGoTo(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onPage(Math.min(pages, Math.max(1, Number(goTo) || 1)));
            }}
            className="h-8 w-16"
            aria-label="Go to page"
          />
        </label>
        <div className="flex">
          <Button variant="outline" size="icon" className="size-8 rounded-r-none" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">
            <ChevronLeft className="size-4" />
          </Button>
          <Button variant="outline" size="icon" className="-ml-px size-8 rounded-l-none" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page">
            <ChevronRight className="size-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}
