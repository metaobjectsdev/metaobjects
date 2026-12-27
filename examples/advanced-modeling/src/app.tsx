// The app: the purchase desk, one purchase, and its form, each a generated part. The address says
// which one is shown (`src/screens.tsx` writes it), and nothing here names an action: the buttons,
// their questions, forms and refusals come from the model.

import { useSyncExternalStore, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { PurchaseList } from "./generated/Purchase.columns";
import { PurchaseForm } from "./generated/Purchase.form";
import { PurchaseRecord } from "./generated/Purchase.record";
import { screens } from "./screens";

function onAddress(changed: () => void): () => void {
  window.addEventListener("hashchange", changed);
  return () => window.removeEventListener("hashchange", changed);
}

function Page(): ReactElement {
  const address = useSyncExternalStore(onAddress, () => window.location.hash);
  const [place, key] = address.replace(/^#\//, "").split("/");
  const id = key === undefined ? undefined : decodeURIComponent(key);
  const toRecord = (saved: { id?: string | undefined }): void => screens.open?.("Purchase.view", saved.id);
  switch (place) {
    case "Purchase.view": return <PurchaseRecord key={id} id={id} />;
    case "Purchase.create": return <PurchaseForm mode="create" onDone={toRecord} />;
    case "Purchase.update": return <PurchaseForm mode="update" id={id} onDone={toRecord} />;
    default: return <PurchaseList />;
  }
}

createRoot(document.getElementById("app")!).render(
  <>
    <nav><a href="#/Purchase.list">Purchases</a></nav>
    <main><Page /></main>
  </>,
);
