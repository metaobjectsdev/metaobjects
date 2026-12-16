/**
 * @metaobjectsdev/pack-config — the config pack (ADR-0069): settings, secrets and the stores they live in.
 *
 *   import { configProvider, envExampleFile, keyManifestFile, keysAxiTomlFile } from "@metaobjectsdev/pack-config";
 *   export default defineConfig({ providers: [configProvider], generators: [envExampleFile(), ...] });
 */
export { configProvider, configProvider as provider } from "./provider.js";
export * from "./constants.js";
export {
  ConfigModelError,
  deriveEnvName,
  isSettings,
  misplacedSettingAttrs,
  readSettings,
  type Setting,
  type SettingsGroup,
} from "./settings.js";
export {
  envExampleFile,
  keyManifestFile,
  keysAxiTomlFile,
  renderKeysAxiToml,
  type ConfigGeneratorOptions,
} from "./generators.js";
export {
  SETTINGS_INPUT,
  infisicalPlace,
  loadProjectSettings,
  readStores,
  type InfisicalStore,
  type SecretStore,
  type Stores,
} from "./stores.js";
