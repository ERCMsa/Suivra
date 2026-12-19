import { useMemo, useState } from 'react';
import { Check, ChevronsUpDown, Package, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Product } from '@/hooks/useInventory';
import { useLanguage } from '@/hooks/useLanguage';
import { cn } from '@/lib/utils';

interface ProductComboboxProps {
  products: Product[];
  value: string;
  onChange: (productId: string) => void;
  excludedIds?: string[];
  /** Allow choosing materials with zero stock (e.g. editing an old document). */
  includeZeroStock?: boolean;
  placeholder?: string;
  className?: string;
}

/**
 * Searchable material picker. The user types directly in the search field
 * once the trigger is opened; filtering is immediate on designation,
 * reference, type, brand and color.
 */
const ProductCombobox = ({
  products,
  value,
  onChange,
  excludedIds = [],
  includeZeroStock = false,
  placeholder,
  className,
}: ProductComboboxProps) => {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  const selected = products.find(p => p.id === value);

  const available = useMemo(() => {
    return products.filter(p => {
      if (p.id !== value && excludedIds.includes(p.id)) return false;
      if (p.id !== value && !includeZeroStock && Number(p.quantity) <= 0) return false;
      return true;
    });
  }, [products, excludedIds, includeZeroStock, value]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return available;
    return available.filter(p => [
      p.designation,
      p.type,
      p.color,
      p.unit,
      p.brand,
      String(p.thickness ?? ''),
    ].some(field => String(field || '').toLowerCase().includes(term)));
  }, [available, query]);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery('');
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className={cn(
            'w-full justify-between rounded-xl text-sm font-normal h-10 px-3',
            !selected && 'text-muted-foreground',
            className,
          )}
        >
          {selected ? (
            <span className="flex items-center gap-2 min-w-0">
              <span className="truncate">{selected.designation}</span>
              <span className="text-xs text-muted-foreground shrink-0">
                {t.currentStock}: {Number(selected.quantity)}
              </span>
            </span>
          ) : (
            <span className="truncate">{placeholder || t.selectItem}</span>
          )}
          <ChevronsUpDown className="ms-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="p-0 rounded-xl w-[var(--radix-popover-trigger-width)] min-w-[260px]"
        align="start"
      >
        <div className="flex items-center gap-2 border-b px-3">
          <Search className="h-4 w-4 shrink-0 opacity-50" />
          <Input
            autoFocus
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={t.searchProduct}
            className="border-0 h-10 px-0 text-sm bg-transparent focus-visible:ring-0 shadow-none"
          />
        </div>
        <div className="max-h-64 overflow-y-auto p-1">
          {filtered.length === 0 ? (
            <p className="py-5 text-center text-xs text-muted-foreground">{t.noSearchResults}</p>
          ) : (
            filtered.slice(0, 100).map(p => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  onChange(p.id);
                  setOpen(false);
                  setQuery('');
                }}
                className={cn(
                  'w-full flex items-center gap-2 text-start rounded-lg px-2 py-1.5 text-sm hover:bg-accent transition-colors',
                  p.id === value && 'bg-accent/60',
                )}
              >
                {p.image_url ? (
                  <img src={p.image_url} alt="" className="w-7 h-7 rounded-md object-cover shrink-0" />
                ) : (
                  <span className="w-7 h-7 rounded-md bg-muted/50 flex items-center justify-center shrink-0">
                    <Package className="h-3.5 w-3.5 text-muted-foreground" />
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{p.designation}</span>
                  <span className="block truncate text-[10px] text-muted-foreground">
                    {[p.type, p.brand, p.thickness ? `Réf: ${p.thickness}` : null].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <span className="text-xs text-muted-foreground shrink-0 whitespace-nowrap">
                  {Number(p.quantity)} {p.unit}
                </span>
                {p.id === value && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
              </button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
};

export default ProductCombobox;
