import { CheckCircle2 } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface Action {
  label: string;
  onClick: () => void;
  variant?: 'default' | 'outline' | 'ghost' | 'secondary' | 'destructive' | 'link';
}

interface CreateSuccessStateProps {
  title: string;
  entityName: string;
  description: string;
  actions: [Action, ...Action[]];
}

export default function CreateSuccessState({ title, entityName, description, actions }: CreateSuccessStateProps) {
  return (
    <div className="flex flex-col items-center justify-center gap-5 px-4 py-10 text-center">
      <div className="flex size-14 items-center justify-center rounded-full border border-emerald-500/20 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
        <CheckCircle2 className="size-7" aria-hidden="true" />
      </div>
      <div className="max-w-sm space-y-2">
        <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
        <p className="text-sm leading-relaxed text-muted-foreground">
          <span className="font-medium text-foreground">&ldquo;{entityName}&rdquo;</span> {description}
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        {actions.map(({ label, onClick, variant = 'outline' }, index) => (
          <Button key={label} variant={index === 0 ? 'default' : variant} onClick={onClick}>
            {label}
          </Button>
        ))}
      </div>
    </div>
  );
}
