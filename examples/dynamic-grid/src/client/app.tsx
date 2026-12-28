/**
 * The workshop shell: menu, permissions (`canOpen`), typed hand pages (`TodayPage`),
 * and URL routes come from `metaobjects/meta.workshop.yaml` through `ScreensApp`.
 *
 * Every list, record, and form screen renders through the packaged runtime components
 * (`<MetaList>`, `<MetaRecord>`, `<MetaForm>`, `<MetaModelProvider>`) directly from `/_meta`.
 */
import { useCallback, useEffect, useMemo, useState, type ReactElement, type ReactNode } from "react";
import {
  browserAddress,
  humanizeWord,
  joinBaseUrl,
  pkFieldsOf,
  recordsChanged,
  resolveObjectRef,
  strList,
  type AddressAdapter,
  type EntityFetcher,
  type MetaModelRead,
  type MetaRead,
  type RecordKey,
  type ResolvedPlace,
  type UiMenuItem,
} from "@metaobjectsdev/runtime-web";
import { MetaForm, MetaModelProvider, MetaRecord } from "@metaobjectsdev/react";
import { EntityFetcherProvider, MetaList } from "@metaobjectsdev/tanstack";
import {
  PLACES,
  ScreensApp,
  type DerivedScreenContext,
  type RoutePlace,
} from "../generated/screens.routes";
import { describeError, jsonFetcher, loadServedModel, servedRevision, type Row, type ServedModel } from "./api";
import { buildWorkshopScreens, type DemoRole } from "./screens";

export interface AppProps {
  readonly fetcher?: EntityFetcher;
  readonly baseUrl?: string;
  readonly pollMs?: number;
  readonly role?: DemoRole;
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
  return typeof key === "object" ? Object.values(key)[0] : key;
}

function labelOf(obj: MetaRead): string {
  const t = obj.attr("title");
  return typeof t === "string" && t.length > 0 ? t : humanizeWord(obj.name);
}

function pkOf(obj: MetaRead): string {
  return pkFieldsOf(obj)[0] ?? "id";
}

function ungroupedRelatedOf(
  model: MetaModelRead,
  entity: MetaRead,
): Array<{ readonly name: string; readonly label: string; readonly target: MetaRead; readonly via: string }> {
  const out: Array<{ name: string; label: string; target: MetaRead; via: string }> = [];
  for (const rel of entity.relationships?.() ?? []) {
    if (rel.attr("cardinality") !== "many" || rel.attr("through") !== undefined) continue;
    const target = resolveObjectRef(model, rel.attr("objectRef"), entity.package ?? model.package);
    if (target === undefined) continue;
    let via = rel.attr("sourceRefField");
    if (typeof via !== "string" || via === "") {
      for (const id of target.identities?.() ?? []) {
        if (id.subType !== "reference") continue;
        const fields = strList(id.attr("fields"));
        if (fields.length === 1 && resolveObjectRef(model, id.attr("references"), target.package ?? model.package) === entity) {
          via = fields[0];
          break;
        }
      }
    }
    if (typeof via === "string" && via.length > 0) {
      const t = rel.attr("title");
      out.push({ name: rel.name, label: typeof t === "string" && t.length > 0 ? t : humanizeWord(rel.name), target, via });
    }
  }
  return out;
}

/** Fallback shell used when a test replaces the entire model with unrelated entities at runtime. */
function DynamicOnlyWorkspace({ served }: { readonly served: ServedModel }): ReactNode {
  const [view, setView] = useState<{ readonly entity: string; readonly form?: { readonly id?: string | number; readonly initial?: Row } } | undefined>(undefined);
  const [written, setWritten] = useState(0);
  const entity: MetaRead | undefined = (view === undefined ? undefined : served.entities.find((e) => e.name === view.entity)) ?? served.entities[0];
  if (entity === undefined) return <p>The model serves no entities.</p>;
  const form = view?.entity === entity.name ? view.form : undefined;
  const wrote = (): void => { recordsChanged(); setWritten((n) => n + 1); };
  const label = labelOf(entity);
  const keyField = pkOf(entity);

  return (
    <div className="mo-workspace">
      <nav aria-label="Entities">
        {served.entities.map((e) => (
          <button key={e.name} type="button" aria-current={e.name === entity.name ? "page" : undefined} onClick={() => setView({ entity: e.name })}>
            {labelOf(e)}
          </button>
        ))}
      </nav>
      <main>
        <header>
          <h1>{label}</h1>
          <button type="button" onClick={() => setView({ entity: entity.name, form: {} })}>
            New {label}
          </button>
        </header>
        <MetaList
          key={`${entity.name}:${written}`}
          entity={entity.name}
          maxLimit={served.maxLimit}
          onRowClick={(row) => setView({ entity: entity.name, form: { id: String(row[keyField]) } })}
        />
      </main>
      {form !== undefined && (
        <aside>
          <MetaForm
            entity={entity.name}
            mode={form.id !== undefined ? "update" : "create"}
            {...(form.id !== undefined ? { id: form.id } : {})}
            {...(form.initial !== undefined ? { initialValues: form.initial } : {})}
            maxLimit={served.maxLimit}
            onDone={() => {
              wrote();
              setView({ entity: entity.name });
            }}
          />
        </aside>
      )}
    </div>
  );
}

function WorkshopShell(props: {
  readonly served: ServedModel;
  readonly fetcher: EntityFetcher;
  readonly baseUrl: string;
  readonly initialRole: DemoRole;
  readonly address: AddressAdapter;
}): ReactElement {
  const { served, fetcher, baseUrl, address } = props;
  const { model, maxLimit } = served;
  const [role, setRole] = useState<DemoRole>(props.initialRole);
  const [written, setWritten] = useState(0);
  const [runtimeOverlay, setRuntimeOverlay] = useState<{ readonly entity: string; readonly form?: { readonly id?: string | number } } | null>(null);
  const wrote = useCallback((): void => { recordsChanged(); setWritten((n) => n + 1); }, []);

  const screens = useMemo(
    () => buildWorkshopScreens({ fetcher, baseUrl, role, address }),
    [fetcher, baseUrl, role, address],
  );

  const liveExtraEntities = useMemo(
    () => served.entities.filter((e) => !GENERATED_OBJECTS.has(e.name)),
    [served.entities],
  );

  const extraMenuItems = useMemo<readonly UiMenuItem<string>[]>(
    () =>
      liveExtraEntities.map((e) => ({
        place: `${e.name}.list`,
        label: labelOf(e),
        href: `/${e.name.toLowerCase()}s`,
        active: runtimeOverlay?.entity === e.name,
      })),
    [liveExtraEntities, runtimeOverlay],
  );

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
      const entity = entityName !== null ? model.object(entityName) : undefined;
      if (entity === undefined) {
        return <ctx.ui.Notice tone="warning" title="Not found" message={`Unknown entity for ${resolved.place}.`} />;
      }
      const label = labelOf(entity);
      const keyField = pkOf(entity);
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
                  New {label}
                </ctx.ui.Button>
              ) : undefined
            }
          >
            <MetaList
              key={`${entity.name}:${written}`}
              entity={entity.name}
              maxLimit={maxLimit}
              onRowClick={(row) => {
                const k = row[keyField];
                if (k !== undefined && k !== null) ctx.open(viewPlace, String(k));
              }}
            />
          </ctx.ui.Page>
        );
      }

      if (meta.kind === "view") {
        const id = recordKeyPrimitive(resolved.key);
        const related = ungroupedRelatedOf(model, entity);
        return (
          <div className="mo-record-stack">
            <MetaRecord
              key={`${entity.name}:${String(id)}:${written}`}
              entity={entity.name}
              id={id}
              maxLimit={maxLimit}
              onActionDone={wrote}
            />
            {id !== undefined && related.map((rel) => {
              const owner = { [rel.via]: id };
              const relCreatePlace = `${rel.target.name}.create` as RoutePlace;
              const relViewPlace = `${rel.target.name}.view` as RoutePlace;
              const targetPk = pkOf(rel.target);
              return (
                <section key={rel.name} className="mo-related" aria-label={`${labelOf(rel.target)} list`}>
                  <header>
                    <h3>{rel.label}</h3>
                    {ctx.canOpen(relCreatePlace) && (
                      <button type="button" onClick={() => ctx.open(relCreatePlace, undefined, owner)}>
                        Add
                      </button>
                    )}
                  </header>
                  <MetaList
                    key={`${rel.target.name}:${String(id)}:${written}`}
                    entity={rel.target.name}
                    filter={owner}
                    maxLimit={maxLimit}
                    onRowClick={(childRow) => {
                      const ck = childRow[targetPk];
                      if (ck !== undefined && ck !== null) ctx.open(relViewPlace, String(ck));
                    }}
                  />
                </section>
              );
            })}
          </div>
        );
      }

      if (meta.kind === "create") {
        return (
          <ctx.ui.Page title={ctx.words(meta.wordKey)}>
            <MetaForm
              entity={entity.name}
              mode="create"
              maxLimit={maxLimit}
              {...(resolved.values !== undefined ? { initialValues: resolved.values as Row } : {})}
              onDone={(row) => {
                wrote();
                const k = row[keyField];
                if (k !== undefined && k !== null) ctx.open(viewPlace, String(k), undefined, { replace: true });
                else ctx.open(listPlace, undefined, undefined, { replace: true });
              }}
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
              mode="update"
              maxLimit={maxLimit}
              {...(keyVal !== undefined ? { id: keyVal } : {})}
              onDone={() => {
                wrote();
                if (resolved.key !== undefined) ctx.open(viewPlace, resolved.key, undefined, { replace: true });
                else ctx.open(listPlace, undefined, undefined, { replace: true });
              }}
            />
          </ctx.ui.Page>
        );
      }

      return <ctx.ui.Notice tone="warning" title="Not found" message={`Unsupported screen kind for ${resolved.place}.`} />;
    },
    [model, maxLimit, written, wrote],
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
    const liveEntity = model.object(runtimeOverlay.entity);
    if (liveEntity !== undefined) {
      const liveLabel = labelOf(liveEntity);
      const livePk = pkOf(liveEntity);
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
          <section className="mo-live-panel" aria-label={`${liveLabel} live panel`}>
            <header>
              <h2>{liveLabel}</h2>
              <div>
                <button type="button" onClick={() => setRuntimeOverlay({ entity: liveEntity.name, form: {} })}>
                  New {liveLabel}
                </button>{" "}
                <button type="button" onClick={() => { setRuntimeOverlay(null); address.push("/work_orders"); }}>
                  Back
                </button>
              </div>
            </header>
            <MetaList
              key={`${liveEntity.name}:${written}`}
              entity={liveEntity.name}
              maxLimit={maxLimit}
              onRowClick={(row) => setRuntimeOverlay({ entity: liveEntity.name, form: { id: String(row[livePk]) } })}
            />
            {runtimeOverlay.form !== undefined && (
              <aside>
                <MetaForm
                  entity={liveEntity.name}
                  mode={runtimeOverlay.form.id !== undefined ? "update" : "create"}
                  {...(runtimeOverlay.form.id !== undefined ? { id: runtimeOverlay.form.id } : {})}
                  maxLimit={maxLimit}
                  onDone={() => { wrote(); setRuntimeOverlay({ entity: liveEntity.name }); }}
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
  const [served, setServed] = useState<ServedModel | undefined>(undefined);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const resolvedAddress = useMemo<AddressAdapter>(() => address ?? browserAddress(), [address]);
  const api = useMemo<EntityFetcher>(() => (path, init) => fetcher(joinBaseUrl(baseUrl, path), init), [fetcher, baseUrl]);

  const load = useCallback(async (): Promise<void> => {
    try {
      setServed(await loadServedModel(api));
      setFailure(undefined);
    } catch (err) {
      setFailure(describeError(err));
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const revision = served?.revision;
  useEffect(() => {
    if (pollMs <= 0 || revision === undefined) return;
    const timer = setInterval(() => {
      servedRevision(api).then(
        (rev) => {
          if (rev !== revision) void load();
        },
        () => undefined,
      );
    }, pollMs);
    return () => clearInterval(timer);
  }, [api, load, pollMs, revision]);

  if (served === undefined) return <p role={failure === undefined ? "status" : "alert"}>{failure ?? "Loading the model…"}</p>;

  const matchesWorkshop = served.entities.some((e) => GENERATED_OBJECTS.has(e.name));

  return (
    <EntityFetcherProvider fetcher={fetcher} baseUrl={baseUrl}>
      <MetaModelProvider model={served.model}>
        {failure !== undefined && <p role="alert">{failure}</p>}
        {matchesWorkshop ? (
          <WorkshopShell
            served={served}
            fetcher={fetcher}
            baseUrl={baseUrl}
            initialRole={initialRole(role)}
            address={resolvedAddress}
          />
        ) : (
          <DynamicOnlyWorkspace served={served} />
        )}
        <footer>
          Model revision {served.revision}. {served.entities.length} entities, menu and routes from <code>meta.workshop.yaml</code>, data from <code>{joinBaseUrl(baseUrl, "/_meta")}</code>.
        </footer>
      </MetaModelProvider>
    </EntityFetcherProvider>
  );
}
