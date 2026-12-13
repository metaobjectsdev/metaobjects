/**
 * @metaobjectsdev/pack-config — the config pack (ADR-0069): settings, secrets and the stores they live in.
 *
 *   import { configProvider, envExampleFile, keyManifestFile, keysAxiTomlFile } from "@metaobjectsdev/pack-config";
 *   export default defineConfig({ providers: [configProvider], generators: [envExampleFile(), ...] });
 */
export { configProvider, configProvider as provider } from "./provider.js";
export * from "./constants.js";
// Holdover until W1 (railway) and CF (cloudflare): the vault nodes and readVaults are read only by those emitters.
export { MetaVault, MetaVaultScope, isVault, isVaultScope } from "./nodes.js";
export {
  ConfigModelError,
  deriveEnvName,
  isSettings,
  misplacedSettingAttrs,
  readSettings,
  readVaults,
  type Setting,
  type SettingsGroup,
  type Vault,
  type VaultScope,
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
