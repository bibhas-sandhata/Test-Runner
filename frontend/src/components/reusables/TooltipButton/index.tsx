import type { ComponentProps, ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

type TooltipSide = 'top' | 'right' | 'bottom' | 'left';

interface TooltipButtonProps extends ComponentProps<typeof Button> {
  tooltip: ReactNode;
  tooltipSide?: TooltipSide;
}

export default function TooltipButton({
  tooltip,
  tooltipSide = 'top',
  children,
  ...buttonProps
}: TooltipButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Button {...buttonProps} />}>{children}</TooltipTrigger>
      <TooltipContent side={tooltipSide}>{tooltip}</TooltipContent>
    </Tooltip>
  );
}
