import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Loader2, Search, X } from 'lucide-react';

/**
 * Filter items by query (case-insensitive substring against searchText) and sort
 * matches Salesforce-style: exact prefix matches first, word-boundary matches next,
 * other substring matches last, ordered alphabetically within each tier.
 */
export function filterAndSortOptions(items, query, getLabel, getSearchText) {
  const q = String(query || '').trim().toLowerCase();
  const labelFn = getLabel || ((item) => String(item ?? ''));
  const searchFn = getSearchText || labelFn;

  const rank = (item) => {
    if (!q) return 0;
    const lbl = String(labelFn(item) || '').toLowerCase();
    if (lbl.startsWith(q)) return 0;
    if (lbl.includes(` ${q}`) || lbl.includes(`-${q}`) || lbl.includes(`/${q}`)) return 1;
    if (lbl.includes(q)) return 2;
    return 3;
  };

  return (items || [])
    .filter((item) => {
      if (!q) return true;
      return String(searchFn(item) || '').toLowerCase().includes(q);
    })
    .slice()
    .sort((a, b) => {
      const ra = rank(a);
      const rb = rank(b);
      if (ra !== rb) return ra - rb;
      return String(labelFn(a) || '').localeCompare(String(labelFn(b) || ''));
    });
}

/**
 * Salesforce Lightning Design System (SLDS) Typeahead / Lookup Combobox.
 * Filters and relevance-sorts the dropdown list live as the user types.
 */
export function SearchableCombobox({
  items = [],
  search = '',
  onSearchChange,
  onSelect,
  onClear,
  selectedKey = '',
  getKey = (item) => (typeof item === 'string' ? item : item?._id || item?.id || item?.value),
  getLabel = (item) => (typeof item === 'string' ? item : item?.label || item?.name || ''),
  getSearchText,
  renderItem,
  badgeIcon = null,
  showSearchIcon = false,
  placeholder = 'Type to search...',
  emptyText,
  loading = false,
  loadingText = 'Loading...',
  clearOnSelect = false,
  closeOnSelect = true,
  inputClassName = '',
  dropdownClassName = '',
  zIndexClass = 'z-50',
}) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef(null);

  useEffect(() => {
    function handleClickOutside(e) {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const filteredItems = useMemo(
    () => filterAndSortOptions(items, search, getLabel, getSearchText),
    [items, search, getLabel, getSearchText]
  );

  useEffect(() => {
    setActiveIndex(-1);
  }, [search, open]);

  const handlePick = (item) => {
    onSelect?.(item);
    if (clearOnSelect) {
      onSearchChange?.('');
    } else {
      onSearchChange?.(getLabel(item));
    }
    if (closeOnSelect) {
      setOpen(false);
    }
  };

  const handleKeyDown = (e) => {
    if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      setOpen(true);
      return;
    }
    if (!open) return;
    if (e.key === 'Escape') {
      setOpen(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (filteredItems.length ? (prev + 1) % filteredItems.length : -1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) =>
        filteredItems.length ? (prev <= 0 ? filteredItems.length - 1 : prev - 1) : -1
      );
    } else if (e.key === 'Enter' && activeIndex >= 0 && filteredItems[activeIndex]) {
      e.preventDefault();
      handlePick(filteredItems[activeIndex]);
    }
  };

  const hasLeftBadge = Boolean(badgeIcon);
  const leftPadding = hasLeftBadge ? 'pl-9' : showSearchIcon ? 'pl-8' : 'pl-3';

  return (
    <div ref={containerRef} className="relative w-full">
      <div className="relative flex items-center">
        {hasLeftBadge && (
          <div className="pointer-events-none absolute left-2.5 flex h-5 w-5 items-center justify-center rounded-xs bg-[#0176d3] text-white">
            {badgeIcon}
          </div>
        )}
        {!hasLeftBadge && showSearchIcon && (
          <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-slate-400" />
        )}
        <input
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          placeholder={placeholder}
          value={search}
          onFocus={() => setOpen(true)}
          onKeyDown={handleKeyDown}
          onChange={(e) => {
            onSearchChange?.(e.target.value);
            setOpen(true);
          }}
          className={`h-9 w-full rounded border border-slate-300 bg-white ${leftPadding} pr-14 text-xs text-slate-800 placeholder:text-slate-400 focus:border-[#0176d3] focus:ring-1 focus:ring-[#0176d3] focus:outline-none ${inputClassName}`}
        />
        <div className="absolute right-1 flex items-center">
          {search && (
            <button
              type="button"
              onClick={() => {
                onClear?.();
                onSearchChange?.('');
                setOpen(true);
              }}
              className="rounded p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
              title="Clear search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setOpen((prev) => !prev)}
            className="rounded p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
            title="Toggle dropdown"
          >
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
        </div>
      </div>

      {open && (
        <div
          role="listbox"
          className={`absolute left-0 right-0 top-full mt-1 max-h-52 overflow-y-auto rounded-md border border-slate-200 bg-white shadow-xl ${zIndexClass} divide-y divide-slate-100 ${dropdownClassName}`}
        >
          {loading ? (
            <div className="flex items-center justify-center p-3 text-xs text-slate-500 gap-2">
              <Loader2 className="h-4 w-4 animate-spin text-[#0176d3]" />
              <span>{loadingText}</span>
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="p-3 text-center text-xs text-slate-400 italic">
              {emptyText || (search ? `No matches found for "${search}"` : 'No options available')}
            </div>
          ) : (
            filteredItems.map((item, idx) => {
              const key = getKey(item);
              const isSelected = Boolean(selectedKey) && String(selectedKey) === String(key);
              const isActive = idx === activeIndex;
              return (
                <div
                  key={key || idx}
                  role="option"
                  aria-selected={isSelected}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handlePick(item)}
                  className={`cursor-pointer text-left transition-colors ${
                    isSelected
                      ? 'bg-blue-50/90 font-medium text-[#0176d3]'
                      : isActive
                        ? 'bg-blue-50'
                        : 'hover:bg-blue-50'
                  }`}
                >
                  {renderItem ? (
                    renderItem(item, { isSelected, isActive })
                  ) : (
                    <div className="px-3 py-2 text-xs text-slate-800">{getLabel(item)}</div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
