import { useRef } from "react";
import type { ComponentType, ReactElement, SyntheticEvent } from "react";
import { timestampInputValue, timestampWireValue } from "@metaobjectsdev/runtime-web";
import type { ReactUiCatalogProps } from "./ui-components.js";

export interface TimestampInputProps {
  /** The `field.timestamp` value as the API writes it. `null`, `undefined` or `""` is an empty box. */
  value: unknown;
  /** Called with the wire value of what the user entered; `""` when the box is emptied. */
  onChange: (next: string) => void;
  onBlur?: () => void;
  /** Receives the native input, for a form library that focuses it. */
  inputRef?: (element: HTMLInputElement | null) => void;
  /** A `@localTime` wall clock: shown and sent as written, with no zone. */
  localTime?: boolean;
  /** The component map's text input, when the form draws through one. */
  as?: ComponentType<ReactUiCatalogProps["TextInput"]>;
  name: string;
  id?: string;
  "data-testid"?: string | undefined;
  "aria-invalid"?: boolean | undefined;
  "aria-describedby"?: string | undefined;
  "aria-label"?: string | undefined;
  "aria-required"?: boolean | undefined;
  placeholder?: string | undefined;
  className?: string;
}

/**
 * A `datetime-local` input over a timestamp value. An instant is shown in the browser's local
 * time and reported in UTC; a `@localTime` value is shown and reported as written.
 */
export function TimestampInput({
  value,
  onChange,
  onBlur,
  inputRef,
  localTime = false,
  as: Input,
  ...attributes
}: TimestampInputProps): ReactElement {
  const entered = useRef<{ text: string; wire: string } | undefined>(undefined);
  const original = useRef(value);
  const echo = entered.current !== undefined && (value ?? "") === entered.current.wire ? entered.current : undefined;
  if (echo === undefined) original.current = value;
  const text = echo?.text ?? timestampInputValue(value, localTime);

  const bind = (element: HTMLInputElement | null): void => {
    if (element !== null && element.value !== text) element.value = text;
    inputRef?.(element);
  };
  const handleChange = (event: SyntheticEvent): void => {
    const next = (event.target as HTMLInputElement).value;
    const wire = timestampWireValue(next, original.current, localTime);
    entered.current = { text: next, wire };
    onChange(wire);
  };
  const handleBlur = (): void => onBlur?.();

  if (Input !== undefined) {
    return (
      <Input
        {...(attributes.id !== undefined
          ? {
              id: attributes.id,
              "data-testid": attributes["data-testid"],
              "aria-invalid": attributes["aria-invalid"],
              "aria-describedby": attributes["aria-describedby"],
            }
          : {})}
        name={attributes.name}
        aria-label={attributes["aria-label"]}
        placeholder={attributes.placeholder}
        type="datetime-local"
        onChange={handleChange}
        onBlur={handleBlur}
        ref={bind as NonNullable<ReactUiCatalogProps["TextInput"]["ref"]>}
      />
    );
  }
  return <input {...attributes} type="datetime-local" ref={bind} onChange={handleChange} onBlur={handleBlur} />;
}
