import { Card, CardContent } from '../ui/card';

export interface StatusCard<K extends string> {
  key: K;
  label: string;
  count: number;
  /** Text colour class for the count, e.g. 'text-green-600'. */
  tone: string;
  /** Accessible name when the default "Show <label> <itemNoun>" reads badly. */
  ariaLabel?: string;
}

// Literal class names so Tailwind keeps them; one column per card on wide screens.
const XL_COLS: Record<number, string> = { 3: 'xl:grid-cols-3', 4: 'xl:grid-cols-4', 5: 'xl:grid-cols-5', 6: 'xl:grid-cols-6' };

/**
 * Summary cards that double as the list's filter: each shows a count, and clicking it shows
 * only those rows. The counts and the filter must come from the same bucketing function, so
 * the number on a card always equals the rows it shows.
 */
export function StatusCardFilter<K extends string>({
  cards,
  value,
  onChange,
  label,
  itemNoun = '',
}: {
  cards: StatusCard<K>[];
  value: K;
  onChange: (key: K) => void;
  /** Accessible name of the group, e.g. "Filter assigned trainings". */
  label: string;
  /** What the rows are, for each card's name: "trainings" gives "Show completed trainings". */
  itemNoun?: string;
}) {
  return (
    <div role="group" aria-label={label} className={`mb-5 grid grid-cols-2 gap-4 md:grid-cols-3 ${XL_COLS[cards.length] ?? 'xl:grid-cols-6'}`}>
      {cards.map((c) => (
        <Card key={c.key} className={value === c.key ? 'ring-2 ring-primary' : ''}>
          <button
            type="button"
            className="w-full rounded-lg text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
            aria-pressed={value === c.key}
            aria-label={c.ariaLabel ?? `Show ${c.label.charAt(0).toLowerCase()}${c.label.slice(1)}${itemNoun ? ` ${itemNoun}` : ''}`}
            onClick={() => onChange(c.key)}
          >
            <CardContent>
              <div className={`text-2xl font-semibold ${c.tone}`}>{c.count}</div>
              <div className="text-xs text-slate-500">{c.label}</div>
            </CardContent>
          </button>
        </Card>
      ))}
    </div>
  );
}
