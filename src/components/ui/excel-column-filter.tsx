import { useMemo, useState } from "react";
import { Filter } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export interface ExcelFilterOption {
  value: string;
  label?: string;
  count: number;
}

/**
 * Excel AutoFilter-style multi-select popover filter.
 * Convention: `selected.length === 0` means "All values shown" (no filter applied).
 */
export function ExcelColumnFilter({
  label,
  options,
  selected,
  onChange,
}: {
  label: string;
  options: ExcelFilterOption[];
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<string[]>(selected);

  const isActive = selected.length > 0;

  const visibleOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => (o.label ?? o.value).toLowerCase().includes(q));
  }, [options, query]);

  const draftSet = useMemo(() => new Set(draft), [draft]);
  const allChecked = draft.length === 0;
  const visibleAllSelected =
    allChecked || (visibleOptions.length > 0 && visibleOptions.every((o) => draftSet.has(o.value)));

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen);
    if (nextOpen) {
      setDraft(selected);
      setQuery("");
    }
  }

  function toggleValue(val: string) {
    // If currently "All" (empty), unchecking a value switches to explicit selection of all OTHER options
    if (draft.length === 0) {
      setDraft(options.map((o) => o.value).filter((v) => v !== val));
      return;
    }
    if (draftSet.has(val)) {
      const next = draft.filter((v) => v !== val);
      setDraft(next);
    } else {
      const next = [...draft, val];
      setDraft(next.length >= options.length ? [] : next);
    }
  }

  function toggleSelectAll() {
    if (query.trim()) {
      const visibleValues = visibleOptions.map((o) => o.value);
      if (visibleAllSelected) {
        // Uncheck only visible options
        const base = draft.length === 0 ? options.map((o) => o.value) : draft;
        setDraft(base.filter((v) => !visibleValues.includes(v)));
      } else {
        const merged = Array.from(new Set([...(draft.length === 0 ? [] : draft), ...visibleValues]));
        setDraft(merged.length >= options.length ? [] : merged);
      }
      return;
    }
    setDraft(allChecked ? ["__NONE__"] : []);
  }

  function applyFilter() {
    onChange(draft.length === 1 && draft[0] === "__NONE__" ? ["__NONE__"] : draft);
    setOpen(false);
  }

  function clearFilter() {
    setDraft([]);
    onChange([]);
    setOpen(false);
  }

  const realSelectedCount = selected.filter((v) => v !== "__NONE__").length;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant={isActive ? "secondary" : "ghost"}
          size="sm"
          title={`تصفية ${label}`}
          className={`h-6 gap-1 px-1.5 text-[10px] font-medium whitespace-nowrap ${
            isActive
              ? "border border-primary/50 bg-primary/10 text-primary hover:bg-primary/15"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          <Filter className="h-3 w-3 shrink-0" />
          {isActive && <span>{realSelectedCount}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent dir="rtl" align="start" className="w-64 p-2.5 space-y-2 text-xs">
        <div className="font-semibold text-[11px] flex items-center justify-between">
          <span>تصفية: {label}</span>
          {isActive && (
            <button
              type="button"
              onClick={clearFilter}
              className="text-[10px] text-primary hover:underline"
            >
              مسح الفلتر
            </button>
          )}
        </div>

        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="ابحث داخل القيم..."
          className="h-7 text-[11px]"
        />

        <div className="max-h-52 overflow-y-auto rounded border border-border divide-y divide-border/50">
          {options.length > 0 && (
            <label className="flex cursor-pointer items-center justify-between gap-2 px-2 py-1.5 bg-muted/30 hover:bg-muted/50">
              <span className="flex items-center gap-2 font-medium text-[11px]">
                <Checkbox checked={visibleAllSelected} onCheckedChange={toggleSelectAll} />
                <span>(تحديد الكل)</span>
              </span>
              <span className="text-[10px] text-muted-foreground">{visibleOptions.length}</span>
            </label>
          )}

          {visibleOptions.length === 0 ? (
            <div className="p-3 text-center text-[11px] text-muted-foreground">لا توجد قيم مطابقة</div>
          ) : (
            visibleOptions.map((opt) => {
              const checked = draft.length === 0 || draftSet.has(opt.value);
              return (
                <label
                  key={opt.value}
                  className="flex cursor-pointer items-center justify-between gap-2 px-2 py-1.5 hover:bg-muted/30"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Checkbox checked={checked} onCheckedChange={() => toggleValue(opt.value)} />
                    <span className="truncate text-[11px]" title={opt.label ?? opt.value}>
                      {opt.label ?? opt.value}
                    </span>
                  </span>
                  <span className="shrink-0 text-[10px] text-muted-foreground">({opt.count})</span>
                </label>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <Button type="button" variant="outline" size="sm" className="h-7 flex-1 text-[11px]" onClick={clearFilter}>
            إلغاء الفلتر
          </Button>
          <Button type="button" size="sm" className="h-7 flex-1 text-[11px]" onClick={applyFilter}>
            تطبيق
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
