// Shared screens file for examples/advanced-modeling.
//
// Defines ONE drawing (`StatusBadge`) for the app-owned `view.badge`, typed against the
// generated `ScreensModel`. Generated lists (`Purchase.columns.tsx`), forms
// (`Purchase.form.tsx`) and records (`Purchase.record.tsx`) all read `screens.draw`.

import type { ReactNode } from "react";
import { defineScreens, type EntityFetcher } from "@metaobjectsdev/runtime-web";
import type { ScreensModel } from "./generated/screens-model";

const fetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
  const res = await fetch(path, init);
  if (!res.ok) throw new Error(res.statusText);
  return res.json() as Promise<T>;
};

/** One app-wide drawing for `view.badge`, used on list, form and record screens. */
export function StatusBadge(value: unknown): ReactNode {
  const text = value == null ? "" : String(value);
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
});
