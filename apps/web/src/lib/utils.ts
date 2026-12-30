import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Join class names, dropping falsy ones (clsx), and let later Tailwind classes win over
 * earlier conflicting ones (tailwind-merge): cn('px-2', isWide && 'px-6') → 'px-6'.
 * The standard helper behind every shadcn/ui component.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
