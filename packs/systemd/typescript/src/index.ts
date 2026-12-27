/**
 * @metaobjectsdev/pack-systemd — the systemd pack (ADR-0069): unit files and a deploy script per
 * app for the targets whose platform's `emitter` setting is `systemd`, a server's system units or
 * a workstation's user units. It registers no vocabulary; it reads the delivery pack's estate and
 * the settings file.
 *
 *   import { provider as systemdProvider, systemdFiles } from "@metaobjectsdev/pack-systemd";
 *   export default defineConfig({ providers: [..., systemdProvider], generators: [systemdFiles()] });
 */
import type { MetaDataTypeProvider } from "@metaobjectsdev/metadata";
import { DELIVERY_PROVIDER_ID } from "@metaobjectsdev/pack-delivery";
import { SYSTEMD_PROVIDER_ID } from "./constants.js";

export * from "./constants.js";
export { onCalendar, type Calendar } from "./schedule.js";
export { SystemdError, systemdTree, type HostFile, type SystemdProblem, type SystemdTreeOptions } from "./systemd.js";
export { systemdFiles, type SystemdGeneratorOptions } from "./generators.js";

export const provider: MetaDataTypeProvider = {
  id: SYSTEMD_PROVIDER_ID,
  dependencies: ["metaobjects-core-types", DELIVERY_PROVIDER_ID],
  description: "Systemd on a Linux host: generators only, no vocabulary of its own.",
  registerTypes() {},
};
