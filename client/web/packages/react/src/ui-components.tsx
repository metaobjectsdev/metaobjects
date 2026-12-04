// The UI catalog (v0) instantiated for React, and the default component map.
//
// `UiComponentMap` is what an application's component map module exports as `components`
// and what the generators' `componentMap` option points at: one React component per
// catalog name. `defaultComponents` is that map rendered as the plain markup the form
// generator writes when no map is configured (the same `metaobjects-*` classes, so
// `@metaobjectsdev/react/form.css` styles both). It carries no look of its own.
//
// An app keeps the defaults it likes and replaces the rest:
//
//   import { defaultComponents } from "@metaobjectsdev/react";
//   import { defaultDataGrid } from "@metaobjectsdev/tanstack";
//   export const components = { ...defaultComponents, DataGrid: defaultDataGrid, TextInput: MyInput };
//
// Bound controls receive the form library's `ref` and must attach it to their native
// element. These defaults use `forwardRef`, which works on React 18 and 19; a React 19
// component may take `ref` as an ordinary prop instead.

import { forwardRef, type ComponentType, type ReactElement, type ReactNode, type Ref, type SyntheticEvent } from "react";
import type {
  UiOption,
  UiCatalogName,
  UiCatalogFormName,
  UiCatalogProps,
  UiFormProps,
  UiFormActionsProps,
  UiFieldProps,
  UiFormSectionProps,
  UiFieldArrayProps,
  UiTextInputProps,
  UiTextAreaProps,
  UiSelectProps,
  UiCheckboxProps,
  UiRadioGroupProps,
  UiButtonProps,
  UiPageProps,
  UiPanelProps,
} from "@metaobjectsdev/runtime-web";

/** The ref a bound control receives. `never` because the element type is the control's own choice. */
export type UiControlRef = Ref<never>;

/** The catalog's props for React: children are `ReactNode`, handlers take a synthetic event. */
export type ReactUiCatalogProps = UiCatalogProps<ReactNode, SyntheticEvent, UiControlRef>;

/** One React component per catalog name: what a component map module exports as `components`. */
export type UiComponentMap = { readonly [K in UiCatalogName]: ComponentType<ReactUiCatalogProps[K]> };

/** The part of a map a generated form uses. */
export type UiFormComponentMap = Pick<UiComponentMap, UiCatalogFormName>;

type Native<P> = Omit<P, "ref">;

function Form(props: UiFormProps<ReactNode, SyntheticEvent>): ReactElement {
  return (
    <form className={props.className ?? "metaobjects-form"} data-entity={props.entity} onSubmit={props.onSubmit}>
      {props.children}
    </form>
  );
}

function FormActions(props: UiFormActionsProps<ReactNode>): ReactElement {
  return <div className="metaobjects-form-actions">{props.children}</div>;
}

function Field(props: UiFieldProps<ReactNode>): ReactElement {
  return (
    <div className="metaobjects-field">
      <label className="metaobjects-field-label" htmlFor={props.htmlFor}>{props.label}</label>
      {props.children}
      {props.error !== undefined && (
        <span className="metaobjects-field-error" role="alert">{props.error}</span>
      )}
    </div>
  );
}

function FormSection(props: UiFormSectionProps<ReactNode>): ReactElement {
  return (
    <fieldset className="metaobjects-fieldset">
      <legend className="metaobjects-fieldset-legend">{props.legend}</legend>
      {props.children}
      {props.onRemove !== undefined && (
        <button type="button" className="metaobjects-field-array-remove" onClick={() => props.onRemove?.()}>
          {props.removeLabel ?? "Remove"}
        </button>
      )}
    </fieldset>
  );
}

function FieldArray(props: UiFieldArrayProps<ReactNode>): ReactElement {
  return (
    <div className="metaobjects-field-array">
      <span className="metaobjects-field-array-label">{props.label}</span>
      {props.children}
      <button type="button" className="metaobjects-field-array-add" onClick={() => props.onAdd()}>
        {props.addLabel}
      </button>
    </div>
  );
}

const TextInput = forwardRef<HTMLInputElement, Native<UiTextInputProps<SyntheticEvent, UiControlRef>>>(
  function TextInput(props, ref) {
    return <input className="metaobjects-field-input" {...props} ref={ref} />;
  },
);

const TextArea = forwardRef<HTMLTextAreaElement, Native<UiTextAreaProps<SyntheticEvent, UiControlRef>>>(
  function TextArea(props, ref) {
    return <textarea className="metaobjects-field-input" {...props} ref={ref} />;
  },
);

const Select = forwardRef<HTMLSelectElement, Native<UiSelectProps<SyntheticEvent, UiControlRef>>>(
  function Select({ options, placeholder, ...rest }, ref) {
    return (
      <select className="metaobjects-field-input" {...rest} ref={ref}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o: UiOption) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    );
  },
);

const Checkbox = forwardRef<HTMLInputElement, Native<UiCheckboxProps<SyntheticEvent, UiControlRef>>>(
  function Checkbox(props, ref) {
    return <input type="checkbox" className="metaobjects-field-checkbox" {...props} ref={ref} />;
  },
);

const RadioGroup = forwardRef<HTMLInputElement, Native<UiRadioGroupProps<SyntheticEvent, UiControlRef>>>(
  function RadioGroup({ options, "aria-label": ariaLabel, ...rest }, ref) {
    return (
      <fieldset aria-label={ariaLabel} className="metaobjects-field-radios">
        {options.map((o: UiOption) => (
          <label key={o.value} className="metaobjects-field-radio">
            <input type="radio" value={o.value} {...rest} ref={ref} /> {o.label}
          </label>
        ))}
      </fieldset>
    );
  },
);

function Button(props: UiButtonProps<ReactNode>): ReactElement {
  const type = props.type ?? "button";
  const className = type === "submit" ? "metaobjects-form-submit" : `metaobjects-button metaobjects-button-${props.variant ?? "secondary"}`;
  return (
    <button
      type={type}
      className={className}
      disabled={props.disabled}
      onClick={props.onClick !== undefined ? () => props.onClick?.() : undefined}
    >
      {props.children}
    </button>
  );
}

function Page(props: UiPageProps<ReactNode>): ReactElement {
  return (
    <section className="metaobjects-page">
      <header className="metaobjects-page-header">
        <h1 className="metaobjects-page-title">{props.title}</h1>
        {props.actions !== undefined && <div className="metaobjects-page-actions">{props.actions}</div>}
      </header>
      {props.children}
    </section>
  );
}

function Panel(props: UiPanelProps<ReactNode>): ReactElement {
  return (
    <section className="metaobjects-panel" aria-label={props.title}>
      <header className="metaobjects-panel-header">
        <h2 className="metaobjects-panel-title">{props.title}</h2>
        <button type="button" className="metaobjects-panel-close" aria-label="Close" onClick={() => props.onClose()}>
          ×
        </button>
      </header>
      {props.error !== undefined && (
        <p className="metaobjects-panel-error" role="alert">{props.error}</p>
      )}
      {props.children}
    </section>
  );
}

/**
 * The default component map for every catalog name React can render without a table
 * library: plain markup with the `metaobjects-*` classes. `DataGrid` comes from
 * `@metaobjectsdev/tanstack` (`defaultDataGrid`).
 */
export const defaultComponents: Omit<UiComponentMap, "DataGrid"> = {
  Form,
  FormActions,
  Field,
  FormSection,
  FieldArray,
  TextInput,
  TextArea,
  Select,
  Checkbox,
  RadioGroup,
  Button,
  Page,
  Panel,
};
