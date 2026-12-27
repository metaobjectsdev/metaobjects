import type { EntityFetcher } from "../fetcher.js";
import type { GridExportFormat } from "./define-screens.js";

const MEDIA_TYPES: Readonly<Record<GridExportFormat, string>> = { csv: "text/csv" };

function notAFile(format: GridExportFormat): Error {
  const type = MEDIA_TYPES[format];
  return new Error(
    `The download did not answer ${type}. The list route must serve format=${format}, and the application's fetcher must return the text of an answer that is not JSON.`,
  );
}

/** Ask `fetcher` for the file at `path` and hand it to the browser, named after the route. */
export async function saveExport(fetcher: EntityFetcher, path: string, format: GridExportFormat): Promise<void> {
  const type = MEDIA_TYPES[format];
  let body: unknown;
  try {
    body = await fetcher<unknown>(path, { headers: { Accept: type } });
  } catch (raw) {
    // A fetcher that reads every answer as JSON fails on the first word of the file.
    throw raw instanceof SyntaxError ? notAFile(format) : raw;
  }
  if (typeof body !== "string" && !(body instanceof Blob)) throw notAFile(format);
  const url = URL.createObjectURL(body instanceof Blob ? body : new Blob([body], { type: `${type};charset=utf-8` }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${path.split("?")[0]!.split("/").filter(Boolean).at(-1) ?? "list"}.${format}`;
  document.body.append(link);
  link.click();
  link.remove();
  // The browser reads the address after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
