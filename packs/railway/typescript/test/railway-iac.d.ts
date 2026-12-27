// What the generated files use of `railway/iac`, written out from the `railway` npm package
// 3.17.0's own types (dist/iac/index.d.ts): the same names, unions and required keys, and none of
// the rest. The package is not a dependency because its install downloads a CLI binary. When
// RAILWAY_SDK_VERSION moves, check this file against the new version's types.
declare module "railway/iac" {
  interface VariableValue {
    readonly variableValue: unique symbol;
  }
  interface SourceConfig {
    readonly sourceConfig: unique symbol;
  }
  interface ResourceNode {
    readonly resourceNode: unique symbol;
  }
  interface VolumeNode extends ResourceNode {
    type: "volume";
  }
  interface ServiceConfig {
    source?: SourceConfig;
    build?: {
      builder?: "NIXPACKS" | "DOCKERFILE" | "RAILPACK" | "HEROKU" | "PAKETO";
      dockerfilePath?: string;
      buildCommand?: string;
      watchPatterns?: string[];
    };
    deploy?: {
      startCommand?: string;
      healthcheckPath?: string;
      healthcheckTimeout?: number;
      restartPolicyType?: "ON_FAILURE" | "ALWAYS" | "NEVER";
      drainingSeconds?: number;
      cronSchedule?: string;
    };
    domains?: (string | { domain: string; port?: number })[];
    replicas?: number | Record<string, number>;
    volumeMounts?: Record<string, VolumeNode>;
    env?: Record<string, string | VariableValue>;
  }
  type Database<V extends string> = ResourceNode & { readonly env: { readonly [K in V]: VariableValue } };
  interface ProjectDefinition {
    readonly projectDefinition: unique symbol;
  }
  type RailwayProgram = (ctx: { environment?: string }) => ProjectDefinition;
  export function defineRailway(program: RailwayProgram): RailwayProgram;
  export function project(name: string, definition: { resources: ResourceNode[] }): ProjectDefinition;
  export function service(name: string, config?: ServiceConfig): ResourceNode;
  export function github(repo: string, options?: { branch?: string; rootDirectory?: string; checkSuites?: boolean }): SourceConfig;
  export function image(name: string): SourceConfig;
  export function postgres(name: string, config?: { region?: string }): Database<"PGHOST" | "PGPORT" | "PGUSER" | "PGPASSWORD" | "PGDATABASE">;
  export function redis(name: string, config?: { region?: string }): Database<"REDISHOST" | "REDISPORT" | "REDISUSER" | "REDISPASSWORD">;
  export function volume(name: string, config?: { sizeMB?: number | null; region?: string | null }): VolumeNode;
  export function preserve(): VariableValue;
}
