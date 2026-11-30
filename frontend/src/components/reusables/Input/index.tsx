import { forwardRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input as ShadcnInput } from '@/components/ui/input';
import Field from '@/components/reusables/Field';
import { cn } from '@/lib/utils';

type InputType = NonNullable<ComponentProps<typeof ShadcnInput>['type']>;

interface ReusableInputProps extends Omit<ComponentProps<typeof ShadcnInput>, 'type'> {
  type?: InputType;
  label?: string;
  required?: boolean;
  hint?: ReactNode;
  error?: string;
  action?: ReactNode;
  tooltip?: ReactNode;
  containerClassName?: string;
  showPasswordToggle?: boolean;
}

const ReusableInput = forwardRef<HTMLInputElement, ReusableInputProps>(
  (
    {
      type = 'text',
      label,
      required,
      hint,
      error,
      action,
      tooltip,
      containerClassName,
      showPasswordToggle = true,
      className,
      disabled,
      id,
      ...inputProps
    },
    ref
  ) => {
    const [passwordVisible, setPasswordVisible] = useState(false);
    const isPassword = type === 'password';
    const canRevealPassword = isPassword && showPasswordToggle;
    const input = (
      <div className={cn(canRevealPassword && 'relative', containerClassName)}>
        <ShadcnInput
          {...inputProps}
          ref={ref}
          id={id}
          type={canRevealPassword && passwordVisible ? 'text' : type}
          disabled={disabled}
          required={required}
          aria-invalid={error ? true : inputProps['aria-invalid']}
          className={cn(
            canRevealPassword && 'pr-10',
            error && 'border-destructive focus-visible:ring-destructive/30',
            className
          )}
        />
        {canRevealPassword && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="absolute right-1 top-1/2 size-7 -translate-y-1/2 text-muted-foreground"
            onClick={() => setPasswordVisible((visible) => !visible)}
            aria-label={passwordVisible ? 'Hide password' : 'Show password'}
            aria-pressed={passwordVisible}
            disabled={disabled}
          >
            {passwordVisible ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
          </Button>
        )}
      </div>
    );

    if (!label) return input;

    return (
      <Field
        id={id}
        label={label}
        required={required}
        hint={hint}
        error={error}
        action={action}
        tooltip={tooltip}
      >
        {input}
      </Field>
    );
  }
);

ReusableInput.displayName = 'ReusableInput';

export default ReusableInput;
