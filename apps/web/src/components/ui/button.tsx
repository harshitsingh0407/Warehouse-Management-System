import { cva, type VariantProps } from 'class-variance-authority';
import type { ButtonHTMLAttributes, Ref } from 'react';
import { cn } from '../../lib/utils';

/**
 * Button in the shadcn/ui style: the component is a plain file in OUR repo (not a black-box
 * library), and its looks are a table of variants (class-variance-authority).
 *   <Button>Save</Button>  <Button variant="secondary" size="sm">Cancel</Button>
 *
 * Visual hierarchy (UI refresh, ADR-0031): `primary` is the ONE blue button per screen area —
 * the next step the user most likely wants. Everything else is `secondary` (white, outlined).
 * Small secondary buttons (row actions in tables) are quieter still, so a row of
 * "Edit · Move · Adjust" does not shout louder than the page's main action.
 */
const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 rounded-lg font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        // White on blue-600 = 5.2:1 contrast (WCAG AA needs 4.5:1).
        primary:
          'bg-blue-600 text-white shadow-sm hover:bg-blue-700 active:bg-blue-800 disabled:bg-blue-300',
        secondary:
          'bg-white text-slate-800 shadow-sm ring-1 ring-inset ring-slate-300 hover:bg-slate-50 hover:text-slate-900 disabled:text-slate-400',
        danger: 'bg-red-600 text-white shadow-sm hover:bg-red-700 disabled:bg-red-300',
        ghost: 'text-slate-200 hover:bg-white/10 hover:text-white',
        link: 'text-blue-700 underline-offset-2 hover:underline',
      },
      size: {
        md: 'px-3.5 py-2 text-sm ops:min-h-12 ops:px-4 ops:text-base ops:[&_svg]:size-5',
        sm: 'px-2 py-1 text-xs',
        icon: 'size-8 p-0 ops:size-12 ops:[&_svg]:size-5',
      },
    },
    compoundVariants: [
      // Row actions: no shadow, a lighter outline; still slate-700 text (7:1 on white).
      {
        variant: 'secondary',
        size: 'sm',
        class: 'text-slate-700 shadow-none ring-slate-200 hover:ring-slate-300',
      },
    ],
    defaultVariants: { variant: 'primary', size: 'md' },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  ref?: Ref<HTMLButtonElement>;
}

export function Button({ variant, size, className, type = 'button', ...props }: ButtonProps) {
  return (
    <button type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />
  );
}
