// The `splitFormLibrary` project setting: a generated file that needs no form imports
// `@metaobjectsdev/react/record`, so the page it is on does not load the form library.
//
// The runner applies it to every generator's output, ejected and app-written ones included.

const MAIN_ENTRY = "@metaobjectsdev/react";
const LIGHT_ENTRY = `${MAIN_ENTRY}/record`;

/**
 * What the main entry exports and the light one does not. A file that imports any of these keeps
 * the main entry. Held equal to the package's own entries by codegen-ts-react's
 * `test/split-form-library.test.ts`.
 */
export const REACT_FORM_ENTRY_NAMES: ReadonlySet<string> = new Set([
  "useEntityForm", "numberValueAs", "booleanValueAs", "arrayValueAs",
  "EntityFieldMeta", "EntityGroupEntryMeta", "EntityGroupMeta", "EntityMeta",
  "BoundInputProps", "InputAccessor", "UseEntityFormOptions", "UseEntityFormReturn",
  "ReferencePickerField", "useWholeEntityForm", "SafeParseableSchema", "ReferencePickerFieldProps",
  "FormScreensSource", "FormSectionContext", "FormSectionRenderer", "JoinedSectionConfig",
  "WholeFormConfig", "WholeFormOptions", "JoinedSectionState", "PartialSaveState",
  "FormConflictState", "WholeEntityFormResult",
  "MetaForm", "createMetaActionForm", "MetaFormProps",
  "MetaRecord", "MetaRecordProps",
]);

const MAIN_ENTRY_IMPORT = new RegExp(`^(import (?:type )?\\{([^}]*)\\} from )"${MAIN_ENTRY}";`, "gm");

/** `content` with each import from the main entry moved to the light one when that has every name. */
export function withLightReactImports(content: string): string {
  return content.replace(MAIN_ENTRY_IMPORT, (whole, head: string, list: string) => {
    const names = list.split(",").map((part) => part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]!);
    return names.some((name) => REACT_FORM_ENTRY_NAMES.has(name)) ? whole : `${head}"${LIGHT_ENTRY}";`;
  });
}
