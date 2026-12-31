// Cross-port api-docs LAYOUT CONTRACT — TS half (the oracle).
//
// This is the registry-conformance idiom applied to the api-docs page layout:
// a SHARED fixture (repo-root `fixtures/conformance/api-docs-cross-port/`) and a
// committed manifest (`expected-paths.json`) that BOTH the TS and the Java
// api-docs conformance tests assert against. The manifest is the single source
// of truth for where each documented unit's pages land and how the model surface
// and the api surfaces cross-link — in PACKAGE layout, so `acme::shop` folds to
// `acme/shop/...` and the api→model `..` math (4 levels up) is exercised.
//
// The model pages themselves are no longer emitted in TypeScript (the docs Markdown generator
// was removed in 1.3.0), so the model → api hrefs are derived by the same relative-path math
// the other surfaces use, which is what the committed manifest already records; the api pages
// and their back-links to the model placement are still the real emit.
//
// The manifest is DERIVED FROM THE REAL TS EMIT (this port is the oracle). It is
// generated once via `UPDATE_CONTRACT=1 bun test <this file>` (a golden-update
// flag), inspected, and committed. On a normal run the test ASSERTS the live
// emit against the committed file — the committed manifest is the contract Java
// will also assert against, so its values are the real, math-correct paths/hrefs.

import { describe, expect, it } from "bun:test";
import { proveTogether } from "@metaobjectsdev/conformance/proof";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix as posixPath } from "node:path";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import type { GenContext } from "../../src/generator.js";
import { apiDocsFile } from "../../src/generators/api-docs-file.js";
import type { OutputLayout } from "../../src/import-path.js";
import { buildPkMap } from "../../src/pk-resolver.js";
import { buildRelationMap } from "../../src/relation-resolver.js";
import { makeRenderContext } from "../../src/render-context.js";

// Walk UP from this test file's dir until we find a dir containing BOTH
// fixtures/ and server/ — that's the repo root (same strategy as
// generator-registry-conformance.test.ts). No hardcoded absolute paths.
function findRepoRoot(start: string): string {
	let dir = start;
	while (true) {
		if (existsSync(join(dir, "fixtures")) && existsSync(join(dir, "server"))) {
			return dir;
		}
		const parent = dirname(dir);
		if (parent === dir) {
			throw new Error(
				"Could not locate repo root (dir containing fixtures/ and server/)",
			);
		}
		dir = parent;
	}
}

const repoRoot = findRepoRoot(import.meta.dir);
const fixtureDir = join(
	repoRoot,
	"fixtures",
	"conformance",
	"api-docs-cross-port",
);
const inputDir = join(fixtureDir, "input");
const manifestPath = join(fixtureDir, "expected-paths.json");

const LAYOUT: OutputLayout = "package";
const API_TS_SUBDIR = "api/ts";
const API_JAVA_SUBDIR = "api/java";
const API_CSHARP_SUBDIR = "api/csharp";
const API_PYTHON_SUBDIR = "api/python";
const API_KOTLIN_SUBDIR = "api/kotlin";

interface Emitted {
	path: string;
	content: string;
}

interface ManifestUnit {
	node: string;
	modelPath: string;
	apiTsPath: string;
	apiJavaPath: string;
	apiCsharpPath: string;
	apiPythonPath: string;
	apiKotlinPath: string;
	modelToApiTs: string;
	modelToApiJava: string;
	modelToApiCsharp: string;
	modelToApiPython: string;
	modelToApiKotlin: string;
	apiTsToModel: string;
	apiJavaToModel: string;
	apiCsharpToModel: string;
	apiPythonToModel: string;
	apiKotlinToModel: string;
}

interface Manifest {
	$comment: string;
	layout: string;
	apiTsSubDir: string;
	apiJavaSubDir: string;
	apiCsharpSubDir: string;
	apiPythonSubDir: string;
	apiKotlinSubDir: string;
	units: ManifestUnit[];
}

function makeCtx(
	root: Awaited<ReturnType<MetaDataLoader["load"]>>["root"],
	projectRoot: string,
): GenContext {
	const renderContext = makeRenderContext({
		dialect: "sqlite",
		loadedRoot: root,
		outDir: "/tmp",
		dbImport: "~/db",
		pkMap: buildPkMap(root),
		relationMap: buildRelationMap(root),
		outputLayout: LAYOUT,
	});
	return {
		entities: root.objects(),
		loadedRoot: root,
		matches: () => true,
		config: {
			outDir: "/tmp",
			extStyle: "none",
			dbImport: "~/db",
			dialect: "sqlite",
			outputLayout: LAYOUT,
		} as never,
		renderContext,
		warn: () => {},
		projectRoot,
	};
}

async function loadFixture() {
	const inputFiles = readdirSync(inputDir).filter((f) => f.endsWith(".json"));
	const sources = inputFiles.map(
		(f) =>
			new InMemoryStringSource(readFileSync(join(inputDir, f), "utf-8"), {
				id: f,
				format: "json",
			}),
	);
	const res = await new MetaDataLoader().load(sources);
	expect(res.errors, "fixture load errors").toEqual([]);
	return res.root;
}

/** Emit the api/ts surface (PACKAGE layout), and name the units that are objects: a
 *  template's model page carries no api links, so its model → api href is empty. */
async function emit(): Promise<{ files: Emitted[]; objectNodes: Set<string> }> {
	const root = await loadFixture();
	const ctx = makeCtx(root, inputDir);
	const files = (await apiDocsFile({
		subDir: API_TS_SUBDIR,
		modelSurface: true,
	}).generate(ctx)) as Emitted[];
	return { files, objectNodes: new Set(root.objects().map((o) => o.name)) };
}

// ── Link extraction (parse `[label](href)` lines) ────────────────────────────

const MD_LINK_LABELLED = (label: string): RegExp =>
	new RegExp(`\\[${label}\\]\\(([^)\\s]+)\\)`);

/** From an api page, pull the model back-link out of the
 *  `**Model / metadata:** [<node>](..)` line. */
function apiModelRef(content: string, node: string): string | undefined {
	return content.match(MD_LINK_LABELLED(node))?.[1];
}

// ── Build the manifest from the real emit (oracle) ───────────────────────────

/** Resolve a relative href against the FROM file's directory (posix). */
function resolveHref(fromPath: string, href: string): string {
	return posixPath.normalize(posixPath.join(posixPath.dirname(fromPath), href));
}

async function buildManifest(): Promise<Manifest> {
	const { files, objectNodes } = await emit();

	// Every api/ts per-unit page (excludes README / AGENT-API) names a documented
	// unit. The page path is `api/ts/<pkgPath>/<Node>.md`.
	const apiTsUnitFiles = files.filter(
		(f) =>
			f.path.startsWith(`${API_TS_SUBDIR}/`) &&
			f.path.endsWith(".md") &&
			!f.path.endsWith("/README.md") &&
			!f.path.endsWith("/AGENT-API.md"),
	);

	const units: ManifestUnit[] = apiTsUnitFiles
		.map((apiTsFile): ManifestUnit => {
			const apiTsPath = apiTsFile.path;
			// Same placement under each surface root (the page placement is
			// surface-agnostic; only the prefix differs).
			const placement = apiTsPath.slice(API_TS_SUBDIR.length + 1);
			const node = placement.slice(
				placement.lastIndexOf("/") + 1,
				-".md".length,
			);
			const modelPath = placement;
			const apiJavaPath = `${API_JAVA_SUBDIR}/${placement}`;

			// model → api hrefs: an object's model page links each surface; a template's
			// model page carries no api links.
			const isObject = objectNodes.has(node);

			// api/ts → model back-link off the api page's `Model / metadata` line.
			const apiTsToModel = apiModelRef(apiTsFile.content, node);

			// api/java → model: TS does not emit api/java, but the math is identical
			// (api/java page sits at the same placement under api/java). Compute it the
			// same way the live api page does: relative path from the api page dir to
			// the model page (which is `<depth> × ..` then the placement).
			const apiJavaToModel = posixPath.relative(
				posixPath.dirname(apiJavaPath),
				modelPath,
			);
			// model → api/java: relative path from the model page dir to the api/java
			// page (the rule apiSurfaceHref in docs-paths.ts uses).
			const modelToApiJava = (() => {
				const rel = posixPath.relative(
					posixPath.dirname(modelPath),
					apiJavaPath,
				);
				return rel.startsWith(".") ? rel : `./${rel}`;
			})();

			// Surfaces TS does not emit (csharp/python/kotlin) share the placement;
			// only the subdir prefix differs, so the cross-link math is identical to
			// api/java. Each port's own runner verifies its surface against these.
			const derivedSurface = (subDir: string) => {
				const apiPath = `${subDir}/${placement}`;
				const toModel = posixPath.relative(
					posixPath.dirname(apiPath),
					modelPath,
				);
				const rel = posixPath.relative(
					posixPath.dirname(modelPath),
					apiPath,
				);
				const fromModel = rel.startsWith(".") ? rel : `./${rel}`;
				return { apiPath, toModel, fromModel };
			};
			const ts = derivedSurface(API_TS_SUBDIR);
			const cs = derivedSurface(API_CSHARP_SUBDIR);
			const py = derivedSurface(API_PYTHON_SUBDIR);
			const kt = derivedSurface(API_KOTLIN_SUBDIR);

			return {
				node,
				modelPath,
				apiTsPath,
				apiJavaPath,
				apiCsharpPath: cs.apiPath,
				apiPythonPath: py.apiPath,
				apiKotlinPath: kt.apiPath,
				modelToApiTs: isObject ? ts.fromModel : "",
				modelToApiJava,
				modelToApiCsharp: cs.fromModel,
				modelToApiPython: py.fromModel,
				modelToApiKotlin: kt.fromModel,
				apiTsToModel: apiTsToModel ?? "",
				apiJavaToModel,
				apiCsharpToModel: cs.toModel,
				apiPythonToModel: py.toModel,
				apiKotlinToModel: kt.toModel,
			};
		})
		.sort((a, b) => a.node.localeCompare(b.node));

	return {
		$comment:
			"Cross-port api-docs layout contract; TS and Java api-docs conformance both assert against this. Layout: package.",
		layout: LAYOUT,
		apiTsSubDir: API_TS_SUBDIR,
		apiJavaSubDir: API_JAVA_SUBDIR,
		apiCsharpSubDir: API_CSHARP_SUBDIR,
		apiPythonSubDir: API_PYTHON_SUBDIR,
		apiKotlinSubDir: API_KOTLIN_SUBDIR,
		units,
	};
}

// One-time generation aid: `UPDATE_CONTRACT=1 bun test <this file>` writes the
// manifest from the real emit, to be inspected + committed. Normal runs assert.
if (process.env.UPDATE_CONTRACT === "1") {
	const manifest = await buildManifest();
	writeFileSync(
		manifestPath,
		`${JSON.stringify(manifest, null, 2)}\n`,
		"utf-8",
	);
	// eslint-disable-next-line no-console
	console.log(`wrote ${manifestPath}`);
}

const manifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as Manifest;

describe("api-docs cross-port layout contract (TS oracle)", () => {
	const prove = proveTogether("conformance/api-docs-cross-port", 2 + manifest.units.length);

	it("manifest declares package layout + all five api subDirs", () => {
		expect(manifest.layout).toBe(LAYOUT);
		expect(manifest.apiTsSubDir).toBe(API_TS_SUBDIR);
		expect(manifest.apiJavaSubDir).toBe(API_JAVA_SUBDIR);
		expect(manifest.apiCsharpSubDir).toBe(API_CSHARP_SUBDIR);
		expect(manifest.apiPythonSubDir).toBe(API_PYTHON_SUBDIR);
		expect(manifest.apiKotlinSubDir).toBe(API_KOTLIN_SUBDIR);
		expect(manifest.units.length).toBeGreaterThan(0);
		prove();
	});

	it("the live TS emit matches the committed contract", async () => {
		const live = await buildManifest();
		expect(live.units).toEqual(manifest.units);
		prove();
	});

	// Per-unit assertions against the COMMITTED manifest (the contract).
	describe("per-unit pages + cross-links exist where the contract says", () => {
		// Emit lazily, once, shared across the per-unit cases.
		let byPath: Map<string, Emitted> | undefined;

		for (const unit of manifest.units) {
			it(`${unit.node}: pages land + links resolve per contract`, async () => {
				if (byPath === undefined) {
					byPath = new Map((await emit()).files.map((f) => [f.path, f]));
				}

				// The api/ts page exists at apiTsPath.
				const apiTsFile = byPath.get(unit.apiTsPath);
				expect(apiTsFile, `api/ts page ${unit.apiTsPath}`).toBeDefined();

				// Object model pages link each api surface (template model pages don't).
				const isEntity = unit.modelToApiTs !== "";

				// api/ts page's model back-link == apiTsToModel.
				const back = apiModelRef(apiTsFile!.content, unit.node);
				expect(back, `${unit.node} api/ts→model`).toBe(unit.apiTsToModel);

				// Resolving modelToApiTs from modelPath's dir lands on apiTsPath.
				if (isEntity) {
					expect(
						resolveHref(unit.modelPath, unit.modelToApiTs),
						`${unit.node} model→api/ts resolves to apiTsPath`,
					).toBe(unit.apiTsPath);
				}
				// Resolving apiTsToModel from apiTsPath's dir lands on modelPath.
				expect(
					resolveHref(unit.apiTsPath, unit.apiTsToModel),
					`${unit.node} api/ts→model resolves to modelPath`,
				).toBe(unit.modelPath);
				// And the api/java math is self-consistent too (Java will emit these).
				expect(
					resolveHref(unit.apiJavaPath, unit.apiJavaToModel),
					`${unit.node} api/java→model resolves to modelPath`,
				).toBe(unit.modelPath);
				prove();
			});
		}
	});
});
