// Project-owned generator: writes one TypeScript constant module per `constant.*` node so
// application code and tests import the rule value from generated code rather than retyping it.
import { toSnakeCase, type EmittedFile, type Generator, type TargetOption } from "@metaobjectsdev/codegen-ts";

export function constantsFile(options?: TargetOption): Generator {
  return {
    name: "constants-file",
    ...(options?.target !== undefined && { target: options.target }),
    handEdits: "overwrite",
    generate(ctx): EmittedFile[] {
      const constants = ctx.loadedRoot
        .children()
        .filter((node) => node.type === "constant")
        .sort((a, b) => a.resolutionKey().localeCompare(b.resolutionKey()));

      return constants.map((node) => {
        const literal = node.attr("literal");
        const symbol = toSnakeCase(node.name).toUpperCase();
        const description = node.attr("description");
        const header = typeof description === "string" ? `/** ${description} */\n` : "";
        return {
          path: `constants/${node.name}.ts`,
          sourceNode: node.resolutionKey(),
          content: `${header}export const ${symbol} = ${JSON.stringify(literal)};\n`,
        };
      });
    },
  };
}
