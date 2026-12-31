// The actions of one record: a button for each action the model has, the question or the form it
// asks first, what it answered or why it was refused, and where it goes afterwards.
//
// A generated `<Entity>Record` passes what the model declares (`RecordActionsSpec`); a page written
// by hand can call the hook with the same generated constant.

import { Fragment, useEffect, useMemo, useRef, useState, type ComponentType, type ReactElement, type ReactNode } from "react";
import {
  actionDone,
  actionFormError,
  actionLabel,
  actionRefusal,
  actionResultLines,
  createWords,
  isActionOffered,
  openAfterAction,
  recordKeyOf,
  readAgainOnConflict,
  recordsChanged,
  sendAction,
  type AnyWordsTable,
  type OpenFn,
  type RecordKey,
  type ScreenActionSpec,
  type ScreensConfig,
  type UiActionProps,
  type UiNoticeProps,
  type UiPanelProps,
  opensPlace,
} from "@metaobjectsdev/runtime-web";
import { useResolvedEntityFetcher } from "./record-runtime.js";
import { useOptionalScreens } from "./screens-context.js";
import { defaultComponents } from "./ui-components.js";

/** What an action's generated input form needs from the record that shows it. */
export interface RecordActionFormProps {
  /** What the record knows already, and the form does not ask for. */
  readonly given?: any;
  readonly draft?: false | undefined;
  readonly onSubmit: (values: any) => unknown;
  readonly submitLabel?: string | undefined;
}

export type RecordActionSpec = ScreenActionSpec<ComponentType<RecordActionFormProps>>;

/** What the model declares about the actions on one record of an object; written by the generator. */
export interface RecordActionsSpec {
  readonly object: string;
  readonly keyFields: readonly string[];
  readonly actions: readonly RecordActionSpec[];
  /** The API refuses what no permission allows: without `can`, nothing that needs one is offered. */
  readonly guarded?: boolean | undefined;
}

export interface UseRecordActionsOptions {
  readonly screens?: ScreensConfig<any> | undefined;
  /** The application's component map; the screens file's `parts` win over it. */
  readonly components?: object | undefined;
  /** Called after an action succeeded, with its name and what it answered. */
  readonly onDone?: ((action: string, result: unknown) => void) | undefined;
}

export interface UseRecordActionsResult {
  /** The buttons; undefined when the record offers nothing now. */
  readonly buttons: ReactNode | undefined;
  /** The open form and what the last action answered, to draw over the record. */
  readonly panel: ReactNode;
}

interface ActionParts {
  readonly Action: ComponentType<UiActionProps<ReactNode>>;
  readonly Notice: ComponentType<UiNoticeProps<ReactNode>>;
  readonly Panel: ComponentType<UiPanelProps<ReactNode>>;
}

interface Done {
  readonly action: RecordActionSpec;
  /** The record the action ran on, which its sentence may quote. */
  readonly record: object;
  readonly result?: unknown;
}

/** The form of an action. The focus goes into it, and back to where it was when it closes. */
function ActionForm(props: {
  readonly title: string;
  readonly question: string | undefined;
  readonly parts: ActionParts;
  readonly onClose: () => void;
  readonly children: ReactNode;
}): ReactElement {
  const { title, question, parts, onClose, children } = props;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    const before = el?.ownerDocument.activeElement as HTMLElement | null | undefined;
    if (el !== null && !el.contains(el.ownerDocument.activeElement)) {
      el.querySelector<HTMLElement>("input,select,textarea")?.focus();
    }
    return () => before?.focus?.();
  }, []);
  return (
    <div ref={ref} onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) onClose(); }}>
      <parts.Panel title={title} onClose={onClose}>
        {question !== undefined && <p>{question}</p>}
        {children}
      </parts.Panel>
    </div>
  );
}

/** The actions of `record`, ready to draw. Offers nothing while there is no record. */
export function useRecordActions(
  spec: RecordActionsSpec,
  record: object | undefined,
  options: UseRecordActionsOptions = {},
): UseRecordActionsResult {
  const mounted = useOptionalScreens();
  const screens = mounted ?? options.screens;
  const fetcher = useResolvedEntityFetcher(options.screens);
  const words = screens?.words as AnyWordsTable | undefined;
  const open = screens?.open as OpenFn<any, any> | undefined;
  const can = screens?.can as ((permission: string) => boolean) | undefined;
  const parts = useMemo(
    () => ({ ...defaultComponents, ...options.components, ...screens?.parts }) as ActionParts,
    [options.components, screens?.parts],
  );
  const t = useMemo(
    () => createWords({ words: words as never }) as unknown as (key: string, record?: unknown) => string,
    [words],
  );
  const [pending, setPending] = useState<string>();
  const [refused, setRefused] = useState<{ readonly action: string; readonly message: string }>();
  const [asked, setAsked] = useState<string>();
  const [done, setDone] = useState<Done>();
  const notice = useRef<HTMLDivElement>(null);
  // What was said about one record is not said about the next one.
  const key = record === undefined ? undefined : recordKeyOf(record, spec.keyFields);
  const about = JSON.stringify(key);
  const [saidAbout, setSaidAbout] = useState(about);
  // While rendering, not in an effect: an effect could undo a click made as soon as the record is there.
  if (saidAbout !== about) {
    setSaidAbout(about);
    setRefused(undefined);
    setAsked(undefined);
    setDone(undefined);
  }
  // A finished action often takes its own button away. The focus then goes to what it answered,
  // not to the top of the page.
  useEffect(() => {
    const page = notice.current?.ownerDocument;
    if (page === undefined) return;
    if (page.activeElement === null || page.activeElement === page.body) notice.current?.focus({ preventScroll: true });
  }, [done, refused, record]);

  if (record === undefined || key === undefined) return { buttons: undefined, panel: null };

  const send = async (action: RecordActionSpec, recordKey: RecordKey, values?: object): Promise<void> => {
    if (fetcher === undefined) throw new Error("No fetcher is configured to run this action.");
    const result = await sendAction(fetcher, action, { recordKey, values });
    setAsked(undefined);
    setDone({
      action,
      record,
      ...(action.showResult === true && result !== undefined && result !== null ? { result } : {}),
    });
    options.onDone?.(action.name, result);
    // Leave first: a deleted record must not be read again on the way out.
    openAfterAction(action.opens, open, result, record);
    recordsChanged();
  };

  const run = async (action: RecordActionSpec): Promise<void> => {
    if (pending !== undefined) return;
    setRefused(undefined);
    setDone(undefined);
    // A page a group names takes no key of this record.
    if (action.place !== undefined) return open?.(action.place, action.on === "row" ? key : undefined);
    if (action.form !== undefined) return setAsked(action.name);
    setPending(action.name);
    try {
      await send(action, key);
    } catch (raw) {
      setRefused({ action: action.name, message: actionRefusal(raw, action.word, words, t, record) });
      readAgainOnConflict(raw);
    } finally {
      setPending(undefined);
    }
  };

  const allowed = (permission: string | undefined): boolean =>
    permission === undefined || (can !== undefined ? can(permission) : spec.guarded !== true);
  const offered = spec.actions.filter((a) =>
    allowed(a.permission) && isActionOffered(a.when, record) && (a.place === undefined || opensPlace(open, a.place)));
  const question = (action: RecordActionSpec): string | undefined =>
    action.confirm === true ? t(`${action.word}.confirm`, record) : undefined;

  const buttons = offered.length === 0 ? undefined : offered.map((action) => {
    const label = actionLabel(action, words, t, record);
    return (
      <parts.Action
        key={action.name}
        name={action.name}
        label={label}
        variant={action.danger === true ? "danger" : "secondary"}
        pending={pending === action.name}
        pendingLabel={t(`${action.word}.pending`, record)}
        // A form is its own question: the person still has to send it.
        confirm={action.form === undefined ? question(action) : undefined}
        confirmLabel={label}
        onRun={() => run(action)}
        refusal={refused?.action === action.name ? refused.message : undefined}
      />
    );
  });

  // A refused form stays with what was typed, also when the record read again no longer offers it.
  const asking = spec.actions.find((a) => a.name === asked);
  const refusedButGone = refused !== undefined && !offered.some((a) => a.name === refused.action);
  const Form = asking?.form;
  const panel = (
    <>
      {done !== undefined && (
        <div ref={notice} tabIndex={-1}>
          <parts.Notice tone="success" message={actionDone(done.action, words, t, done.record)} onDismiss={() => setDone(undefined)}>
            {done.result !== undefined && <ActionResult value={done.result} money={done.action.money} />}
          </parts.Notice>
        </div>
      )}
      {refusedButGone && (
        <div ref={notice} tabIndex={-1}>
          <parts.Notice tone="error" message={refused.message} onDismiss={() => setRefused(undefined)} />
        </div>
      )}
      {asking !== undefined && Form !== undefined && (
        <ActionForm
          key={asking.name}
          title={actionLabel(asking, words, t, record)}
          question={question(asking)}
          parts={parts}
          onClose={() => setAsked(undefined)}
        >
          <Form
            submitLabel={actionLabel(asking, words, t, record)}
            given={asking.keyField !== undefined ? { [asking.keyField]: key } : {}}
            draft={false}
            onSubmit={async (values: object) => {
              try {
                await send(asking, key, values);
              } catch (raw) {
                readAgainOnConflict(raw);
                throw actionFormError(raw, actionRefusal(raw, asking.word, words, t, record));
              }
            }}
          />
        </ActionForm>
      )}
    </>
  );
  return { buttons, panel };
}

function ActionResult({ value, money }: Pick<RecordActionSpec, "money"> & { readonly value: unknown }): ReactElement {
  if (typeof value !== "object" || value === null) return <span>{String(value)}</span>;
  return (
    <dl>
      {actionResultLines(value, money).map(([name, text]) => (
        <Fragment key={name}>
          <dt>{name}</dt>
          <dd>{text}</dd>
        </Fragment>
      ))}
    </dl>
  );
}
