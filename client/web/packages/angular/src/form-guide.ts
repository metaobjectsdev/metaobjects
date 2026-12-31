// What guides a person through an Angular form: the list of fields that need a fix, plain
// messages made from the model, the answer when nothing has changed, a cancel button, test ids
// and an optional mark. The sentences come from `@metaobjectsdev/runtime-web`, as React's do.

import {
  formFieldLabel, formIssueMessage, formProblemMessage, lookupWordOverride,
  type AnyWordsTable, type FormMoneyFormat, type FormProblemSlot, type FormTestId,
} from "@metaobjectsdev/runtime-web";
import type { WholeFormCheck } from "./form.controller.js";
import type { WholeFormFieldNode, WholeFormLayout, WholeFormLayoutNode } from "./whole-form-view.component.js";

/** The page's settings for one form. Each overrides the same setting of `screens.form`. */
export interface WholeFormGuideOptions {
  readonly guided?: boolean | undefined;
  readonly testId?: FormTestId | undefined;
  readonly optionalMark?: boolean | undefined;
  /** Draw a cancel button that calls this. A saved draft is kept; call `discardDraft` to drop it. */
  readonly onCancel?: (() => void) | undefined;
}

/** One field that needs a fix. */
export interface WholeFormProblem {
  /** The field's name, or `<section>.<field>` for a joined record. */
  readonly name: string;
  readonly label: string;
  readonly message: string;
}

/** The fields of one record on the form, in the order they are drawn. */
export interface FormFieldFacts {
  readonly entity: string;
  readonly mode: "create" | "update";
  readonly fields: readonly WholeFormFieldNode[];
  readonly words?: AnyWordsTable | undefined;
  /** JSON name -> field name, where they differ: what a field's word keys are built from. */
  readonly wordNames?: Readonly<Record<string, string>> | undefined;
  /** Whether a label is looked up in `words`, as it is where the field is drawn. */
  readonly labelsFromWords: boolean;
}

const RULE_SLOTS: Readonly<Record<WholeFormCheck["kind"], FormProblemSlot>> = {
  required: "required", minLength: "tooShort", maxLength: "tooLong", regex: "wrongFormat",
  numMin: "tooSmall", numMax: "tooBig", arrMin: "tooFew", arrMax: "tooMany",
};

/** The main record's fields and each joined record's, read from the form's layout. */
export function layoutFields(layout: WholeFormLayout | undefined, mode: "create" | "update"): {
  readonly main: readonly WholeFormFieldNode[];
  readonly joined: Readonly<Record<string, readonly WholeFormFieldNode[]>>;
} {
  const main: WholeFormFieldNode[] = [];
  const joined: Record<string, readonly WholeFormFieldNode[]> = {};
  const walk = (nodes: readonly WholeFormLayoutNode[]): void => {
    for (const node of nodes) {
      if (node.kind === "field") main.push(node);
      else if (node.kind === "section") walk(node.items);
      else joined[node.key] = node.entries;
    }
  };
  walk(layout?.[mode] ?? []);
  return { main, joined };
}

function nodeOf(facts: FormFieldFacts, field: string): WholeFormFieldNode | undefined {
  return facts.fields.find((n) => n.field === field && n.mode === "input") ?? facts.fields.find((n) => n.field === field);
}

export function guidedFieldLabel(facts: FormFieldFacts, field: string, values: unknown): string {
  const override = facts.labelsFromWords
    ? lookupWordOverride(facts.words, `${facts.entity}.${facts.wordNames?.[field] ?? field}.label`, values)
    : undefined;
  return override ?? nodeOf(facts, field)?.label ?? formFieldLabel(undefined, field);
}

/** The plain message for a check that failed; `undefined` is a field another field made required. */
export function guidedCheckMessage(
  facts: FormFieldFacts, field: string, values: Readonly<Record<string, unknown>>, check: WholeFormCheck | undefined,
): string {
  const money: FormMoneyFormat | undefined = nodeOf(facts, field)?.currency;
  const context = {
    entity: facts.entity, mode: facts.mode, words: facts.words, name: field, value: values[field], money,
    wordName: facts.wordNames?.[field],
    label: guidedFieldLabel(facts, field, values),
  };
  return check === undefined
    ? formProblemMessage("required", context)
    : formIssueMessage({ params: { rule: RULE_SLOTS[check.kind], limit: check.value } }, context);
}

/** The problems of one record, in the order its fields are drawn. */
export function listProblems(
  facts: FormFieldFacts, errors: Readonly<Record<string, string>>, values: unknown, prefix = "",
): WholeFormProblem[] {
  const place = (field: string): number => {
    const at = facts.fields.findIndex((n) => n.field === field);
    return at === -1 ? facts.fields.length : at;
  };
  return Object.keys(errors)
    .sort((a, b) => place(a) - place(b))
    .map((field) => ({ name: `${prefix}${field}`, label: guidedFieldLabel(facts, field, values), message: errors[field] ?? "" }));
}

/** A problem on its own line, away from its field: the label is said once. */
export function problemText({ label, message }: WholeFormProblem): string {
  return label === "" || message.toLowerCase().startsWith(label.toLowerCase()) ? message : `${label}: ${message}`;
}

