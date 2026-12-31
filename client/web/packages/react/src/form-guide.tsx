// What guides a person through a form: the list of problems with a way to each field, the
// attributes that tie a control to its label and message, the ids a test finds parts by, and the
// answer when nothing has changed. Holds no form library, so a hand-written form can use it too.

import type { ReactElement, ReactNode } from "react";
import {
  formFieldLabel, formFieldPath, formIssueMessage, formProblemMessage, formSentence, formTestId, lookupWordOverride,
  type AnyWordsTable, type DrawControlAttributes, type FormIssueLike, type FormMoneyFormat, type FormProblemSlot, type FormTestId, type FormTestIdPart, type UiFieldProps,
} from "@metaobjectsdev/runtime-web";
import { defaultComponents, type UiComponentMap } from "./ui-components.js";

/** One field that needs a fix. */
export interface FormProblem {
  /** The field's path (`email`, `lines.0.qty`), or `<section>.<field>` for a joined record. */
  readonly name: string;
  readonly label: string;
  readonly message: string;
  /** Move the keyboard focus to the field. */
  readonly focus: () => void;
}

/** What `wf.control(name)` puts on a control. Empty when the form has no guide, test ids or marks. */
export type FormControlAttributes = DrawControlAttributes;

/** What `wf.fieldProps(name, required)` gives the `Field` around a control. */
export type FormFieldAttributes = Partial<Pick<UiFieldProps<ReactNode>, "htmlFor" | "errorId" | "testId" | "optional" | "error">>;

/** The parts of a form's state that {@link FormProblems} draws. */
export interface FormGuide {
  /** `false` draws nothing: the page or the app's settings turned the guide off. */
  readonly guided?: boolean | undefined;
  readonly problems: readonly FormProblem[];
  readonly unchanged?: string | undefined;
  readonly problemsTitle: string;
  readonly testId: (part: FormTestIdPart["part"], name?: string) => string | undefined;
}

export interface FormProblemsProps {
  readonly form: FormGuide;
  /** The app's component map: its `Notice` and `Button` are used when it has them. */
  readonly components?: Partial<Pick<UiComponentMap, "Notice" | "Button">> | undefined;
}

/** The answer above a guided form: what needs a fix, each with a way to it, or that nothing has changed. */
export function FormProblems({ form, components }: FormProblemsProps): ReactElement | null {
  const Notice = components?.Notice ?? defaultComponents.Notice;
  const Button = components?.Button ?? defaultComponents.Button;
  if (form.guided === false) return null;
  if (form.problems.length === 0) {
    return form.unchanged === undefined
      ? null
      : <Notice tone="info" message={form.unchanged} testId={form.testId("summary")} />;
  }
  return (
    <Notice tone="error" message={form.problemsTitle} testId={form.testId("summary")}>
      <ul className="metaobjects-form-problems">
        {form.problems.map((p) => (
          <li key={p.name}>
            <Button type="button" onClick={p.focus} testId={form.testId("summaryLink", p.name)}>{problemText(p)}</Button>
          </li>
        ))}
      </ul>
    </Notice>
  );
}

/** A problem on its own line, away from its field: the label is said once. */
function problemText({ label, message }: Pick<FormProblem, "label" | "message">): string {
  return label === "" || message.toLowerCase().startsWith(label.toLowerCase()) ? message : `${label}: ${message}`;
}

/** The facts a form's messages are made from. */
export interface FormMessageSource {
  readonly entity: string;
  readonly mode: "create" | "update";
  readonly labels?: Readonly<Record<string, string>> | undefined;
  /** JSON name -> field name, where they differ: what a field's word keys are built from. */
  readonly wordNames?: Readonly<Record<string, string>> | undefined;
  readonly money?: Readonly<Record<string, FormMoneyFormat>> | undefined;
  readonly words?: AnyWordsTable | undefined;
}

export function guidedLabel(source: FormMessageSource, name: string, record?: unknown): string {
  const path = formFieldPath(name);
  return lookupWordOverride(source.words, `${source.entity}.${source.wordNames?.[path] ?? path}.label`, record)
    ?? formFieldLabel(source.labels, name);
}

function problemContext(source: FormMessageSource, name: string, values: unknown) {
  return {
    entity: source.entity, mode: source.mode, words: source.words, name,
    wordName: source.wordNames?.[formFieldPath(name)],
    label: guidedLabel(source, name, values),
    value: valueAt(values, name.split(".")),
    money: source.money?.[formFieldPath(name)],
  };
}

export function guidedIssueMessage(
  source: FormMessageSource, issue: FormIssueLike, path: readonly (string | number)[], values: unknown,
): string {
  return formIssueMessage(issue, problemContext(source, path.join("."), values));
}

export function guidedProblemMessage(source: FormMessageSource, slot: FormProblemSlot, name: string, values: unknown): string {
  return formProblemMessage(slot, problemContext(source, name, values));
}

function valueAt(values: unknown, path: readonly string[]): unknown {
  let at = values;
  for (const part of path) {
    if (typeof at !== "object" || at === null) return undefined;
    at = (at as Record<string, unknown>)[part];
  }
  return at;
}

/** The name and message of every error in a react-hook-form error tree, top-level fields in `order`. */
export function listFormErrors(errors: Readonly<Record<string, unknown>>, order: readonly string[]): { name: string; message: string }[] {
  const out: { name: string; message: string }[] = [];
  const walk = (node: unknown, name: string): void => {
    if (typeof node !== "object" || node === null) return;
    const { message, type } = node as { message?: unknown; type?: unknown };
    if (typeof message === "string" && (typeof type === "string" || typeof type === "number")) {
      out.push({ name, message });
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== "ref") walk(child, name === "" ? key : `${name}.${key}`);
    }
  };
  const place = (key: string): number => (order.includes(key) ? order.indexOf(key) : order.length);
  for (const key of Object.keys(errors).sort((a, b) => place(a) - place(b))) walk(errors[key], key);
  return out;
}

const FOCUSABLE = "input:not([type=hidden]):not([hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex='-1'])";

/** Focus the control of a field: by its id, then the form library's own way, then by its name. */
export function focusControl(id: string, name: string, focusByLibrary: () => void): void {
  const byId = document.getElementById(id);
  const target = byId?.matches(FOCUSABLE)
    ? byId
    : byId?.querySelector<HTMLElement>(FOCUSABLE) ?? (byId?.hasAttribute("tabindex") ? byId : null);
  if (target) {
    target.focus();
    return;
  }
  const before = document.activeElement;
  focusByLibrary();
  if (document.activeElement === before) document.getElementsByName(name)[0]?.focus();
}

export function controlAttributes(id: string, testId: string | undefined, invalid: boolean): FormControlAttributes {
  return {
    id,
    ...(testId !== undefined ? { "data-testid": testId } : {}),
    ...(invalid ? { "aria-invalid": true, "aria-describedby": controlErrorId(id) } : {}),
  };
}

export function controlErrorId(id: string): string {
  return `${id}-problem`;
}

/** The parts of a form's settings that name and mark things, resolved for one form. */
export function formNaming(
  source: FormMessageSource,
  settings: { readonly testId?: FormTestId | undefined; readonly optionalMark: boolean },
) {
  const { entity, mode } = source;
  return {
    testId: (part: FormTestIdPart["part"], name?: string): string | undefined =>
      formTestId(settings.testId, { entity, mode, part, name }),
    optionalMark: (required: boolean): string | undefined =>
      settings.optionalMark && !required ? formSentence("optional", source) : undefined,
    cancelLabel: formSentence("cancel", source),
  };
}
