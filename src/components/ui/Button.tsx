import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'xs' | 'sm' | 'md';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly ref?: Ref<HTMLButtonElement> | undefined;
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  readonly fullWidth?: boolean;
  readonly children: ReactNode;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'border border-[#8D7DF8]/60 bg-[#5B49E6] text-white hover:bg-[#6857EE] active:bg-[#4E3DD6] disabled:border-[#242832] disabled:bg-[#191D26] disabled:text-[#8E96A4]',
  secondary:
    'border border-[#242832] bg-[#141821] text-[#F1F2F4] hover:border-[#343B4A] hover:bg-[#1A1F2B] disabled:border-[#1E222B] disabled:bg-[#10131A] disabled:text-[#8E96A4]',
  ghost:
    'border border-transparent bg-transparent text-[#A0A5B0] hover:bg-[#171B24] hover:text-[#F1F2F4] disabled:text-[#8A92A0] disabled:hover:bg-transparent',
  danger:
    'border border-[#F06A72]/35 bg-[#F06A72]/10 text-[#F7969C] hover:bg-[#F06A72]/20 disabled:opacity-40',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: 'h-7 px-2.5 text-xs gap-1.5 rounded-md',
  sm: 'h-8 px-3 text-xs gap-1.5 rounded-lg',
  md: 'h-10 px-4 text-sm gap-2 rounded-lg',
};

export function Button({
  ref,
  variant = 'secondary',
  size = 'sm',
  fullWidth = false,
  className = '',
  type = 'button',
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      ref={ref}
      type={type}
      className={[
        'inline-flex items-center justify-center font-medium select-none',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C6AF6]',
        'disabled:cursor-not-allowed',
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        fullWidth ? 'w-full' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      {children}
    </button>
  );
}
