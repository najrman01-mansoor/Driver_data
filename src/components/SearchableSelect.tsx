import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, RefreshCw, Search, X } from 'lucide-react';
import type { MasterRecord } from '../types/dispatch';

interface SearchableSelectProps {
  id: string;
  label: string;
  placeholder: string;
  searchPlaceholder: string;
  items: MasterRecord[];
  value: string;
  onChange: (value: string) => void;
  loading?: boolean;
  error?: string | null;
  onRefresh?: () => void;
  required?: boolean;
  invalid?: boolean;
  emptyHint?: string;
}

const MAX_RENDERED_OPTIONS = 80;

export function SearchableSelect({
  id,
  label,
  placeholder,
  searchPlaceholder,
  items,
  value,
  onChange,
  loading = false,
  error = null,
  onRefresh,
  required = false,
  invalid = false,
  emptyHint = 'No matching records found.',
}: SearchableSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  useEffect(() => {
    if (open) {
      const timer = setTimeout(() => {
        searchInputRef.current?.focus();
      }, 40);
      return () => clearTimeout(timer);
    } else {
      setQuery('');
    }
  }, [open]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    const tokens = q.split(/\s+/).filter(Boolean);
    return items.filter((item) => {
      const haystack = `${item.name} ${item.subtitle || ''}`.toLowerCase();
      return tokens.every((t) => haystack.includes(t));
    });
  }, [items, query]);

  const visibleItems = useMemo(
    () => filteredItems.slice(0, MAX_RENDERED_OPTIONS),
    [filteredItems]
  );

  const selectedRecord = useMemo(
    () => items.find((item) => item.name === value),
    [items, value]
  );

  return (
    <div ref={containerRef} className="relative">
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <label htmlFor={id} className="block text-sm font-semibold text-neutral-800">
          {label}
          {required && <span className="text-[#A50016] ml-1" aria-hidden="true">*</span>}
        </label>
        <div className="flex items-center gap-2 text-xs text-neutral-500 tabular-nums">
          {!loading && items.length > 0 && (
            <span>{items.length.toLocaleString('en-IN')} active</span>
          )}
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="inline-flex items-center gap-1 text-neutral-600 hover:text-[#A50016] disabled:opacity-50 py-1 px-1.5 rounded-md transition-colors whitespace-nowrap"
              title={`Refresh ${label} list`}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Sync</span>
            </button>
          )}
        </div>
      </div>

      <button
        id={id}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className={`w-full min-h-[52px] px-4 py-3 bg-white border rounded-xl text-left flex items-center justify-between gap-3 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#A50016] ${
          invalid
            ? 'border-[#A50016] ring-1 ring-[#A50016]/30'
            : open
              ? 'border-[#A50016]'
              : 'border-neutral-300 hover:border-neutral-400'
        }`}
      >
        <div className="min-w-0 flex-1">
          {value ? (
            <div>
              <p className="text-[15px] font-medium text-neutral-900 truncate">{value}</p>
              {selectedRecord?.subtitle && (
                <p className="text-xs text-neutral-500 truncate mt-0.5">{selectedRecord.subtitle}</p>
              )}
            </div>
          ) : (
            <span className="text-[15px] text-neutral-400">
              {loading ? 'Loading from Google Sheets...' : placeholder}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {value && (
            <span
              role="button"
              tabIndex={0}
              aria-label={`Clear ${label}`}
              onClick={(e) => {
                e.stopPropagation();
                onChange('');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  onChange('');
                }
              }}
              className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100"
            >
              <X className="w-4 h-4" />
            </span>
          )}
          <ChevronDown
            className={`w-5 h-5 text-neutral-500 transition-transform duration-150 ${
              open ? 'rotate-180 text-[#A50016]' : ''
            }`}
          />
        </div>
      </button>

      {error && (
        <p className="mt-1.5 text-xs text-[#A50016] flex items-center justify-between gap-2">
          <span>{error}</span>
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              className="font-semibold underline underline-offset-2 shrink-0"
            >
              Retry
            </button>
          )}
        </p>
      )}

      {open && (
        <div className="mt-2 bg-white border border-neutral-200 rounded-2xl shadow-xl overflow-hidden z-40 relative">
          <div className="p-2.5 border-b border-neutral-100 bg-neutral-50/70">
            <div className="relative">
              <Search className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={searchPlaceholder}
                className="w-full min-h-[44px] pl-10 pr-9 py-2 bg-white border border-neutral-200 rounded-xl text-[15px] text-neutral-900 placeholder:text-neutral-400 focus:outline-none focus:border-[#A50016]"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-neutral-400 hover:text-neutral-700"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          <ul
            role="listbox"
            aria-labelledby={id}
            className="max-h-72 overflow-y-auto divide-y divide-neutral-100 overscroll-contain"
          >
            {loading && items.length === 0 ? (
              <li className="px-4 py-6 text-center text-sm text-neutral-500">
                Fetching records from Google Sheets...
              </li>
            ) : visibleItems.length === 0 ? (
              <li className="px-4 py-6 text-center text-sm text-neutral-500">{emptyHint}</li>
            ) : (
              visibleItems.map((item) => {
                const isSelected = item.name === value;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => {
                        onChange(item.name);
                        setOpen(false);
                      }}
                      className={`w-full min-h-[48px] px-4 py-3 text-left flex items-center justify-between gap-3 transition-colors ${
                        isSelected
                          ? 'bg-[#FDF2F3] text-[#A50016]'
                          : 'text-neutral-800 hover:bg-neutral-50 active:bg-neutral-100'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className={`text-[15px] truncate ${isSelected ? 'font-semibold' : 'font-medium'}`}>
                          {item.name}
                        </p>
                        {item.subtitle && (
                          <p className="text-xs text-neutral-500 truncate mt-0.5">{item.subtitle}</p>
                        )}
                      </div>
                      {isSelected && <Check className="w-4 h-4 text-[#A50016] shrink-0" />}
                    </button>
                  </li>
                );
              })
            )}
          </ul>

          {filteredItems.length > MAX_RENDERED_OPTIONS && (
            <div className="px-4 py-2 bg-neutral-50 border-t border-neutral-100 text-xs text-neutral-500 tabular-nums">
              Showing top {MAX_RENDERED_OPTIONS} of {filteredItems.length.toLocaleString('en-IN')} matches · Keep typing to narrow
            </div>
          )}
        </div>
      )}
    </div>
  );
}
