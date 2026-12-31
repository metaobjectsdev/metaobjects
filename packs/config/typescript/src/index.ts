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
  appSettingsGroups,
  deriveEnvName,
  isSettings,
  misplacedSettingAttrs,
  readAppSettings,
  readSettings,
  settingEnvName,
  settingEnvText,
  validateSettingValue,
  validateSettingsGroup,
  type AppSetting,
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
  FILE_LOAD_KEYS,
  LOADED_PRODUCTS,
  LOAD_KEYS_SECONDS,
  LoadKeysError,
  PRIVATE_FILE_SH,
  checkedCommand,
  credentialName,
  execCommand,
  hostVariables,
  infisicalAddress,
  infisicalLogin,
  localFileVariable,
  renderStartScript,
  type LoadKey,
  type StartScript,
} from "./load-keys.js";
export {
  SETTINGS_INPUT,
  infisicalPlace,
  loadProjectSettings,
  readStores,
  type InfisicalStore,
  type SecretStore,
  type Stores,
} from "./stores.js";
