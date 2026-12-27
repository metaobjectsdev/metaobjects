/**
 * Hand-written `today` overview page, bound in `screens.tsx`.
 *
 * Uses the generated, model-typed `useOpen("today")` hook: the compiler allows ONLY
 * the targets declared under `place: { name: today, opens: [WorkOrder.list, WorkOrder.create, Customer.list] }`.
 */
import { useEffect, useState, type ReactElement } from "react";
import { useScreens } from "@metaobjectsdev/react";
import { useEntityPathFetcher } from "@metaobjectsdev/tanstack";
import { canOpen, useOpen, type ScreensModel } from "../generated/screens.routes";
import { WorkOrderPriorityEnum, WorkOrderStatusEnum, type WorkOrder } from "../generated/WorkOrder";

interface SummaryCounts {
  readonly workOrders: readonly WorkOrder[];
  readonly customerCount: number;
}

export function TodayPage(): ReactElement {
  const open = useOpen("today");
  const screens = useScreens<ScreensModel>();
  const fetcher = useEntityPathFetcher();
  const [summary, setSummary] = useState<SummaryCounts | null>(null);
  const [error, setError] = useState<string | undefined>(undefined);

  const allowWorkOrders = canOpen("WorkOrder.list", screens.can);
  const allowCreateWorkOrder = canOpen("WorkOrder.create", screens.can);
  const allowCustomers = canOpen("Customer.list", screens.can);

  useEffect(() => {
    let active = true;
    Promise.all([
      allowWorkOrders ? fetcher<WorkOrder[]>("/work_orders?limit=20") : Promise.resolve<WorkOrder[]>([]),
      allowCustomers
        ? fetcher<{ rows?: unknown[]; total?: number } | unknown[]>("/customers?withCount=1&limit=1")
        : Promise.resolve<{ rows?: unknown[]; total?: number }>({ total: 0 }),
    ]).then(
      ([orders, cust]) => {
        if (!active) return;
        const customerCount = Array.isArray(cust) ? cust.length : (cust.total ?? cust.rows?.length ?? 0);
        setSummary({ workOrders: orders, customerCount });
        setError(undefined);
      },
      (err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      active = false;
    };
  }, [fetcher, allowWorkOrders, allowCustomers]);

  const activeOrders = summary?.workOrders.filter((w) => w.status !== WorkOrderStatusEnum.enum.done) ?? [];
  const urgentOrders = activeOrders.filter((w) => w.priority === WorkOrderPriorityEnum.enum.urgent);

  return (
    <section className="mo-today">
      <header className="mo-today-header">
        <div>
          <h1>Today</h1>
          <p className="mo-today-sub">Workshop overview — menu and moves come from <code>meta.workshop.yaml</code>.</p>
        </div>
        {allowCreateWorkOrder && (
          <button type="button" className="mo-btn-primary" onClick={() => open("WorkOrder.create")}>
            New Work Order
          </button>
        )}
      </header>

      {error !== undefined && <p role="alert">{error}</p>}

      <div className="mo-today-cards">
        {allowWorkOrders && (
          <article className="mo-card">
            <span className="mo-card-label">Active work orders</span>
            <strong className="mo-card-value">{summary === null ? "…" : activeOrders.length}</strong>
            <a
              className="mo-card-link"
              href={open.href("WorkOrder.list")}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                open("WorkOrder.list");
              }}
            >
              Open Work Orders →
            </a>
          </article>
        )}

        {allowWorkOrders && (
          <article className="mo-card">
            <span className="mo-card-label">Urgent jobs</span>
            <strong className="mo-card-value">{summary === null ? "…" : urgentOrders.length}</strong>
            <a
              className="mo-card-link"
              href={open.href("WorkOrder.list")}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                open("WorkOrder.list");
              }}
            >
              Review queue →
            </a>
          </article>
        )}

        {allowCustomers && (
          <article className="mo-card">
            <span className="mo-card-label">Customers</span>
            <strong className="mo-card-value">{summary === null ? "…" : summary.customerCount}</strong>
            <a
              className="mo-card-link"
              href={open.href("Customer.list")}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                open("Customer.list");
              }}
            >
              Open Customers →
            </a>
          </article>
        )}
      </div>
    </section>
  );
}
