import { useMemo } from "react";
import { useI18n } from "@/i18n";
import MultiSelect, { type MultiSelectOption } from "@/components/MultiSelect";
import { Btn } from "@/components/ui";
import { IconFilterList, IconX } from "@/components/icons";
import { emptyFilter, filterValueCount, distinctValues, type FilterSet } from "@/domain/filters";

// ---------------------------------------------------------------------------
// The three multi-select filters requested for Summary + Reports:
// الصنف (item) · الحجم (size) · العبوة (package).
// ---------------------------------------------------------------------------

export interface FilterBarProps {
  filter: FilterSet;
  onChange: (next: FilterSet) => void;
  itemOptions: MultiSelectOption[];
  sizeOptions: MultiSelectOption[];
  packageOptions: MultiSelectOption[];
}

/** Build the three option lists from data (items resolved to names). */
export function useFilterOptions(
  items: { id: string; name: string; code?: string }[],
  rows: { itemId: string; size?: string; packageType?: string }[],
): { itemOptions: MultiSelectOption[]; sizeOptions: MultiSelectOption[]; packageOptions: MultiSelectOption[] } {
  return useMemo(() => {
    const byId = new Map(items.map((i) => [i.id, i]));
    const itemIds = new Set(distinctValues(rows, (r) => r.itemId));
    for (const i of items) itemIds.add(i.id);
    const itemOptions = [...itemIds]
      .map((id) => {
        const it = byId.get(id);
        return { value: id, label: it ? `${it.name}${it.code ? ` (${it.code})` : ""}` : id };
      })
      .sort((a, b) => a.label.localeCompare(b.label, "ar"));
    const sizeOptions = distinctValues(rows, (r) => r.size).map((v) => ({ value: v, label: v }));
    const packageOptions = distinctValues(rows, (r) => r.packageType).map((v) => ({ value: v, label: v }));
    return { itemOptions, sizeOptions, packageOptions };
  }, [items, rows]);
}

export default function FilterBar({ filter, onChange, itemOptions, sizeOptions, packageOptions }: FilterBarProps) {
  const { t } = useI18n();
  const active = filterValueCount(filter);
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div className="flex items-center gap-1 text-xs font-semibold text-slate-500 dark:text-slate-400">
        <IconFilterList size={15} className={active > 0 ? "text-teal-500" : "text-slate-400"} />
        {t("filters")}
        {active > 0 && (
          <span className="rounded-full bg-teal-500/15 px-1.5 py-0.5 text-[10px] font-bold text-teal-700 dark:text-teal-300">
            {active}
          </span>
        )}
      </div>
      <div className="grid min-w-0 flex-1 grid-cols-1 gap-2 sm:grid-cols-3">
        <MultiSelect
          label={t("filter_item")}
          options={itemOptions}
          value={filter.items}
          onChange={(items) => onChange({ ...filter, items })}
          placeholder={t("filter_all")}
          clearLabel={t("filter_clear")}
        />
        <MultiSelect
          label={t("filter_size")}
          options={sizeOptions}
          value={filter.sizes}
          onChange={(sizes) => onChange({ ...filter, sizes })}
          placeholder={t("filter_all")}
          clearLabel={t("filter_clear")}
        />
        <MultiSelect
          label={t("filter_package")}
          options={packageOptions}
          value={filter.packages}
          onChange={(packages) => onChange({ ...filter, packages })}
          placeholder={t("filter_all")}
          clearLabel={t("filter_clear")}
        />
      </div>
      {active > 0 && (
        <Btn variant="soft" size="sm" icon={<IconX />} onClick={() => onChange(emptyFilter())}>
          {t("filter_clear")}
        </Btn>
      )}
    </div>
  );
}
