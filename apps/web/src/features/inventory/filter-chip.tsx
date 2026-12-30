import { X } from 'lucide-react';

/** "Location: A-01-02 ×" — shows a filter that came from a link, with a way to remove it. */
export function FilterChip({
  label,
  value,
  onClear,
}: {
  label: string;
  value: string;
  onClear: () => void;
}) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 py-1 pr-1 pl-3 text-sm text-blue-800 ring-1 ring-blue-200">
      {label}: <span className="font-mono font-medium">{value}</span>
      <button
        type="button"
        onClick={onClear}
        aria-label={`Remove ${label.toLowerCase()} filter`}
        className="rounded-full p-0.5 hover:bg-blue-100"
      >
        <X className="size-3.5" />
      </button>
    </span>
  );
}
