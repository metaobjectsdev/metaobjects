// React form helper — useEntityForm.
//
// Single export that returns React Hook Form's `useForm` surface PLUS a
// pre-bound `.input` accessor: one entry per field on the entity, ready to
// spread onto an <input> element. Every metadata-derived attribute
// (placeholder, type, aria-label, RHF rules) rides along automatically.
//
// Usage:
//
//   import { useEntityForm } from '@metaobjectsdev/react';
//   import { Subscriber, SubscriberInsertSchema } from './generated/Subscriber';
//
//   const form = useEntityForm(Subscriber, SubscriberInsertSchema);
//
//   <input {...form.input.email} />
//   <input {...form.input.firstName} />
//
// React, react-hook-form, @hookform/resolvers, and zod are OPTIONAL peer
// dependencies. The subpath is only loaded when imported.

import { useEffect, useMemo, useRef } from "react";
import { mergeFormDefaults, type UiInputMode } from "@metaobjectsdev/runtime-web";
import {
  useForm,
  type FieldValues,
  type DefaultValues,
  type Path,
  type RegisterOptions,
  type Resolver,
  type UseFormReturn,
  type UseFormRegisterReturn,
} from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import type { ZodTypeAny } from "zod";

// ---------------------------------------------------------------------------
// Field shape — what each non-`$`-prefixed key on an Entity constants object
// looks like. The codegen emits this; consumers don't construct it by hand.
// ---------------------------------------------------------------------------

export interface EntityFieldMeta {
  readonly name: string;
  readonly label: string;
  readonly view: string;
  readonly htmlType?: string;
  readonly step?: string;
  readonly inputMode?: string;
  /** ISO 4217 code of a currency field, whose value is a number of minor units. */
  readonly currency?: string;
  readonly placeholder?: string;
  readonly helpText?: string;
  readonly rules?: RegisterOptions;
}

export interface EntityGroupEntryMeta {
  readonly key: string;
  readonly field: string;
  readonly view: string;
  readonly viewName?: string;
  readonly label: string;
  readonly htmlType?: string;
  readonly step?: string;
  readonly inputMode?: string;
  readonly currency?: string;
  readonly locale?: string;
  readonly options?: readonly string[];
  readonly rules?: RegisterOptions;
}

export interface EntityGroupMeta {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly order: readonly string[];
  readonly entries: Readonly<Record<string, EntityGroupEntryMeta>>;
}

/**
 * Minimal shape of an entity constants object. The `$`-prefixed keys are
 * entity-level meta (entity name, table, route path, optional view groups). Every other
 * key is a field-level meta object.
 */
export interface EntityMeta {
  readonly $entity: string;
  readonly $table?: string | undefined;
  readonly $path?: string | undefined;
  readonly $groups?: Readonly<Record<string, EntityGroupMeta>>;
  readonly [field: string]: string | EntityFieldMeta | Readonly<Record<string, EntityGroupMeta>> | undefined;
}

// ---------------------------------------------------------------------------
// Pre-bound input props per field. Spread onto a native <input>.
// ---------------------------------------------------------------------------

/**
 * Props returned by `form.input.<fieldName>` — spreadable onto <input>, or onto a catalog
 * `TextInput` from the app's component map. The binding (`name`, `onChange`, `onBlur`,
 * `ref`) is typed so a component whose props REQUIRE it accepts the spread; the open
 * index keeps every other attribute register() or a rule adds spreadable as before.
 */
export type BoundInputProps = UseFormRegisterReturn & {
  "aria-label": string;
  type?: string;
  step?: string;
  inputMode?: UiInputMode;
  placeholder?: string;
  // biome-ignore lint/suspicious/noExplicitAny: RHF's register() returns a heavily
  // generic type; we spread the result and add metadata-derived attrs alongside.
} & Record<string, any>;

/**
 * Mapped type: for each non-`$`-prefixed key in TEntity, expose its
 * pre-bound input props. Keys whose value isn't a field meta object are
 * stripped out at the type level so consumers only see real fields.
 */
export type InputAccessor<TEntity> = {
  readonly [K in keyof TEntity as TEntity[K] extends EntityFieldMeta ? K : never]: BoundInputProps;
};

/**
 * The `setValueAs` a number input registers with. The browser hands back a string and the
 * schema expects a number. A blank input is "not provided": `undefined` on create, so the
 * column's default applies, and `null` on edit, which clears it (the FR-035 PATCH tristate).
 * Text that is not a number is returned as typed, for the schema to refuse. A decimal is a
 * text input and keeps its string.
 */
export function numberValueAs(isEdit: boolean): (value: unknown) => unknown {
  return (value) => {
    if (typeof value !== "string") return value;
    if (value.trim() === "") return isEdit ? null : undefined;
    const parsed = Number(value);
    return Number.isNaN(parsed) ? value : parsed;
  };
}

/**
 * The `setValueAs` a text fallback for a boolean field with an undrawn app-owned view
 * registers with. Converts `"true"` / `"false"` back to booleans while keeping the input
 * editable as text; blank follows the FR-035 PATCH tristate (`null` on edit, `undefined`
 * on create); any other string stays as typed for the schema to refuse.
 */
export function booleanValueAs(isEdit: boolean): (value: unknown) => unknown {
  return (value) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    if (trimmed === "") return isEdit ? null : undefined;
    const lower = trimmed.toLowerCase();
    if (lower === "true") return true;
    if (lower === "false") return false;
    return value;
  };
}

/**
 * The `setValueAs` a text fallback for a scalar array field with an undrawn app-owned view
 * registers with. Accepts either a JSON array literal (`["a","b"]`) or comma-separated
 * values (`a, b`), converting numeric or boolean elements when requested; blank follows
 * the FR-035 PATCH tristate.
 */
export function arrayValueAs(
  isEdit: boolean,
  elementType?: "number" | "boolean",
): (value: unknown) => unknown {
  return (value) => {
    if (Array.isArray(value)) return value;
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    if (trimmed === "") return isEdit ? null : undefined;
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        // Fall through to comma-separated parsing so malformed JSON is handled predictably.
      }
    }
    return trimmed.split(",").map((part) => {
      const item = part.trim();
      if (elementType === "number") {
        const n = Number(item);
        return item !== "" && !Number.isNaN(n) ? n : item;
      }
      if (elementType === "boolean") {
        const lower = item.toLowerCase();
        if (lower === "true") return true;
        if (lower === "false") return false;
      }
      return item;
    });
  };
}

// ---------------------------------------------------------------------------
// useEntityForm
// ---------------------------------------------------------------------------

/** A field whose schema takes a JS number. A decimal is not one: it stays text, to keep its digits. */
export function isNumberField(field: EntityFieldMeta): boolean {
  return field.htmlType === "number" || field.currency !== undefined;
}

/** Starting values carried in an address arrive as text. */
export function typedValues(entity: EntityMeta, values: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).flatMap(([key, value]) => {
    const field = entity[key];
    if (typeof field !== "object" || field === null) return [[key, value]];
    const meta = field as EntityFieldMeta;
    const convert = isNumberField(meta) ? numberValueAs(false) : meta.htmlType === "checkbox" ? booleanValueAs(false) : undefined;
    if (convert === undefined) return [[key, value]];
    const typed = convert(value);
    return typed === undefined && value !== undefined ? [] : [[key, typed]];
  }));
}

export interface UseEntityFormOptions<T extends FieldValues> {
  defaultValues?: DefaultValues<T>;
  /** Starting values for a new record (or starting edits on update). Unlike `defaultValues`, passing `initialValues` alone keeps create mode. */
  initialValues?: Partial<T> | undefined;
  /** Model `@default` values for create mode (applied below `initialValues`). */
  modelDefaults?: Readonly<Record<string, unknown>> | undefined;
  /** Explicit form mode. When omitted, defaults to `"update"` if `defaultValues` is supplied, else `"create"`. */
  mode?: "create" | "update" | undefined;
  /** Scalar boolean fields required in general (e.g. `@dbDefault`) that stay optional on create. */
  createOptionalBooleans?: readonly string[] | undefined;
}

export type UseEntityFormReturn<T extends FieldValues, TEntity> = UseFormReturn<T> & {
  input: InputAccessor<TEntity>;
};

/**
 * React Hook Form set up with the generated Zod resolver, plus an `.input`
 * accessor that binds register() output to each field's metadata-derived
 * attrs (placeholder, type, aria-label, rules). Consumers spread these
 * props onto <input> elements and never hand-pass anything else.
 *
 * For non-`<input>` controls (textarea, select), `type` will be omitted from
 * the props and consumers render the right element themselves.
 */
export function useEntityForm<TEntity extends EntityMeta, T extends FieldValues = FieldValues>(
  entity: TEntity,
  schema: ZodTypeAny,
  opts: UseEntityFormOptions<T> = {},
): UseEntityFormReturn<T, TEntity> {
  // Cast the resolver: @hookform/resolvers' Zod adapter is typed for Zod 3;
  // schemas authored by codegen-ts may be Zod 4. The runtime shape (safeParse)
  // is compatible, so cast at the boundary.
  // biome-ignore lint/suspicious/noExplicitAny: zod 3/4 type-shape gap
  const baseResolver = zodResolver(schema as any);
  const isEdit = opts.mode === "update" || (opts.mode === undefined && opts.defaultValues !== undefined);
  const typedInitial = opts.initialValues !== undefined
    ? typedValues(entity, opts.initialValues)
    : undefined;
  const defaultValues = mergeFormDefaults(
    isEdit ? undefined : opts.modelDefaults,
    opts.defaultValues,
    typedInitial,
  ) as DefaultValues<T>;
  const defaultValuesRef = useRef<Record<string, unknown>>(defaultValues as Record<string, unknown>);
  defaultValuesRef.current = defaultValues as Record<string, unknown>;
  const changedBooleansRef = useRef<Set<string>>(new Set());

  const optionalBooleans = useMemo(() => {
    const extraCreate = !isEdit && opts.createOptionalBooleans !== undefined
      ? new Set(opts.createOptionalBooleans)
      : undefined;
    const out: string[] = [];
    for (const [key, value] of Object.entries(entity)) {
      if (key.startsWith("$") || !value || typeof value !== "object" || !("name" in value)) continue;
      const field = value as EntityFieldMeta;
      if (field.htmlType !== "checkbox") continue;
      if (isEdit || !field.rules?.required || extraCreate?.has(field.name)) {
        out.push(field.name);
      }
    }
    return out;
  }, [entity, isEdit, opts.createOptionalBooleans]);

  const resolver = useMemo<Resolver<T>>(() => {
    if (optionalBooleans.length === 0) return baseResolver as unknown as Resolver<T>;
    return ((values, context, options) => {
      const raw = (values ?? {}) as Record<string, unknown>;
      const base = defaultValuesRef.current;
      let next: Record<string, unknown> | undefined;
      for (const key of optionalBooleans) {
        if (raw[key] !== false) continue;
        if (base[key] != null) continue;
        if (changedBooleansRef.current.has(key)) continue;
        next ??= { ...raw };
        if (isEdit && key in base) next[key] = base[key];
        else delete next[key];
      }
      // biome-ignore lint/suspicious/noExplicitAny: RHF resolver wrapper
      return baseResolver((next ?? raw) as any, context, options as any);
    }) as Resolver<T>;
  }, [baseResolver, isEdit, optionalBooleans]);

  const form = useForm<T>({ resolver, defaultValues });

  useEffect(() => {
    if (optionalBooleans.length === 0) return;
    const optSet = new Set(optionalBooleans);
    const sub = form.watch((_vals, info) => {
      if (info.name === undefined && info.type === undefined) {
        changedBooleansRef.current.clear();
        return;
      }
      if (typeof info.name === "string" && optSet.has(info.name) && (info.type === "change" || info.type === undefined)) {
        changedBooleansRef.current.add(info.name);
      }
    });
    return () => sub.unsubscribe();
  }, [form, optionalBooleans]);

  // Build `.input` once per render. RHF's register() is stable across renders
  // (its identity doesn't change unless the form instance does), so this is
  // safe to memo on the form object.
  const input = useMemo(() => {
    const acc: Record<string, BoundInputProps> = {};
    for (const [key, value] of Object.entries(entity)) {
      if (key.startsWith("$")) continue;
      if (!value || typeof value !== "object" || !("name" in value)) continue;
      const field = value as EntityFieldMeta;
      // Cast rules: RegisterOptions is parameterized by the form's FieldValues
      // and Path; constants emit a structurally-compatible plain RegisterOptions.
      const rules = isNumberField(field)
        ? { ...field.rules, setValueAs: numberValueAs(isEdit) }
        : (field.rules ?? {});
      // biome-ignore lint/suspicious/noExplicitAny: structural rules pass through to RHF
      const registered = form.register(field.name as Path<T>, rules as any);
      const props: BoundInputProps = { ...registered, "aria-label": field.label };
      if (field.htmlType !== undefined) props.type = field.htmlType;
      if (field.step !== undefined) props.step = field.step;
      // The generator writes only HTML inputmode values here (`numericInputControl`).
      if (field.inputMode !== undefined) props.inputMode = field.inputMode as UiInputMode;
      if (field.placeholder !== undefined) props.placeholder = field.placeholder;
      acc[key] = props;
    }
    return acc as InputAccessor<TEntity>;
    // form is the only relevant dep; entity is a stable codegen-emitted constant.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, entity, isEdit]);

  return Object.assign(form, { input });
}
