import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { estimationClient } from "@/lib/estimation-client";
import { useActiveProjectId } from "@/lib/active-project";
import { getAllBreakdownTemplates } from "@/lib/breakdown-library";
import { executeUnifiedSearch } from "@/lib/unified-search";
import { useLanguage } from "@/lib/i18n";

export function GlobalHeaderSearch({
  projects,
  onNavigate,
}: {
  projects: Array<{ id: string; name: string; code?: string | null; client_name?: string | null }>;
  onNavigate: (to: string, label: string) => void;
}) {
  const { t } = useLanguage();
  const activeProjectId = useActiveProjectId();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      } else if (e.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, []);

  const { data: activeSearchData } = useQuery({
    queryKey: ["global_search_scope", activeProjectId ?? "__all__"],
    enabled: Boolean(open && query.trim().length > 0),
    staleTime: 30_000,
    queryFn: async () => {
      const [boqRes, resRes, quoteRes, quoteItemsRes] = await Promise.all([
        activeProjectId
          ? estimationClient
              .from("boq_items")
              .select("id, project_id, item_no, description_ar, description_en, sheet_name")
              .eq("project_id", activeProjectId)
          : Promise.resolve({ data: [] as any[] }),
        activeProjectId
          ? estimationClient
              .from("resources")
              .select("id, project_id, code, name_ar, name_en, type")
              .eq("project_id", activeProjectId)
          : Promise.resolve({ data: [] as any[] }),
        estimationClient
          .from("supplier_quotes")
          .select("id, project_id, quote_no, supplier_name, work_type"),
        estimationClient
          .from("supplier_quote_items")
          .select("id, quote_id, specification, scope_tag, pricing_unit, unit_price")
          .limit(500),
      ]);
      const quotes = ((quoteRes.data as any[]) ?? []);
      const qMap = new Map(quotes.map((q: any) => [q.id, q]));
      const quoteItems = (((quoteItemsRes.data as any[]) ?? [])).map((it: any) => {
        const q = qMap.get(it.quote_id);
        return {
          id: it.id,
          quote_id: it.quote_id,
          project_id: q?.project_id ?? null,
          supplier_name: q?.supplier_name ?? null,
          quote_no: q?.quote_no ?? null,
          specification: it.specification,
          scope_tag: it.scope_tag ?? null,
          pricing_unit: it.pricing_unit ?? null,
          unit_price: it.unit_price != null ? Number(it.unit_price) : null,
        };
      });
      return {
        boqItems: (boqRes.data as any[]) ?? [],
        resources: (resRes.data as any[]) ?? [],
        quotes,
        quoteItems,
      };
    },
  });

  const results = useMemo(() => {
    if (!query.trim()) return [];
    const authorizedIds = new Set(projects.map((p) => p.id));
    return executeUnifiedSearch({
      query,
      authorizedProjectIds: authorizedIds,
      projects,
      boqItems: activeSearchData?.boqItems ?? [],
      resources: activeSearchData?.resources ?? [],
      quotes: activeSearchData?.quotes ?? [],
      quoteItems: activeSearchData?.quoteItems ?? [],
      templates: getAllBreakdownTemplates().map((tpl) => ({
        id: tpl.id,
        code: tpl.code,
        title_ar: tpl.title_ar,
        title_en: tpl.title_en,
        source_project_id: tpl.source_project_id ?? null,
      })),
      limit: 20,
    });
  }, [query, projects, activeSearchData]);

  return (
    <div ref={containerRef} className="relative flex-1">
      <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        ref={inputRef}
        value={query}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        placeholder={t("nav.searchPlaceholder", "ابحث في البنود، الموارد، المناقصات… (Ctrl+K)")}
        className="h-9 text-sm ps-9"
        aria-label={t("nav.searchPlaceholder", "ابحث في المنصة")}
      />
      {open && query.trim().length > 0 && (
        <div className="absolute start-0 end-0 top-10 z-50 max-h-80 overflow-y-auto rounded-md border border-border bg-popover p-1.5 shadow-lg">
          {results.length === 0 ? (
            <div className="p-3 text-center text-xs text-muted-foreground">
              لا توجد نتائج مطابقة ضمن المشاريع المصرح بها
            </div>
          ) : (
            results.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => {
                  setOpen(false);
                  onNavigate(r.route, r.title);
                }}
                className="flex w-full items-center justify-between gap-2 rounded px-2.5 py-2 text-start text-xs hover:bg-accent"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-foreground">{r.title}</div>
                  <div className="truncate text-[10px] text-muted-foreground">{r.subtitle}</div>
                </div>
                <Badge variant="outline" className="shrink-0 font-mono text-[10px]">
                  {r.code}
                </Badge>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
