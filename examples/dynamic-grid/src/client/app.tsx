/**
 * The workshop shell: menu, permissions (`canOpen`), typed hand pages (`TodayPage`),
 * and URL routes all come from `metaobjects/meta.workshop.yaml` through the generated
 * `ScreensApp` (`src/generated/screens.routes.tsx`).
 *
 * Derived list/record/form views render through `<MetaGrid>` and `<MetaForm>` so editing
 * `meta.workshop.yaml` while the dev server runs still updates columns, fields and
 * dynamically added entities without regenerating.
 */
import { useCallback, useEffect, useMemo, useState, type ReactElement, type ReactNode } from "react";
import {
  browserAddress,
  joinBaseUrl,
  type AddressAdapter,
  type EntityFetcher,
  type RecordKey,
  type ResolvedPlace,
  type UiMenuItem,
} from "@metaobjectsdev/runtime-web";
import { EntityFetcherProvider, useEntityPathFetcher } from "@metaobjectsdev/tanstack";
import {
  PLACES,
  ScreensApp,
  type DerivedScreenContext,
  type RoutePlace,
} from "../generated/screens.routes";
import { describeError, jsonFetcher, loadClientModel, servedRevision, type Row } from "./api";
import { ModelProvider, useModel } from "./context";
import { displayValue } from "./format";
import { MetaForm } from "./meta-form";
import { MetaGrid } from "./meta-grid";
import type { ClientModel, EntityModel } from "./model";
import { buildWorkshopScreens, type DemoRole } from "./screens";

export interface AppProps {
  /** Transport. The default is `fetch`. */
  readonly fetcher?: EntityFetcher;
  /** Where the API is mounted. */
  readonly baseUrl?: string;
  /** How often to ask whether the model changed, in milliseconds. 0 turns it off. */
  readonly pollMs?: number;
  /** Initial demo persona (`"manager"` sees everything; `"parts"` sees Parts & Technicians read-only). */
  readonly role?: DemoRole;
  /** Router-free address adapter. Defaults to `browserAddress()`. */
  readonly address?: AddressAdapter;
}

const GENERATED_OBJECTS: ReadonlySet<string> = new Set(
  Object.values(PLACES)
    .map((p) => p.object)
    .filter((o): o is string => o !== null),
);

function initialRole(propRole: DemoRole | undefined): DemoRole {
  if (propRole !== undefined) return propRole;
  if (typeof window !== "undefined") {
    const param = new URLSearchParams(window.location.search).get("role");
    if (param === "parts") return "parts";
  }
  return "manager";
}

function recordKeyPrimitive(key: RecordKey | undefined): string | number | undefined {
  if (key === undefined) return undefined;
  if (typeof key === "object") {
    const first = Object.values(key)[0];
    return first;
  }
  return key;
}

/** Single-record screen rendered through `<ui.Record>` with free arrows to Edit, Delete, and related lists. */
function DynamicRecordView(props: {
  readonly entity: EntityModel;
  readonly recordKey: RecordKey | undefined;
  readonly ctx: DerivedScreenContext;
  readonly refresh: number;
  readonly onMutated: () => void;
}): ReactElement {
  const { entity, recordKey, ctx, refresh, onMutated } = props;
  const fetcher = useEntityPathFetcher();
  const model = useModel();
  const id = recordKeyPrimitive(recordKey);
  const [row, setRow] = useState<Row | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (id === undefined) {
      setRow(null);
      setLoading(false);
      setError("Missing record key.");
      return;
    }
    let active = true;
    setLoading(true);
    fetcher<Row>(`${entity.path}/${encodeURIComponent(String(id))}`).then(
      (data) => {
        if (!active) return;
        setRow(data);
        setError(undefined);
        setLoading(false);
      },
      (err: unknown) => {
        if (!active) return;
        setRow(null);
        setError(describeError(err));
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, [fetcher, entity.path, id, refresh]);

  if (loading) return <ctx.ui.Notice tone="info" message="Loading…" />;
  if (error !== undefined || row === null) {
    return <ctx.ui.Notice tone="warning" title="Not found" message={error ?? "Record not found."} />;
  }

  const updatePlace = `${entity.name}.update` as RoutePlace;
  const listPlace = `${entity.name}.list` as RoutePlace;
  const allowUpdate = ctx.canOpen(updatePlace);
  const allowDelete = ctx.canDelete(entity.name);

  const handleDelete = (): void => {
    if (id === undefined) return;
    setDeleting(true);
    fetcher(`${entity.path}/${encodeURIComponent(String(id))}`, { method: "DELETE" }).then(
      () => {
        setDeleting(false);
        onMutated();
        ctx.open(listPlace, undefined, undefined, { replace: true });
      },
      (err: unknown) => {
        setDeleting(false);
        setError(describeError(err));
      },
    );
  };

  const fields = entity.fields.map((field) => ({
    key: field.name,
    label: field.label,
    value: displayValue(field, row[field.name]),
  }));

  const actions =
    allowUpdate || allowDelete ? (
      <>
        {allowUpdate && (
          <ctx.ui.Button type="button" variant="primary" onClick={() => ctx.open(updatePlace, recordKey)}>
            Edit {entity.label}
          </ctx.ui.Button>
        )}
        {allowDelete && (
          <ctx.ui.Action
            name="delete"
            label="Delete"
            variant="danger"
            confirm={`Delete this ${entity.label.toLowerCase()}?`}
            pending={deleting}
            onRun={handleDelete}
          />
        )}
      </>
    ) : undefined;

  return (
    <div className="mo-record-stack">
      <ctx.ui.Record entity={entity.name} title={`${entity.label} #${String(id)}`} fields={fields} actions={actions} />
      {id !== undefined &&
        entity.related.map((related) => {
          const owner = { [related.via]: id };
          const relCreatePlace = `${related.entity}.create` as RoutePlace;
          const relViewPlace = `${related.entity}.view` as RoutePlace;
          const target = model.entity(related.entity);
          return (
            <section key={related.name} className="mo-related">
              <header>
                <h3>{related.label}</h3>
                {ctx.canOpen(relCreatePlace) && (
                  <button type="button" onClick={() => ctx.open(relCreatePlace, undefined, owner)}>
                    Add
                  </button>
                )}
              </header>
              <MetaGrid
                entity={related.entity}
                where={owner}
                refresh={refresh}
                onOpen={(childRow) => {
                  if (target !== undefined) {
                    const childKey = childRow[target.keyField];
                    if (childKey !== undefined && childKey !== null) {
                      ctx.open(relViewPlace, String(childKey));
                    }
                  }
                }}
              />
            </section>
          );
        })}
    </div>
  );
}

/** Fallback shell used only when a test replaces the entire model with unrelated entities at runtime. */
function DynamicOnlyWorkspace({ model }: { readonly model: ClientModel }): ReactNode {
  const [view, setView] = useState<{ readonly entity: string; readonly form?: { readonly id?: string | number; readonly initial?: Row } } | undefined>(undefined);
  const [written, setWritten] = useState(0);
  const entity: EntityModel | undefined = (view === undefined ? undefined : model.entity(view.entity)) ?? model.entities[0];
  if (entity === undefined) return <p>The model serves no entities.</p>;
  const form = view?.entity === entity.name ? view.form : undefined;
  const wrote = (): void => setWritten((n) => n + 1);

  return (
    <div className="mo-workspace">
      <nav aria-label="Entities">
        {model.entities.map((e) => (
          <button key={e.name} type="button" aria-current={e.name === entity.name ? "page" : undefined} onClick={() => setView({ entity: e.name })}>
            {e.label}
          </button>
        ))}
      </nav>
      <main>
        <header>
          <h1>{entity.label}</h1>
          <button type="button" onClick={() => setView({ entity: entity.name, form: {} })}>
            New {entity.label}
          </button>
        </header>
        <MetaGrid entity={entity.name} refresh={written} onOpen={(row) => setView({ entity: entity.name, form: { id: String(row[entity.keyField]) } })} />
      </main>
      {form !== undefined && (
        <aside>
          <MetaForm
            entity={entity.name}
            {...(form.id !== undefined ? { id: form.id } : {})}
            {...(form.initial !== undefined ? { initial: form.initial } : {})}
            onSaved={wrote}
            onDeleted={() => {
              wrote();
              setView({ entity: entity.name });
            }}
            onCancel={() => setView({ entity: entity.name })}
          />
        </aside>
      )}
    </div>
  );
}

function WorkshopShell(props: {
  readonly model: ClientModel;
  readonly fetcher: EntityFetcher;
  readonly baseUrl: string;
  readonly initialRole: DemoRole;
  readonly address: AddressAdapter;
}): ReactElement {
  const { model, fetcher, baseUrl, address } = props;
  const [role, setRole] = useState<DemoRole>(props.initialRole);
  const [written, setWritten] = useState(0);
  const [runtimeOverlay, setRuntimeOverlay] = useState<{ readonly entity: string; readonly form?: { readonly id?: string | number } } | null>(null);
  const wrote = useCallback((): void => setWritten((n) => n + 1), []);

  const screens = useMemo(
    () => buildWorkshopScreens({ fetcher, baseUrl, role, address }),
    [fetcher, baseUrl, role, address],
  );

  // Any entity added to `meta.workshop.yaml` by a live reload that is not yet in the generated places.
  const liveExtraEntities = useMemo(
    () => model.entities.filter((e) => !GENERATED_OBJECTS.has(e.name)),
    [model.entities],
  );

  const extraMenuItems = useMemo<readonly UiMenuItem<string>[]>(
    () =>
      liveExtraEntities.map((e) => ({
        place: `${e.name}.list`,
        label: e.label,
        href: `/${e.name.toLowerCase()}s`,
        active: runtimeOverlay?.entity === e.name,
      })),
    [liveExtraEntities, runtimeOverlay],
  );

  // When a live reload adds an entity and the user opens it from the menu, draw it with MetaGrid/MetaForm.
  useEffect(() => {
    const syncOverlay = (addr: string): void => {
      const seg = (addr.split("?")[0] ?? "").replace(/^\//, "").split("/")[0] ?? "";
      const match = liveExtraEntities.find((e) => `${e.name.toLowerCase()}s` === seg);
      setRuntimeOverlay((prev) => (match ? (prev?.entity === match.name ? prev : { entity: match.name }) : null));
    };
    syncOverlay(address.current());
    return address.subscribe?.(syncOverlay);
  }, [address, liveExtraEntities]);

  const renderDerived = useCallback(
    (resolved: ResolvedPlace<RoutePlace>, ctx: DerivedScreenContext): ReactNode => {
      const meta = PLACES[resolved.place];
      const entityName = meta.object;
      const entity = entityName !== null ? model.entity(entityName) : undefined;
      if (entity === undefined) {
        return <ctx.ui.Notice tone="warning" title="Not found" message={`Unknown entity for ${resolved.place}.`} />;
      }
      const listPlace = `${entity.name}.list` as RoutePlace;
      const viewPlace = `${entity.name}.view` as RoutePlace;
      const createPlace = `${entity.name}.create` as RoutePlace;

      if (meta.kind === "list") {
        const allowCreate = ctx.canOpen(createPlace);
        return (
          <ctx.ui.Page
            title={ctx.words(meta.wordKey)}
            actions={
              allowCreate ? (
                <ctx.ui.Button type="button" variant="primary" onClick={() => ctx.open(createPlace)}>
                  New {entity.label}
                </ctx.ui.Button>
              ) : undefined
            }
          >
            <MetaGrid
              entity={entity.name}
              refresh={written}
              onOpen={(row) => {
                const k = row[entity.keyField];
                if (k !== undefined && k !== null) ctx.open(viewPlace, String(k));
              }}
            />
          </ctx.ui.Page>
        );
      }

      if (meta.kind === "view") {
        return (
          <DynamicRecordView
            entity={entity}
            recordKey={resolved.key}
            ctx={ctx}
            refresh={written}
            onMutated={wrote}
          />
        );
      }

      if (meta.kind === "create") {
        return (
          <ctx.ui.Page title={ctx.words(meta.wordKey)}>
            <MetaForm
              entity={entity.name}
              {...(resolved.values !== undefined ? { initial: resolved.values as Row } : {})}
              onSaved={(row) => {
                wrote();
                const k = row[entity.keyField];
                if (k !== undefined && k !== null) ctx.open(viewPlace, String(k), undefined, { replace: true });
                else ctx.open(listPlace, undefined, undefined, { replace: true });
              }}
              onCancel={() => ctx.open(listPlace)}
            />
          </ctx.ui.Page>
        );
      }

      if (meta.kind === "update") {
        const keyVal = recordKeyPrimitive(resolved.key);
        return (
          <ctx.ui.Page title={ctx.words(meta.wordKey)}>
            <MetaForm
              entity={entity.name}
              {...(keyVal !== undefined ? { id: keyVal } : {})}
              onSaved={() => {
                wrote();
                if (resolved.key !== undefined) ctx.open(viewPlace, resolved.key, undefined, { replace: true });
                else ctx.open(listPlace, undefined, undefined, { replace: true });
              }}
              onDeleted={() => {
                wrote();
                ctx.open(listPlace, undefined, undefined, { replace: true });
              }}
              onCancel={() => {
                if (resolved.key !== undefined) ctx.open(viewPlace, resolved.key);
                else ctx.open(listPlace);
              }}
            />
          </ctx.ui.Page>
        );
      }

      return <ctx.ui.Notice tone="warning" title="Not found" message={`Unsupported screen kind for ${resolved.place}.`} />;
    },
    [model, written, wrote],
  );

  const headerActions = (
    <div className="mo-role-bar" role="group" aria-label="Demo access role">
      <span className="mo-role-label">Signed in as:</span>
      <button
        type="button"
        className={role === "manager" ? "mo-role-btn mo-role-btn-active" : "mo-role-btn"}
        aria-pressed={role === "manager"}
        onClick={() => setRole("manager")}
      >
        Manager (all)
      </button>
      <button
        type="button"
        className={role === "parts" ? "mo-role-btn mo-role-btn-active" : "mo-role-btn"}
        aria-pressed={role === "parts"}
        onClick={() => setRole("parts")}
      >
        Parts clerk (limited)
      </button>
    </div>
  );

  if (runtimeOverlay !== null) {
    const liveEntity = model.entity(runtimeOverlay.entity);
    if (liveEntity !== undefined) {
      return (
        <div className="mo-live-overlay">
          <ScreensApp
            screens={screens}
            frame="workshop"
            title="Workshop"
            headerActions={headerActions}
            renderDerived={renderDerived}
            extraMenuItems={extraMenuItems}
          />
          <section className="mo-live-panel" aria-label={`${liveEntity.label} live panel`}>
            <header>
              <h2>{liveEntity.label}</h2>
              <div>
                <button type="button" onClick={() => setRuntimeOverlay({ entity: liveEntity.name, form: {} })}>
                  New {liveEntity.label}
                </button>{" "}
                <button type="button" onClick={() => { setRuntimeOverlay(null); address.push("/work_orders"); }}>
                  Back
                </button>
              </div>
            </header>
            <MetaGrid
              entity={liveEntity.name}
              refresh={written}
              onOpen={(row) => setRuntimeOverlay({ entity: liveEntity.name, form: { id: String(row[liveEntity.keyField]) } })}
            />
            {runtimeOverlay.form !== undefined && (
              <aside>
                <MetaForm
                  entity={liveEntity.name}
                  {...(runtimeOverlay.form.id !== undefined ? { id: runtimeOverlay.form.id } : {})}
                  onSaved={() => { wrote(); setRuntimeOverlay({ entity: liveEntity.name }); }}
                  onDeleted={() => { wrote(); setRuntimeOverlay({ entity: liveEntity.name }); }}
                  onCancel={() => setRuntimeOverlay({ entity: liveEntity.name })}
                />
              </aside>
            )}
          </section>
        </div>
      );
    }
  }

  return (
    <ScreensApp
      screens={screens}
      frame="workshop"
      title="Workshop"
      headerActions={headerActions}
      renderDerived={renderDerived}
      extraMenuItems={extraMenuItems}
    />
  );
}

export function App({ fetcher = jsonFetcher, baseUrl = "", pollMs = 1500, role, address }: AppProps): ReactNode {
  const [model, setModel] = useState<ClientModel | undefined>(undefined);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const resolvedAddress = useMemo<AddressAdapter>(() => address ?? browserAddress(), [address]);
  const api = useMemo<EntityFetcher>(() => (path, init) => fetcher(joinBaseUrl(baseUrl, path), init), [fetcher, baseUrl]);

  const load = useCallback(async (): Promise<void> => {
    try {
      setModel(await loadClientModel(api));
      setFailure(undefined);
    } catch (err) {
      setFailure(describeError(err));
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const revision = model?.revision;
  useEffect(() => {
    if (pollMs <= 0 || revision === undefined) return;
    const timer = setInterval(() => {
      servedRevision(api).then(
        (served) => {
          if (served !== revision) void load();
        },
        () => undefined,
      );
    }, pollMs);
    return () => clearInterval(timer);
  }, [api, load, pollMs, revision]);

  if (model === undefined) return <p role={failure === undefined ? "status" : "alert"}>{failure ?? "Loading the model…"}</p>;

  // If a test replaces the entire model with unrelated entities (not `demo::workshop`), fall back to the pure dynamic shell.
  const matchesWorkshop = model.entities.some((e) => GENERATED_OBJECTS.has(e.name));

  return (
    <EntityFetcherProvider fetcher={fetcher} baseUrl={baseUrl}>
      <ModelProvider model={model}>
        {failure !== undefined && <p role="alert">{failure}</p>}
        {matchesWorkshop ? (
          <WorkshopShell
            model={model}
            fetcher={fetcher}
            baseUrl={baseUrl}
            initialRole={initialRole(role)}
            address={resolvedAddress}
          />
        ) : (
          <DynamicOnlyWorkspace model={model} />
        )}
        <footer>
          Model revision {model.revision}. {model.entities.length} entities, menu and routes from <code>meta.workshop.yaml</code>, data from <code>{joinBaseUrl(baseUrl, "/_meta")}</code>.
        </footer>
      </ModelProvider>
    </EntityFetcherProvider>
  );
}
