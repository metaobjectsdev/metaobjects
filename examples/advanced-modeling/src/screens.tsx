// Shared screens file for examples/advanced-modeling.
//
// Defines ONE drawing (`StatusBadge`) for the app-owned `view.badge`, plus form draft
// persistence, unsaved-change warnings, and wording overrides, typed against the
// generated `ScreensModel`. Generated lists (`Purchase.columns.tsx`), forms
// (`Purchase.form.tsx`, `RefundPurchaseInput.form.tsx`) and records
// (`Purchase.record.tsx`) all read `screens`.

import type { ReactNode } from "react";
import {
  addressState,
  defineScreens,
  sessionDraft,
  type DrawContext,
  type EntityFetcher,
  type ScreensConfig,
  type WordsTable,
} from "@metaobjectsdev/runtime-web";
import type { ScreenWordKey, ScreenWordRecords, ScreensModel } from "./generated/screens-model";

const PURCHASE_STATUSES = ["pending", "completed", "refunded"] as const;

const fetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(path, init);
  if (!res.ok) {
    const body = await res.json().catch(() => undefined);
    throw Object.assign(new Error(res.statusText), { status: res.status, body });
  }
  // A delete answers 204, with no body to read, and a CSV download answers text.
  const isJson = res.headers.get("content-type")?.includes("json") === true;
  return (res.status === 204 ? undefined : isJson ? await res.json() : await res.text()) as T;
};

/** One app-wide drawing for `view.badge`, used on list, form and record screens. */
export function StatusBadge(value: unknown, context?: DrawContext): ReactNode {
  const text = value == null ? "" : String(value);
  if (context?.onChange !== undefined && !context.readOnly) {
    return (
      <select
        className={`metaobjects-field-input catalog-badge catalog-badge-${text}`}
        data-badge={text}
        aria-label={context.label ?? "Status"}
        name={context.name}
        value={text}
        onChange={(e) => context.onChange!(e.target.value)}
        onBlur={context.onBlur}
      >
        <option value="">Select…</option>
        {PURCHASE_STATUSES.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    );
  }
  return (
    <span className={`catalog-badge catalog-badge-${text}`} data-badge={text}>
      {text}
    </span>
  );
}

function placeAddress(place: string, key?: unknown): string {
  return key === undefined ? `#/${place}` : `#/${place}/${encodeURIComponent(String(key))}`;
}

export const enWords: WordsTable<ScreenWordKey, ScreenWordRecords> = {
  "Purchase.update.stale_write": "Someone else updated this purchase. Your edits are still here — reload before saving.",
  "Purchase.refundPurchase.confirm": (p) => `Refund purchase ${p.id} (${p.status})?`,
  "Purchase.refundPurchase.done": (p) => `Purchase ${p.id} was refunded.`,
  "Purchase.promoNote.hint": (p) => `Required while status is ${p.status}.`,
  "Purchase.update.done": (p) => `Saved purchase ${p.id} (${p.status}).`,
  "Purchase.amountCents.label": "Amount",
  "Purchase.list.empty": "No purchases found.",
};

export const frWords: WordsTable<ScreenWordKey, ScreenWordRecords> = {
  "Purchase.update.stale_write": "Quelqu'un d'autre a modifié cet achat. Vos modifications sont conservées — rechargez avant d'enregistrer.",
  "Purchase.refundPurchase.confirm": (p) => `Rembourser l'achat ${p.id} (${p.status}) ?`,
  "Purchase.refundPurchase.done": (p) => `L'achat ${p.id} a été remboursé.`,
  "Purchase.promoNote.hint": (p) => `Obligatoire tant que le statut est ${p.status}.`,
  "Purchase.update.done": (p) => `Achat ${p.id} enregistré (${p.status}).`,
  "Purchase.amountCents.label": "Montant",
  "Purchase.list.empty": "Aucun achat trouvé.",
};

export const screens = defineScreens<ScreensModel>({
  fetcher,
  baseUrl: "/api",
  // Every link and button of a generated screen goes through here; a real app calls its router.
  open: Object.assign(
    (place: string, key?: unknown): void => { window.location.hash = placeAddress(place, key); },
    { href: placeAddress },
  ),
  draw: {
    badge: StatusBadge,
  },
  grid: {
    rowActions: "all",
    pageSizes: [10, 25, 100],
    state: addressState(),
  },
  form: {
    draft: sessionDraft(),
    warnUnsaved: true,
  },
  words: enWords,
});

/** Second language: the same shared screens file with a French words table. */
export const frScreens: ScreensConfig<ScreensModel> = {
  ...screens,
  words: frWords,
};
