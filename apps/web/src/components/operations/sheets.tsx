import { useState, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { base, Grid, Modal, qty, useText, type SheetRow, type Batch, type Items, type Prices } from "./core";
import { money } from "./comparison";
import { Icon } from "./icons";
export type List = { title: string; number?: string; rows: SheetRow[]; branch?: boolean };
export function supplierLists(
  batches: Batch[],
  items: Items,
  prices: Prices,
  name: ReturnType<typeof useText>["name"]
) {
  const drafts = new Map<string, List>(),
    issued: List[] = [];
  for (const b of batches) {
    if (b.issuedAt) {
      for (const sheet of b.sheets)
        issued.push({ number: sheet.number, title: sheet.snapshot[0]?.supplier ?? "", rows: sheet.snapshot });
      continue;
    }
    for (const o of b.orders)
      for (const l of o.lines) {
        const a = b.state.allocation[l.id],
          i = items[l.itemId];
        if (!a) continue;
        for (const s of a.shares) {
          const offer = prices[i.id]?.find(x => x.id === s.supplierId);
          const list = drafts.get(s.supplierId) ?? { title: offer?.name ?? "—", rows: [] as SheetRow[] };
          list.rows.push({
            supplier: list.title,
            itemId: i.id,
            sku: i.sku,
            name: name(i),
            branch: name(o.branch),
            request: o.number,
            unit: name(base(i)),
            quantity: s.quantity,
            cost: offer?.[a.basis] ?? offer?.reference ?? null,
          });
          drafts.set(s.supplierId, list);
        }
      }
  }
  return [...drafts.values(), ...issued];
}
export const estimate = (list: List) =>
  list.rows.some(r => r.cost == null)
    ? null
    : list.rows.reduce((n, r) => n + Number(r.cost) * Number(r.quantity), 0);
function Contents({ list }: { list: List }) {
  const { t } = useText();
  const groups = new Map<string, SheetRow[]>();
  for (const x of list.rows) {
    const key = JSON.stringify([x.itemId, x.unit, x.cost]);
    groups.set(key, [...(groups.get(key) ?? []), x]);
  }
  return (
    <section>
      <h2>
        {list.title}{" "}
        <bdi>
          {list.number ??
            (list.branch ? t("احتياجات المطعم", "Requirements", "ضروریات") : t("مسودة", "Draft", "مسودہ"))}
        </bdi>
      </h2>
      <Grid
        h={[
          t("الصنف", "Item", "آئٹم"),
          t("الإجمالي", "Total", "کل"),
          t("الوحدة", "Unit", "اکائی"),
          ...(list.branch ? [] : [t("سعر الوحدة التقديري", "Est. price", "تخمینہ")]),
          t("الطلبات", "Requests", "درخواستیں"),
        ]}
        rows={[...groups.values()].map(a => [
          <>
            {a[0].name}
            <small>{a[0].sku}</small>
          </>,
          qty(a.reduce((n, r) => n + Number(r.quantity), 0)),
          a[0].unit,
          ...(list.branch ? [] : [money(a[0].cost === null ? null : +a[0].cost)]),
          a.map((r, index) => (
            <div key={index}>
              {!list.branch && r.branch} <bdi>{r.request}</bdi> × {r.quantity}
            </div>
          )),
        ])}
      />
      {!list.branch && (
        <h3>
          {t("الإجمالي التقديري", "Estimate", "تخمینہ")} · {money(estimate(list))} {t("ريال", "SAR", "ریال")}
        </h3>
      )}
    </section>
  );
}
export function usePrint() {
  const [lists, set] = useState<List[]>([]);
  function print(v: List[]) {
    flushSync(() => set(v));
    window.addEventListener("afterprint", () => set([]), { once: true });
    window.print();
  }
  return {
    print,
    portal: lists.length
      ? createPortal(
          <div id="rom-operations-print" className="rom-ops">
            {lists.map((list, i) => (
              <Contents key={i} list={list} />
            ))}
          </div>,
          document.body
        )
      : (null as ReactNode),
  };
}
export function Sheet({ list, close, print }: { list: List; close: () => void; print: (v: List[]) => void }) {
  const { t } = useText();
  return (
    <Modal
      title={
        list.branch
          ? t("احتياجات المطعم", "Restaurant needs", "ضروریات")
          : t("قائمة المورد", "Supplier list", "سپلائر فہرست")
      }
      wide
      close={close}
      foot={
        <>
          <button className="btn" onClick={close}>
            {t("رجوع", "Back", "واپس")}
          </button>
          <button className="btn main" onClick={() => print([list])}>
            <Icon name="print" />
            {t("طباعة", "Print", "پرنٹ")}
          </button>
        </>
      }
    >
      <Contents list={list} />
    </Modal>
  );
}
