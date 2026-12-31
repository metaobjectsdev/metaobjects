import { useState, useEffect, useRef } from "react";
import type { ReactElement, FocusEvent, ChangeEvent, KeyboardEvent } from "react";
import { formatCurrency, parseCurrency, minorUnitsFor, currencyDecimalSeparator } from "@metaobjectsdev/runtime-web";

export interface CurrencyInputProps {
  /** Value in integer minor units (cents for USD). `null` or `undefined` is no amount: an empty box. */
  value: number | null | undefined;
  /** Called with new value in integer minor units after blur, or on Enter. */
  onChange: (cents: number) => void;
  /**
   * Called when the user empties a box that held an amount. Without it, an empty optional
   * box emits `onChange(0)`.
   */
  onClear?: () => void;
  /** ISO 4217 currency code. Defaults to "USD". */
  currency?: string;
  /** BCP 47 locale code. Defaults to "en-US". */
  locale?: string;
  className?: string;
  placeholder?: string;
  required?: boolean;
  id?: string;
  name?: string;
  "data-testid"?: string | undefined;
  "aria-invalid"?: boolean | undefined;
  "aria-describedby"?: string | undefined;
}

/**
 * Bidirectional currency input. Displays formatted dollars; captures
 * dollars from the user; emits cents to onChange on blur or Enter.
 *
 * - No amount (`null`/`undefined`) renders an empty box
 * - Focus strips symbol + grouping for easier editing, in the locale's notation
 * - Blur or Enter re-formats + emits cents, only when the user edited the box
 * - Empty input that held an amount + !required → onClear, else emits 0
 * - Empty input + required → reverts to last valid; no onChange
 * - Unparseable input → reverts to last valid format; no onChange
 * - Float drift avoided: parseCurrency uses decimal-string arithmetic
 */
export function CurrencyInput(props: CurrencyInputProps): ReactElement {
  const currency = props.currency ?? "USD";
  const locale = props.locale ?? "en-US";
  const display = (cents: number | null | undefined): string =>
    cents === null || cents === undefined ? "" : formatCurrency(cents, currency, locale);

  const [text, setText] = useState(() => display(props.value));
  const [isInvalid, setIsInvalid] = useState(false);
  const lastValidValue = useRef(props.value);
  const edited = useRef(false);

  // Re-format when external value changes (controlled component sync)
  useEffect(() => {
    if (props.value !== lastValidValue.current) {
      setText(display(props.value));
      lastValidValue.current = props.value;
    }
  }, [props.value, currency, locale]);

  function handleFocus(_e: FocusEvent<HTMLInputElement>) {
    setIsInvalid(false);
    edited.current = false;
    if (props.value === null || props.value === undefined) {
      setText("");
      return;
    }
    // Strip symbol + grouping so user can edit the raw number, with the separator parseCurrency reads
    const minorUnits = minorUnitsFor(currency, locale);
    const factor = Math.pow(10, minorUnits);
    setText((props.value / factor).toFixed(minorUnits).replace(".", currencyDecimalSeparator(currency, locale)));
  }

  function commit() {
    edited.current = false;
    const trimmed = text.trim();
    if (trimmed === "") {
      if (props.value === null || props.value === undefined) {
        setText("");
        return;
      }
      if (props.required) {
        setIsInvalid(true);
        setText(display(props.value));
        return;
      }
      setIsInvalid(false);
      if (props.onClear !== undefined) {
        props.onClear();
        lastValidValue.current = undefined;
        setText("");
        return;
      }
      props.onChange(0);
      lastValidValue.current = 0;
      setText(display(0));
      return;
    }
    const parsed = parseCurrency(trimmed, currency, locale);
    if (parsed === null) {
      // Unparseable — revert to last valid
      setText(display(lastValidValue.current));
      return;
    }
    setIsInvalid(false);
    props.onChange(parsed);
    lastValidValue.current = parsed;
    setText(display(parsed));
  }

  function handleBlur(_e: FocusEvent<HTMLInputElement>) {
    if (!edited.current) {
      setText(display(props.value));
      return;
    }
    commit();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" && edited.current) commit();
  }

  function handleChange(e: ChangeEvent<HTMLInputElement>) {
    edited.current = true;
    setText(e.target.value);
  }

  return (
    <input
      type="text"
      inputMode="decimal"
      value={text}
      onChange={handleChange}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      className={props.className}
      placeholder={props.placeholder}
      required={props.required}
      id={props.id}
      name={props.name}
      data-testid={props["data-testid"]}
      aria-invalid={props["aria-invalid"]}
      aria-describedby={props["aria-describedby"]}
      data-invalid={isInvalid ? "true" : undefined}
    />
  );
}
