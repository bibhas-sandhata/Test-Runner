import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { cn } from '@/lib/utils';

interface AvatarInitialsProps {
  name: string;
  className?: string;
  fallbackClassName?: string;
}

export default function AvatarInitials({ name, className, fallbackClassName }: AvatarInitialsProps) {
  const initials = name
    .trim()
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('');

  return (
    <Avatar className={className}>
      <AvatarFallback className={cn('bg-primary/10 font-semibold text-primary', fallbackClassName)}>
        {initials || '?'}
      </AvatarFallback>
    </Avatar>
  );
}
