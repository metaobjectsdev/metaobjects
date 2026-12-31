import type { UiControlRef } from "./ui-components.js";

/**
 * A `ref` that puts `value` on a control of the component map, for a value the form library does
 * not hold. The element decides how: radio and checkbox inputs are ticked, every other one is
 * filled, so an app may draw any choice as buttons or as a switch.
 */
export function controlValueRef(value: unknown): UiControlRef {
  return (raw) => {
    const el = raw as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
    if (el === null) return;
    const text = value == null ? "" : String(value);
    if (el.type === "checkbox" || el.type === "radio") {
      const input = el as HTMLInputElement;
      const checked = el.type === "checkbox" ? Boolean(value) : el.value === text;
      if (input.checked !== checked) input.checked = checked;
    } else if (el.value !== text && !(typeof value === "number" && el.value !== "" && Number(el.value) === value)) {
      el.value = text;
    }
  };
}
