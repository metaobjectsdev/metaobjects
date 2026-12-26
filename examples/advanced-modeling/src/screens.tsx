// Shared screens file for examples/advanced-modeling.
//
// Defines ONE drawing (`StatusBadge`) for the app-owned `view.badge`, plus form draft
// persistence, unsaved-change warnings, and wording overrides, typed against the
// generated `ScreensModel`. Generated lists (`Purchase.columns.tsx`), forms
// (`Purchase.form.tsx`, `RefundPurchaseInput.form.tsx`) and records
// (`Purchase.record.tsx`) all read `screens`.

import type { ReactNode } from "react";
import { defineScreens, sessionDraft, type DrawContext, type EntityFetcher } from "@metaobjectsdev/runtime-web";
import type { ScreensModel } from "./generated/screens-model";

const PURCHASE_STATUSES = ["pending", "completed", "refunded"] as const;

const fetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(path, init);
  if (!res.ok) {
    const body = await res.json().catch(() => undefined);
    throw Object.assign(new Error(res.statusText), { status: res.status, body });
  }
  return res.json() as Promise<T>;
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

export const screens = defineScreens<ScreensModel>({
  fetcher,
  baseUrl: "/api",
  draw: {
    badge: StatusBadge,
  },
  form: {
    draft: sessionDraft(),
    warnUnsaved: true,
  },
  words: {
    "Purchase.update.stale_write": "Someone else updated this purchase. Your edits are still here — reload before saving.",
    "Purchase.create.duplicate_purchase": "A purchase with this reference already exists.",
    "Purchase.promoNote.hint": "Required while status is pending.",
  },
});
