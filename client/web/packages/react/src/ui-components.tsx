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

import { forwardRef, useEffect, useId, useRef, useState, type ComponentType, type KeyboardEvent, type ReactElement, type ReactNode, type Ref, type SyntheticEvent } from "react";
import type {
  UiOption,
  UiCatalogV0Name,
  UiCatalogV1Name,
  UiCatalogName,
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
  UiMenuItem,
  UiFrameProps,
  UiRecordField,
  UiRecordSection,
  UiRecordProps,
  UiRelatedListProps,
  UiActionProps,
  UiChoiceOption,
  UiChoicePickerProps,
  UiNoticeProps,
} from "@metaobjectsdev/runtime-web";

/** The ref a bound control receives. `never` because the element type is the control's own choice. */
export type UiControlRef = Ref<never>;

/** The catalog's props for React: children are `ReactNode`, handlers take a synthetic event. */
export type ReactUiCatalogProps = UiCatalogProps<ReactNode, SyntheticEvent, UiControlRef>;

/**
 * One React component per catalog name: what a component map module exports as `components`.
 *
 * Catalog v0 names remain required; v1 screen parts (`Frame`, `Record`, `RelatedList`,
 * `Action`, `ChoicePicker`, `Notice`) are optional so an app using a hand-written v0 map
 * continues to compile unchanged, while `{ ...defaultComponents, DataGrid: defaultDataGrid }`
 * supplies all 20 parts.
 */
export type UiComponentMap =
  & { readonly [K in UiCatalogV0Name]: ComponentType<ReactUiCatalogProps[K]> }
  & { readonly [K in UiCatalogV1Name]?: ComponentType<ReactUiCatalogProps[K]> | undefined };

/** A component map with every catalog component (v0 and v1) present. */
export type FullUiComponentMap = { readonly [K in UiCatalogName]: ComponentType<ReactUiCatalogProps[K]> };

/** All non-DataGrid components shipped in {@link defaultComponents}. */
export type DefaultUiComponents = {
  readonly [K in Exclude<UiCatalogName, "DataGrid">]: ComponentType<ReactUiCatalogProps[K]>;
};

type Native<P> = Omit<P, "ref">;

function Form(props: UiFormProps<ReactNode, SyntheticEvent>): ReactElement {
  return (
    <form className={props.className ?? "metaobjects-form"} data-entity={props.entity} data-testid={props.testId} noValidate={props.noValidate} onSubmit={props.onSubmit}>
      {props.children}
    </form>
  );
}

function FormActions(props: UiFormActionsProps<ReactNode>): ReactElement {
  return <div className="metaobjects-form-actions">{props.children}</div>;
}

function Field(props: UiFieldProps<ReactNode>): ReactElement {
  return (
    <div className="metaobjects-field" data-required={props.required ? "true" : undefined}>
      <label className="metaobjects-field-label" htmlFor={props.htmlFor}>
        {props.label}
        {props.required && <span className="metaobjects-field-required" aria-hidden="true"> *</span>}
        {props.optional !== undefined && <span className="metaobjects-field-optional"> {props.optional}</span>}
      </label>
      {props.children}
      {props.hint !== undefined && props.hint !== "" && (
        <span className="metaobjects-field-hint">{props.hint}</span>
      )}
      {props.error !== undefined && (
        <span className="metaobjects-field-error" role="alert" id={props.errorId}>{props.error}</span>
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
  function RadioGroup({ options, id, "data-testid": testId, "aria-label": ariaLabel, "aria-invalid": _invalid, "aria-describedby": describedBy, ...rest }, ref) {
    return (
      <fieldset id={id} data-testid={testId} aria-label={ariaLabel} aria-describedby={describedBy} className="metaobjects-field-radios">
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
      data-testid={props.testId}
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

function renderMenuItems(
  items: readonly UiMenuItem[],
  currentPlace: string | undefined,
  onNavigate: ((place: string) => unknown) | undefined,
): ReactElement {
  return (
    <ul className="metaobjects-menu-list">
      {items.map((item) => {
        const active = item.active ?? (currentPlace !== undefined && item.place === currentPlace);
        const hasChildren = item.children !== undefined && item.children.length > 0;
        return (
          <li key={item.place} className={hasChildren ? "metaobjects-menu-section" : "metaobjects-menu-item"}>
            {hasChildren && item.href === undefined ? (
              <span className="metaobjects-menu-section-label">{item.label}</span>
            ) : (
              <a
                className={active ? "metaobjects-menu-link metaobjects-menu-link-active" : "metaobjects-menu-link"}
                href={item.href ?? "#"}
                aria-current={active ? "page" : undefined}
                onClick={onNavigate !== undefined ? (e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                  e.preventDefault();
                  onNavigate(item.place);
                } : undefined}
              >
                {item.label}
              </a>
            )}
            {hasChildren && renderMenuItems(item.children!, currentPlace, onNavigate)}
          </li>
        );
      })}
    </ul>
  );
}

function Frame(props: UiFrameProps<ReactNode>): ReactElement {
  return (
    <div className="metaobjects-frame">
      {(props.title !== undefined || props.headerActions !== undefined) && (
        <header className="metaobjects-frame-header">
          {props.title !== undefined && <span className="metaobjects-frame-title">{props.title}</span>}
          {props.headerActions !== undefined && (
            <div className="metaobjects-frame-header-actions">{props.headerActions}</div>
          )}
        </header>
      )}
      <nav className="metaobjects-menu" aria-label="Navigation">
        {renderMenuItems(props.menu, props.currentPlace, props.onNavigate)}
      </nav>
      <main className="metaobjects-frame-main">
        {props.onBack !== undefined && (
          <button type="button" className="metaobjects-frame-back" onClick={() => props.onBack?.()}>
            Back
          </button>
        )}
        {props.breadcrumbs !== undefined && props.breadcrumbs.length > 0 && (
          <nav className="metaobjects-breadcrumbs" aria-label="Breadcrumb">
            <ol className="metaobjects-breadcrumb-list">
              {props.breadcrumbs.map((crumb, idx) => {
                const isLast = idx === props.breadcrumbs!.length - 1;
                return (
                  <li key={crumb.place} className="metaobjects-breadcrumb-item">
                    {isLast || (crumb.href === undefined && crumb.onSelect === undefined) ? (
                      <span aria-current={isLast ? "page" : undefined}>{crumb.label}</span>
                    ) : (
                      <a
                        href={crumb.href ?? "#"}
                        onClick={crumb.onSelect !== undefined ? (e) => {
                          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                          e.preventDefault();
                          crumb.onSelect?.();
                        } : undefined}
                      >
                        {crumb.label}
                      </a>
                    )}
                  </li>
                );
              })}
            </ol>
          </nav>
        )}
        {props.notices !== undefined && <div className="metaobjects-frame-notices">{props.notices}</div>}
        {props.children}
      </main>
    </div>
  );
}

function renderRecordFields(fields: readonly UiRecordField<ReactNode>[]): ReactElement {
  return (
    <dl className="metaobjects-record-fields">
      {fields.map((f) => (
        <div key={f.key} className="metaobjects-record-field" data-field={f.key}>
          <dt className="metaobjects-record-label">{f.label}</dt>
          <dd className="metaobjects-record-value">{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** One section of a record: its title, its fields, then its content. */
export function RecordSection({ section }: { readonly section: UiRecordSection<ReactNode> }): ReactElement {
  return (
    <section className="metaobjects-record-section" data-section={section.key}>
      {section.title !== undefined && <h3 className="metaobjects-record-section-title">{section.title}</h3>}
      {section.fields !== undefined && section.fields.length > 0 && renderRecordFields(section.fields)}
      {section.content}
    </section>
  );
}

function Record(props: UiRecordProps<ReactNode>): ReactElement {
  return (
    <article className="metaobjects-record" data-entity={props.entity}>
      {(props.title !== undefined || props.actions !== undefined) && (
        <header className="metaobjects-record-header">
          {props.title !== undefined && <h2 className="metaobjects-record-title">{props.title}</h2>}
          {props.actions !== undefined && <div className="metaobjects-record-actions">{props.actions}</div>}
        </header>
      )}
      {props.fields !== undefined && props.fields.length > 0 && renderRecordFields(props.fields)}
      {props.sections?.map((sec) => <RecordSection key={sec.key} section={sec} />)}
      {props.children}
    </article>
  );
}

function RelatedList(props: UiRelatedListProps<ReactNode>): ReactElement {
  return (
    <section className="metaobjects-related-list">
      <header className="metaobjects-related-list-header">
        <h3 className="metaobjects-related-list-title">
          {props.title}
          {(props.countLabel !== undefined || props.count !== undefined) && (
            <span className="metaobjects-related-list-count"> ({props.countLabel ?? props.count})</span>
          )}
        </h3>
        <div className="metaobjects-related-list-actions">
          {(props.seeAllHref !== undefined || props.onSeeAll !== undefined) && (
            <a
              className="metaobjects-related-list-see-all"
              href={props.seeAllHref ?? "#"}
              onClick={props.onSeeAll !== undefined ? (e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                props.onSeeAll?.();
              } : undefined}
            >
              {props.seeAllLabel ?? "See all"}
            </a>
          )}
          {props.onCreate !== undefined && (
            <button type="button" className="metaobjects-related-list-create" onClick={() => props.onCreate?.()}>
              {props.createLabel ?? "New"}
            </button>
          )}
          {props.actions}
        </div>
      </header>
      {props.isEmpty && props.emptyState !== undefined ? props.emptyState : props.children}
    </section>
  );
}

function Action(props: UiActionProps<ReactNode>): ReactElement {
  const needsDialog = props.confirm !== undefined || props.input !== undefined;
  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = props.open ?? internalOpen;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  // The question is asked where a keyboard already is, and leaves it where it was.
  useEffect(() => {
    if (internalOpen) dialogRef.current?.querySelector<HTMLElement>("input,select,textarea,button")?.focus();
  }, [internalOpen]);

  const trigger = (): void => {
    if (props.pending) return;
    if (needsDialog) {
      setInternalOpen(true);
    } else {
      props.onRun();
    }
  };

  const confirmRun = (): void => {
    setInternalOpen(false);
    triggerRef.current?.focus();
    props.onRun();
  };

  const cancel = (): void => {
    setInternalOpen(false);
    triggerRef.current?.focus();
    props.onCancel?.();
  };

  const variant = props.variant ?? "secondary";
  return (
    <div className="metaobjects-action" data-action={props.name}>
      <button
        ref={triggerRef}
        type="button"
        className={`metaobjects-button metaobjects-button-${variant} metaobjects-action-trigger`}
        disabled={props.disabled}
        // Not `disabled` while it runs: that would drop the focus, and a refusal is said right here.
        aria-disabled={props.pending === true}
        onClick={trigger}
      >
        {props.pending ? (props.pendingLabel ?? props.label) : props.label}
      </button>
      {needsDialog && isOpen && (
        <div
          ref={dialogRef}
          className="metaobjects-action-dialog"
          role="dialog"
          aria-label={props.label}
          onKeyDown={(e) => { if (e.key === "Escape") cancel(); }}
        >
          {props.confirm !== undefined && <p className="metaobjects-action-confirm">{props.confirm}</p>}
          {props.input !== undefined && <div className="metaobjects-action-input">{props.input}</div>}
          <div className="metaobjects-action-dialog-buttons">
            <button
              type="button"
              className={`metaobjects-button metaobjects-button-${variant}`}
              disabled={props.pending}
              onClick={confirmRun}
            >
              {props.confirmLabel ?? props.label}
            </button>
            <button type="button" className="metaobjects-button metaobjects-button-secondary" onClick={cancel}>
              {props.cancelLabel ?? "Cancel"}
            </button>
          </div>
        </div>
      )}
      {props.refusal !== undefined && (
        <p className="metaobjects-action-refusal" role="alert">{props.refusal}</p>
      )}
      {props.result !== undefined && (
        <div className="metaobjects-action-result" role="status">
          {props.result}
          {props.onDismissResult !== undefined && (
            <button
              type="button"
              className="metaobjects-action-result-dismiss"
              onClick={() => props.onDismissResult?.()}
            >
              Dismiss
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const ChoicePicker = forwardRef<HTMLSelectElement, Native<UiChoicePickerProps<SyntheticEvent, UiControlRef>>>(
  function ChoicePicker(
    { name, value, selectedLabel, search, onSearchChange, options, onSelect, onBlur, placeholder, disabled, isLoading, clearable, id, "data-testid": testId, "aria-label": ariaLabel, "aria-invalid": invalid, "aria-describedby": describedBy },
    ref,
  ) {
    const listboxId = useId();
    const [open, setOpen] = useState(false);
    const [activeIndex, setActiveIndex] = useState(-1);
    const [shownOptions, setShownOptions] = useState(options);
    if (shownOptions !== options) {
      setShownOptions(options);
      setActiveIndex(-1);
    }
    const hasSelectedInOptions = value === undefined || options.some((o: UiChoiceOption) => o.value === value);

    const handleSearchKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
      if (disabled) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setOpen(true);
        setActiveIndex((prev) => (options.length === 0 ? -1 : prev < options.length - 1 ? prev + 1 : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setOpen(true);
        setActiveIndex((prev) => (options.length === 0 ? -1 : prev > 0 ? prev - 1 : options.length - 1));
      } else if (e.key === "Enter" && open) {
        e.preventDefault();
        const picked = options[activeIndex];
        if (picked !== undefined) {
          onSelect(picked.value);
          setOpen(false);
        }
      } else if (e.key === "Escape") {
        if (open) {
          e.preventDefault();
          setOpen(false);
        }
      }
    };

    const activeOptionId = open && activeIndex >= 0 && activeIndex < options.length
      ? `${listboxId}-opt-${activeIndex}`
      : undefined;

    return (
      <div className="metaobjects-choice-picker" data-loading={isLoading ? "true" : undefined}>
        {onSearchChange !== undefined && (
          <div className="metaobjects-choice-picker-combobox">
            <input
              type="search"
              role="combobox"
              aria-expanded={open}
              aria-controls={listboxId}
              aria-autocomplete="list"
              aria-activedescendant={activeOptionId}
              className="metaobjects-field-input metaobjects-choice-picker-search"
              value={search ?? ""}
              disabled={disabled}
              placeholder={placeholder ?? "Search…"}
              aria-label={ariaLabel !== undefined ? `${ariaLabel} search` : `Search ${name}`}
              onFocus={() => setOpen(true)}
              onBlur={() => setOpen(false)}
              onKeyDown={handleSearchKeyDown}
              onChange={(e) => {
                onSearchChange(e.target.value);
                setOpen(true);
                setActiveIndex(-1);
              }}
            />
            {open && options.length > 0 && (
              <ul
                id={listboxId}
                role="listbox"
                aria-label={ariaLabel !== undefined ? `${ariaLabel} choices` : `${name} choices`}
                className="metaobjects-choice-picker-list"
              >
                {options.map((o: UiChoiceOption, idx: number) => {
                  const selected = value === o.value;
                  const active = idx === activeIndex;
                  return (
                    <li
                      key={o.value}
                      id={`${listboxId}-opt-${idx}`}
                      role="option"
                      aria-selected={selected}
                      data-active={active ? "true" : undefined}
                      className={active ? "metaobjects-choice-picker-option metaobjects-choice-picker-option-active" : "metaobjects-choice-picker-option"}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        onSelect(o.value);
                        setOpen(false);
                      }}
                    >
                      <span className="metaobjects-choice-picker-option-label">{o.label}</span>
                      {o.detail !== undefined && (
                        <span className="metaobjects-choice-picker-option-detail"> — {o.detail}</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
        <select
          ref={ref}
          name={name}
          className="metaobjects-field-input metaobjects-choice-picker-select"
          value={value ?? ""}
          disabled={disabled}
          id={id}
          data-testid={testId}
          aria-label={ariaLabel}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          onBlur={onBlur}
          onChange={(e) => {
            const next = e.target.value;
            onSelect(next === "" ? undefined : next);
          }}
        >
          {(placeholder !== undefined || clearable || value === undefined) && (
            <option value="">{placeholder ?? ""}</option>
          )}
          {!hasSelectedInOptions && value !== undefined && (
            <option value={value}>{selectedLabel ?? value}</option>
          )}
          {options.map((o: UiChoiceOption) => (
            <option key={o.value} value={o.value}>
              {o.detail !== undefined ? `${o.label} — ${o.detail}` : o.label}
            </option>
          ))}
        </select>
      </div>
    );
  },
);

function Notice(props: UiNoticeProps<ReactNode>): ReactElement {
  const role = props.tone === "error" || props.tone === "warning" ? "alert" : "status";
  return (
    <div className={`metaobjects-notice metaobjects-notice-${props.tone}`} role={role} data-testid={props.testId}>
      {props.title !== undefined && <strong className="metaobjects-notice-title">{props.title}</strong>}
      {props.message !== undefined && <p className="metaobjects-notice-message">{props.message}</p>}
      {props.children}
      {props.action !== undefined && <div className="metaobjects-notice-action">{props.action}</div>}
      {props.onDismiss !== undefined && (
        <button
          type="button"
          className="metaobjects-notice-dismiss"
          aria-label={props.dismissLabel ?? "Dismiss"}
          onClick={() => props.onDismiss?.()}
        >
          ×
        </button>
      )}
    </div>
  );
}

/**
 * The default component map for every catalog name React can render without a table
 * library: plain markup with the `metaobjects-*` classes. `DataGrid` comes from
 * `@metaobjectsdev/tanstack` (`defaultDataGrid`).
 */
export const defaultComponents: DefaultUiComponents = {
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
  Frame,
  Record,
  RelatedList,
  Action,
  ChoicePicker,
  Notice,
};
