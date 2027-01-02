package com.metaobjects.requirement;

import com.metaobjects.MetaData;
import com.metaobjects.MetaRoot;
import com.metaobjects.attr.MetaAttribute;
import com.metaobjects.config.DependencySet;
import com.metaobjects.config.RulesSettings;
import com.metaobjects.documentation.DocumentationConstants;
import com.metaobjects.io.util.IOUtil;
import com.metaobjects.library.LibrarySources;
import com.metaobjects.loader.ValidationPhase;
import com.metaobjects.object.MetaObject;
import com.metaobjects.source.MetaSource;
import com.metaobjects.validation.SymbolTable;

import com.metaobjects.renames.RenamedFrom;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.UnaryOperator;

/**
 * The requirement gate ({@code verify}): reads the {@code requirement.*} nodes of a loaded
 * model and reports what the loader cannot (ADR-0057).
 *
 * <p>Java port of the TypeScript reference, {@code requirement-check.ts}. The codes, their
 * conditions, their ORDER and their message text are copied from it, and the shared
 * {@code fixtures/requirement-check-conformance/} corpus holds this port to it. The loader
 * owns the {@code @status} enum, the required attributes and the child rules; this class
 * owns {@code @implementedBy} resolution, whose severity depends on {@code @status}, and
 * the rules that need the whole ledger.</p>
 *
 * <p>What a clean run proves is referential integrity. It never proves that a status is
 * true or that a claimed node implements the requirement claiming it.</p>
 */
public final class RequirementCheck {

    private RequirementCheck() {}

    public enum Severity { ERROR, WARN }

    /**
     * One finding. {@code path} is the subject's address, the dotted chain of requirement
     * names with no package, or {@code null} when the subject is an entity (coverage).
     */
    public record Diagnostic(Severity severity, String code, String path, String message) {}

    /** A requirement paired with its ADDRESS: the dotted chain of requirement names from the root. */
    public record Addressed(MetaRequirement node, String path) {}

    public enum VerificationStatus { VERIFIED, FAILED, SKIPPED, MISSING }

    public record VerificationState(VerificationStatus status, List<String> ids,
                                    Map<String, List<String>> sharedKeys) {}

    private record GrainIdentities(List<RequirementTestIdentities.Identity> concern,
                                   List<RequirementTestIdentities.Identity> member) {}

    /**
     * @param measureCoverage force coverage on or off; {@code null} derives it from who authored
     *                        the requirements (see {@code projectOwned})
     * @param requireImplementers the strict switch: raise {@link #WARN_REQUIREMENT_NOTHING_IMPLEMENTS}
     *                            to an error
     * @param requirementsMissing {@code verify.requirements.missing}; {@code null} reads as the
     *                            default, {@code warn}
     * @param testResults merged JUnit XML test outcomes, or {@code null} when none were supplied
     * @param requireVerified raise {@link #WARN_REQUIREMENT_LIVE_NOT_VERIFIED} to an error
     * @param levels {@code verify.requirements.levels}; {@code null} reads as the default, {@code optional}
     * @param levelOne {@code verify.requirements.levelOne}; {@code null} counts nothing
     * @param answered {@code verify.requirements.answered}; {@code null} reads as none
     */
    public record Options(Boolean measureCoverage, boolean requireImplementers,
                          RulesSettings.RequirementsMissing requirementsMissing,
                          Map<String, RequirementResults.Outcome> testResults,
                          boolean requireVerified,
                          RulesSettings.RequirementsLevels levels, Long levelOne, List<String> answered) {
        /** The options a project's settings decide, beside what the command line asked for. */
        public static Options of(RulesSettings settings, boolean requireImplementers,
                                 Map<String, RequirementResults.Outcome> testResults, boolean requireVerified) {
            return new Options(null, requireImplementers, settings.requirementsMissing(), testResults, requireVerified,
                settings.requirementsLevels(), settings.requirementsLevelOne(), settings.requirementsAnswered());
        }

        public Options(Boolean measureCoverage, boolean requireImplementers,
                       RulesSettings.RequirementsMissing requirementsMissing,
                       Map<String, RequirementResults.Outcome> testResults, boolean requireVerified) {
            this(measureCoverage, requireImplementers, requirementsMissing, testResults, requireVerified,
                null, null, null);
        }

        public Options(Boolean measureCoverage, boolean requireImplementers) {
            this(measureCoverage, requireImplementers, RulesSettings.RequirementsMissing.WARN, null, false);
        }

        public Options(Boolean measureCoverage, boolean requireImplementers,
                       RulesSettings.RequirementsMissing requirementsMissing) {
            this(measureCoverage, requireImplementers, requirementsMissing, null, false);
        }
    }

    /**
     * What one run computes once and both the gate and the summary read, so the printed
     * summary cannot disagree with the diagnostics beneath it. {@code projectOwned} holds the
     * addressed requirements that are the PROJECT's, not a shipped library's and not a
     * dependency's; {@code levels} and {@code levelOne} look at those only.
     */
    public record Scan(List<Addressed> addressed, Set<String> claimedObjects, boolean measureCoverage,
                       boolean requireImplementers, SymbolTable symbols,
                       RulesSettings.RequirementsMissing requirementsMissing,
                       Map<MetaRequirement, Integer> estateLinks,
                       Map<String, RequirementResults.Outcome> testResults,
                       boolean requireVerified,
                       Map<MetaRequirement, VerificationState> verificationByReq,
                       RulesSettings.RequirementsLevels levels, Long levelOne, List<String> answered,
                       Set<MetaRequirement> projectOwned) {}

    /**
     * Counts behind the summary line printed on every run, clean or not.
     * {@code entitiesTotal} and {@code entitiesClaimed} are {@code null} when coverage was
     * not measured: absence is the honest reading of "this project authored no requirement".
     */
    public record Summary(int total, int functional, int architectural, Map<String, Integer> byStatus,
                          int undecided, int deferredUntracked, Integer entitiesClaimed, Integer entitiesTotal,
                          int liveLinked, boolean verificationMeasured, int untouchedStubs,
                          Integer liveVerified, Integer liveNotVerified, Integer liveFailed,
                          Integer liveSkipped, Integer liveMissing) {}

    public static final String ERR_REQUIREMENT_LINK_ABOVE_FLOOR = "ERR_REQUIREMENT_LINK_ABOVE_FLOOR";
    public static final String ERR_REQUIREMENT_DANGLING_REF = "ERR_REQUIREMENT_DANGLING_REF";
    public static final String ERR_REQUIREMENT_BAD_LEVEL = "ERR_REQUIREMENT_BAD_LEVEL";
    public static final String ERR_REQUIREMENT_LEVEL_NESTING = "ERR_REQUIREMENT_LEVEL_NESTING";
    public static final String ERR_REQUIREMENT_NO_LEVEL = "ERR_REQUIREMENT_NO_LEVEL";
    public static final String ERR_REQUIREMENT_NO_LEVEL_ONE = "ERR_REQUIREMENT_NO_LEVEL_ONE";
    public static final String ERR_REQUIREMENT_L5_WITHOUT_L4 = "ERR_REQUIREMENT_L5_WITHOUT_L4";
    public static final String ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE = "ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE";
    public static final String ERR_REQUIREMENT_UNANSWERED = "ERR_REQUIREMENT_UNANSWERED";
    public static final String ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS = "ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS";
    public static final String WARN_REQUIREMENT_OBJECT_UNCLAIMED = "WARN_REQUIREMENT_OBJECT_UNCLAIMED";
    public static final String WARN_REQUIREMENT_DISPOSITION_NOT_APPLICABLE = "WARN_REQUIREMENT_DISPOSITION_NOT_APPLICABLE";
    public static final String WARN_REQUIREMENT_DEFERRED_UNTRACKED = "WARN_REQUIREMENT_DEFERRED_UNTRACKED";
    public static final String WARN_REQUIREMENT_NOTHING_IMPLEMENTS = "WARN_REQUIREMENT_NOTHING_IMPLEMENTS";
    public static final String WARN_REQUIREMENT_LIVE_NOT_VERIFIED = "WARN_REQUIREMENT_LIVE_NOT_VERIFIED";
    public static final String WARN_REQUIREMENT_LEDGER_EMPTY = "WARN_REQUIREMENT_LEDGER_EMPTY";

    /**
     * Severity of the object-coverage gate. It stays a warning: on a real estate with a single
     * requirement it reports every entity, and at error a project adopting requirements
     * incrementally would fail its first verify after authoring one entry.
     */
    public static final Severity OBJECT_COVERAGE_SEVERITY = Severity.WARN;

    // ------------------------------------------------------------------
    // the walk
    // ------------------------------------------------------------------

    /**
     * Every {@code requirement.*} node in the tree, at any nesting depth, each with its dotted
     * path. Hierarchy IS nesting, so this is a walk. It descends through EVERY node, not only
     * through requirements: a requirement somewhere the child rules did not anticipate is still
     * gated, which is the fail-closed direction for a gate. Only a requirement contributes a
     * path segment.
     */
    public static List<Addressed> collectAddressed(MetaRoot root) {
        List<Addressed> out = new ArrayList<>();
        walk(root, "", out);
        return out;
    }

    private static void walk(MetaData node, String prefix, List<Addressed> out) {
        for (MetaData c : RequirementClaims.structuralChildren(node)) {
            boolean isReq = MetaRequirement.TYPE_REQUIREMENT.equals(c.getType());
            // The bare name: a root-level node's getName() is package-qualified in this port.
            String path = isReq ? (prefix.isEmpty() ? c.getShortName() : prefix + "." + c.getShortName()) : prefix;
            if (isReq) out.add(new Addressed((MetaRequirement) c, path));
            walk(c, path, out);
        }
    }

    /**
     * The package a requirement resolves references in: its own, else the package of the nearest
     * enclosing node that carries one (nested nodes carry bare names, so the declaring root-level
     * node holds the file's package), else {@code ""}.
     */
    public static String effectivePackage(MetaData node) {
        for (MetaData n = node; n != null && !(n instanceof MetaRoot); n = n.getParent()) {
            String pkg = n.getPackage();
            if (pkg != null && !pkg.isEmpty()) return pkg;
        }
        return "";
    }

    // ------------------------------------------------------------------
    // the scan
    // ------------------------------------------------------------------

    public static Scan scan(MetaRoot root, Options options) {
        List<Addressed> addressed = collectLedger(root);
        SymbolTable symbols = SymbolTable.build(root);
        Set<MetaRequirement> projectOwned = projectOwned(addressed, root.getDependencySet());
        boolean measure = options.measureCoverage() != null ? options.measureCoverage() : !projectOwned.isEmpty();
        Map<MetaRequirement, Integer> estateLinks = collectEstateTypedLinkCounts(root);
        Map<MetaRequirement, VerificationState> verificationByReq = options.testResults() != null
            ? verificationStates(root, options.testResults())
            : new IdentityHashMap<>();
        return new Scan(addressed, claimedObjectKeys(root, symbols, addressed), measure,
            options.requireImplementers(), symbols,
            options.requirementsMissing() != null ? options.requirementsMissing() : RulesSettings.RequirementsMissing.WARN,
            estateLinks, options.testResults(), options.requireVerified(), verificationByReq,
            options.levels() != null ? options.levels() : RulesSettings.RequirementsLevels.OPTIONAL,
            options.levelOne(), options.answered() != null ? options.answered() : List.of(), projectOwned);
    }

    /** True when a requirement is a live L4/L5 functional requirement subject to test-result verification. */
    public static boolean isVerifiableLiveRequirement(MetaRequirement req) {
        Integer level = req.getLevel();
        return !req.isArchitectural()
            && MetaRequirement.STATUS_LIVE.equals(req.getStatus())
            && level != null
            && level >= MetaRequirement.LINK_FLOOR_LEVEL;
    }

    /**
     * Collect typed ref-facet links between requirements and non-requirement nodes (outgoing
     * {@code requirement.* -> non-requirement} and incoming {@code non-requirement -> requirement.*}).
     * Requirement-to-requirement references (such as {@code @supersededBy}) are excluded.
     */
    private static Map<MetaRequirement, Integer> collectEstateTypedLinkCounts(MetaRoot root) {
        Map<MetaRequirement, Integer> counts = new IdentityHashMap<>();
        walkEstateLinks(root, counts);
        return counts;
    }

    private static void walkEstateLinks(MetaData node, Map<MetaRequirement, Integer> counts) {
        if (!(node instanceof MetaRoot)) {
            boolean sourceIsReq = node instanceof MetaRequirement;
            Set<String> seenAttrNames = new HashSet<>();
            Set<MetaData> seenSupers = Collections.newSetFromMap(new IdentityHashMap<>());
            for (MetaData cur = node; cur != null && seenSupers.add(cur); cur = cur.hasSuperData() ? cur.getSuperData() : null) {
                // ADR-0039: own — walking the super chain to implement resolving attribute lookup.
                for (MetaAttribute<?> attr : cur.getMetaAttrs(false)) {
                    if (!seenAttrNames.add(attr.getName())) continue;
                    Object resolved = attr.getResolvedTarget();
                    if (resolved == null) continue;
                    if (resolved instanceof MetaData target) {
                        recordEstateLink(node, sourceIsReq, target, counts);
                    } else if (resolved instanceof List<?> list) {
                        for (Object item : list) {
                            if (item instanceof MetaData target) {
                                recordEstateLink(node, sourceIsReq, target, counts);
                            }
                        }
                    }
                }
            }
        }
        for (MetaData child : RequirementClaims.structuralChildren(node)) {
            walkEstateLinks(child, counts);
        }
    }

    private static void recordEstateLink(MetaData source, boolean sourceIsReq, MetaData target,
                                         Map<MetaRequirement, Integer> counts) {
        boolean targetIsReq = target instanceof MetaRequirement;
        if (sourceIsReq && !targetIsReq) {
            counts.merge((MetaRequirement) source, 1, Integer::sum);
        } else if (!sourceIsReq && targetIsReq) {
            counts.merge((MetaRequirement) target, 1, Integer::sum);
        }
    }

    private static GrainIdentities identitiesByGrain(RequirementTestIdentities.Walked walked) {
        return new GrainIdentities(
            identitiesOf(walked, RequirementTestIdentities.Grain.CONCERN),
            identitiesOf(walked, RequirementTestIdentities.Grain.MEMBER));
    }

    private static List<RequirementTestIdentities.Identity> identitiesOf(
            RequirementTestIdentities.Walked walked, RequirementTestIdentities.Grain grain) {
        return RequirementTestIdentities.units(walked, grain).keySet().stream()
            .map(unit -> RequirementTestIdentities.identity(walked, unit))
            .toList();
    }

    /** Verification state of every live L4/L5 functional requirement in the ledger. */
    private static Map<MetaRequirement, VerificationState> verificationStates(
            MetaRoot root, Map<String, RequirementResults.Outcome> testResults) {
        List<RequirementTestIdentities.Walked> walked = RequirementTestIdentities.walk(root);
        Map<MetaRequirement, GrainIdentities> grainsByReq = new IdentityHashMap<>();
        Map<String, Set<String>> keyOwners = new HashMap<>();
        for (RequirementTestIdentities.Walked w : walked) {
            String fqn = RequirementTestIdentities.addressOf(w.view().pkg(), w.view().path());
            GrainIdentities grains = identitiesByGrain(w);
            grainsByReq.put(w.node(), grains);
            for (List<RequirementTestIdentities.Identity> set : List.of(grains.concern(), grains.member())) {
                for (RequirementTestIdentities.Identity identity : set) {
                    keyOwners.computeIfAbsent(identity.witnessKey(), k -> new HashSet<>()).add(fqn);
                }
            }
        }
        Map<MetaRequirement, VerificationState> states = new IdentityHashMap<>();
        for (RequirementTestIdentities.Walked w : walked) {
            if (!isVerifiableLiveRequirement(w.node())) continue;
            String fqn = RequirementTestIdentities.addressOf(w.view().pkg(), w.view().path());
            states.put(w.node(),
                evaluateRequirementResults(fqn, grainsByReq.get(w.node()), testResults, keyOwners));
        }
        return states;
    }

    private static VerificationState evaluateRequirementResults(
            String fqn, GrainIdentities grains,
            Map<String, RequirementResults.Outcome> testResults, Map<String, Set<String>> keyOwners) {
        if (allPassed(grains.concern(), testResults, keyOwners)
                || allPassed(grains.member(), testResults, keyOwners)) {
            return new VerificationState(VerificationStatus.VERIFIED, List.of(), Map.of());
        }
        boolean reportMember =
            grains.member().stream().anyMatch(i -> outcomeOf(i, testResults, keyOwners) != null)
                && grains.concern().stream().allMatch(i -> outcomeOf(i, testResults, keyOwners) == null);
        List<RequirementTestIdentities.Identity> reported =
            new ArrayList<>(reportMember ? grains.member() : grains.concern());
        reported.sort((a, b) -> a.id().compareTo(b.id()));

        List<String> failedIds = new ArrayList<>();
        List<String> skippedIds = new ArrayList<>();
        List<String> missingIds = new ArrayList<>();
        Map<String, List<String>> sharedKeys = new LinkedHashMap<>();
        for (RequirementTestIdentities.Identity identity : reported) {
            if (isShared(identity, keyOwners) && !testResults.containsKey(identity.id())) {
                sharedKeys.put(identity.witnessKey(), keyOwners.get(identity.witnessKey()).stream()
                    .filter(owner -> !owner.equals(fqn))
                    .sorted()
                    .toList());
            }
            RequirementResults.Outcome outcome = outcomeOf(identity, testResults, keyOwners);
            if (outcome == RequirementResults.Outcome.PASSED) continue;
            if (outcome == RequirementResults.Outcome.FAILED) failedIds.add(identity.id());
            else if (outcome == RequirementResults.Outcome.SKIPPED) skippedIds.add(identity.id());
            else missingIds.add(identity.id());
        }
        if (!failedIds.isEmpty()) {
            return new VerificationState(VerificationStatus.FAILED, List.copyOf(failedIds), sharedKeys);
        }
        if (!skippedIds.isEmpty()) {
            return new VerificationState(VerificationStatus.SKIPPED, List.copyOf(skippedIds), sharedKeys);
        }
        return new VerificationState(VerificationStatus.MISSING, List.copyOf(missingIds), sharedKeys);
    }

    private static boolean isShared(RequirementTestIdentities.Identity identity,
                                    Map<String, Set<String>> keyOwners) {
        return keyOwners.get(identity.witnessKey()).size() > 1;
    }

    private static RequirementResults.Outcome outcomeOf(
            RequirementTestIdentities.Identity identity,
            Map<String, RequirementResults.Outcome> testResults, Map<String, Set<String>> keyOwners) {
        RequirementResults.Outcome byId = testResults.get(identity.id());
        RequirementResults.Outcome byKey =
            isShared(identity, keyOwners) ? null : testResults.get(identity.witnessKey());
        return byKey == null ? byId : RequirementResults.merge(byId, byKey);
    }

    private static boolean allPassed(List<RequirementTestIdentities.Identity> identities,
                                     Map<String, RequirementResults.Outcome> testResults,
                                     Map<String, Set<String>> keyOwners) {
        return identities.stream()
            .allMatch(i -> outcomeOf(i, testResults, keyOwners) == RequirementResults.Outcome.PASSED);
    }

    /**
     * The requirements the ADOPTER authored. Two answers hang on it: object coverage is measured
     * when there is any, and the level settings ({@code verify.requirements.levels},
     * {@code levelOne}) look at these only. A library ships its own ledger, and without this, opting into a library would switch the unclaimed-entity gate on across a
     * project that has never written a requirement. Provenance is the library's declared
     * PACKAGE. An overlay on a library requirement stays in the library's package and does not
     * activate coverage.
     */
    private static Set<MetaRequirement> projectOwned(List<Addressed> addressed, DependencySet dependencies) {
        Set<String> libraryPackages = LibrarySources.libraryPackages();
        Set<MetaRequirement> out = Collections.newSetFromMap(new IdentityHashMap<>());
        for (Addressed a : addressed) {
            String pkg = effectivePackage(a.node());
            if (libraryPackages.contains(pkg)) continue;
            // FR-023: a dependency's requirement, inherited or not, is the publisher's design for
            // the same reason a library's is, and cannot switch coverage on either.
            if (dependencies.imported(RequirementTestIdentities.addressOf(pkg, a.path()))) continue;
            out.add(a.node());
        }
        return out;
    }

    /**
     * The requirements that are this project's ledger: every loaded requirement but a
     * dependency's that {@code requirements.inherit} does not name ({@link DependencySet#inLedger},
     * read from the dependency set the loader put on the root). One left out is still loaded, so
     * an overlay of it resolves, and nothing here or in the requirement-tests generators addresses it.
     */
    public static List<Addressed> collectLedger(MetaRoot root) {
        DependencySet dependencies = root.getDependencySet();
        List<Addressed> out = new ArrayList<>();
        for (Addressed a : collectAddressed(root)) {
            if (dependencies.inLedger(RequirementTestIdentities.addressOf(effectivePackage(a.node()), a.path()))) {
                out.add(a);
            }
        }
        return out;
    }

    /**
     * Resolution keys of every object claimed by a requirement. Shared by the gate and the
     * summary. A PLANNED requirement never contributes. An ARCHITECTURAL claim also covers every
     * root-level object whose resolved super chain reaches the owner; a functional claim does not.
     */
    private static Set<String> claimedObjectKeys(MetaRoot root, SymbolTable symbols, List<Addressed> addressed) {
        Set<String> claimed = new HashSet<>();
        for (Addressed a : addressed) {
            MetaRequirement req = a.node();
            if (req.isPlanned()) continue;
            String referrerPkg = effectivePackage(req);
            for (String ref : req.getImplementedBy()) {
                RequirementClaims.MemberRef split = RequirementClaims.splitMemberRef(ref);
                MetaData node = RequirementClaims.resolveClaimTarget(root, symbols, split.owner(), referrerPkg);
                if (node == null) continue;
                if (!split.path().isEmpty() && RequirementClaims.resolveMember(node, split.path()) == null) continue;
                claimed.add(node.getName());
                if (req.isArchitectural()) claimed.addAll(subtypesOf(root, node));
            }
        }
        return claimed;
    }

    /** Resolution keys of every root-level object whose RESOLVED super chain reaches {@code ancestor}. */
    private static List<String> subtypesOf(MetaRoot root, MetaData ancestor) {
        List<String> out = new ArrayList<>();
        for (MetaData cand : RequirementClaims.structuralChildren(root)) {
            if (!MetaObject.TYPE_OBJECT.equals(cand.getType()) || cand == ancestor) continue;
            Set<MetaData> seen = Collections.newSetFromMap(new java.util.IdentityHashMap<>());
            MetaData cur = cand.getSuperData();
            while (cur != null && seen.add(cur)) {
                if (cur == ancestor) {
                    out.add(cand.getName());
                    break;
                }
                cur = cur.getSuperData();
            }
        }
        return out;
    }

    /**
     * The entities object coverage measures: root-level, non-abstract {@code object.entity}.
     * {@code object.value} and {@code object.projection} are exempt.
     */
    private static List<MetaData> coverableEntities(MetaRoot root) {
        List<MetaData> out = new ArrayList<>();
        for (MetaData n : RequirementClaims.structuralChildren(root)) {
            // ADR-0039 sanctioned own-only read: abstractness describes THIS declaration and is
            // never inherited, so IOUtil.isAbstract reads @isAbstract own-only.
            if (MetaObject.TYPE_OBJECT.equals(n.getType()) && MetaObject.SUBTYPE_ENTITY.equals(n.getSubType()) && !IOUtil.isAbstract(n)) {
                out.add(n);
            }
        }
        return out;
    }

    /**
     * How many coverable entities store data: concrete, with a writable source (declared or
     * inherited, ADR-0039), not a dependency's unless {@code scope.include} names its package, and
     * not in a shipped library's package. The count behind
     * {@link #WARN_REQUIREMENT_LEDGER_EMPTY}.
     */
    private static int writableProjectEntities(MetaRoot root) {
        Set<String> libraryPackages = LibrarySources.libraryPackages();
        DependencySet dependencies = root.getDependencySet();
        int n = 0;
        for (MetaData ent : coverableEntities(root)) {
            if (!dependencies.inScope(ent.getName())) continue;
            if (libraryPackages.contains(effectivePackage(ent))) continue;
            // Resolving read (ADR-0039): a source inherited via extends counts.
            for (MetaData c : ent.getChildren(MetaData.class, true)) {
                if (c instanceof MetaSource src && src.isWritable()) { n++; break; }
            }
        }
        return n;
    }

    // ------------------------------------------------------------------
    // the gate
    // ------------------------------------------------------------------

    /**
     * Check the requirement tree against the loaded model. No requirements: at most the absent-ledger advisory.
     * Rows are evaluated per requirement in the order of the reference's code table; object
     * coverage runs once, after every requirement.
     */
    public static List<Diagnostic> check(MetaRoot root, Scan scan) {
        List<Diagnostic> out = new ArrayList<>();

        // The one finding about an ABSENT ledger: a project with writable entities and no
        // requirement of its own gets ONE advisory, never an error, silenced by
        // verify.requirements.missing: off. "Of its own" is the coverage-activation rule, so an
        // empty ledger file, a library's ledger or a dependency's counts as none.
        if (!scan.measureCoverage() && scan.requirementsMissing() != RulesSettings.RequirementsMissing.OFF) {
            int n = writableProjectEntities(root);
            if (n > 0) {
                out.add(new Diagnostic(Severity.WARN, WARN_REQUIREMENT_LEDGER_EMPTY, null,
                    n + " writable " + (n == 1 ? "entity" : "entities") + " and no requirement of the project's own, "
                        + "so nothing records what the software is for. Declare a requirement.functional for each "
                        + "feature, or set \"verify\": { \"requirements\": { \"missing\": \"off\" } } in .metaobjects/config.json."));
            }
        }

        // -- the two findings about the ledger as a whole ------------------------
        // Before the early return: a listed package that is not in the ledger is refused, and never
        // read as "nothing to answer", above all when no requirement loaded at all.
        for (String pkg : new LinkedHashSet<>(scan.answered())) {
            if (scan.addressed().stream().anyMatch(a -> effectivePackage(a.node()).equals(pkg))) continue;
            out.add(error(ERR_REQUIREMENT_UNANSWERED, null,
                "verify.requirements.answered lists package '" + pkg + "', and this project's ledger holds no "
                    + "requirement of it. Check the name and that the package is loaded; a dependency's package "
                    + "must also be named in requirements.inherit."));
        }
        if (scan.levelOne() != null) {
            List<String> levelOnes = scan.addressed().stream()
                .filter(a -> scan.projectOwned().contains(a.node()) && a.node().isFunctional()
                    && Integer.valueOf(MetaRequirement.LEVEL_SOLUTION).equals(a.node().getLevel())
                    && !a.node().isRetired())
                .map(Addressed::path).sorted().toList();
            if (levelOnes.size() > scan.levelOne()) {
                out.add(error(ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE, null,
                    levelOnes.size() + " functional requirements at level " + MetaRequirement.LEVEL_SOLUTION
                        + ", and this project declares " + scan.levelOne() + " (verify.requirements.levelOne): "
                        + String.join(", ", levelOnes) + ". Move what belongs under another one to level 2, "
                        + "or raise the number if the application has more."));
            }
        }

        if (scan.addressed().isEmpty()) return out; // opt-in by declaration

        Map<String, MetaRequirement> ledger = ledgerIndex(scan.addressed());
        UnaryOperator<String> formerNameHint = RenamedFrom.formerNameHints(root);

        for (Addressed a : scan.addressed()) {
            MetaRequirement req = a.node();
            String reqPath = a.path();
            boolean architectural = req.isArchitectural();
            Integer level = req.getLevel();
            List<String> refs = req.getImplementedBy();

            // -- the level rules ------------------------------------------------
            // A functional requirement MUST be levelled. An architectural one MAY be, and
            // levelling is the opt-in: unlevelled it is a flat policy these rules do not touch.
            boolean levelled = level != null;
            if (!architectural || levelled) {
                if (!levelled || level < MetaRequirement.MIN_LEVEL || level > MetaRequirement.MAX_LEVEL) {
                    out.add(error(ERR_REQUIREMENT_BAD_LEVEL, reqPath,
                        "level must be an integer " + MetaRequirement.MIN_LEVEL + "-" + MetaRequirement.MAX_LEVEL
                            + " (got " + show(level) + "). "
                            + "L1 solution, L2 segment (app/library), L3 service, L4 what it does, L5 how it does it."
                            + (architectural
                                ? " On an architectural requirement the level is optional — omit it for a flat policy."
                                : "")));
                }
                // Nesting IS the hierarchy, so a child must sit strictly below its parent.
                MetaData parent = req.getParent();
                if (parent instanceof MetaRequirement parentReq) {
                    Integer pl = parentReq.getLevel();
                    if (pl != null && level != null && level <= pl) {
                        out.add(error(ERR_REQUIREMENT_LEVEL_NESTING, reqPath,
                            "nested under \"" + parent.getShortName() + "\" (level " + pl + ") but declares level "
                                + level + ". Nesting is the hierarchy — a child sits strictly below its parent."));
                    }
                }
            }

            // -- a place in the tree (verify.requirements.levels: required) ------
            if (scan.levels() == RulesSettings.RequirementsLevels.REQUIRED && scan.projectOwned().contains(req)) {
                placeErrors(req, reqPath, out);
            }

            // -- an answer to every default (verify.requirements.answered) --------
            if (architectural && (!levelled || level >= MetaRequirement.LEVEL_SERVICE)
                    && scan.answered().contains(effectivePackage(req))) {
                String message = unansweredMessage(req, scan.estateLinks());
                if (message != null) out.add(error(ERR_REQUIREMENT_UNANSWERED, reqPath, message));
            }

            // -- the link boundary ----------------------------------------------
            if (!refs.isEmpty() && !req.mayReferenceModel()) {
                out.add(error(ERR_REQUIREMENT_LINK_ABOVE_FLOOR, reqPath,
                    "'implementedBy' is legal at L" + MetaRequirement.LINK_FLOOR_LEVEL + " and L"
                        + MetaRequirement.MAX_LEVEL + " only. L1-L3 are organisational and never reference "
                        + "the model — move the links to a nested L" + MetaRequirement.LINK_FLOOR_LEVEL + " child."));
                continue;
            }

            String referrerPkg = effectivePackage(req);
            for (String ref : refs) {
                RequirementClaims.MemberRef split = RequirementClaims.splitMemberRef(ref);
                MetaData node = RequirementClaims.resolveClaimTarget(root, scan.symbols(), split.owner(), referrerPkg);
                boolean isObjectRef = split.path().isEmpty();

                boolean resolved = node != null && (isObjectRef || RequirementClaims.resolveMember(node, split.path()) != null);
                // Severity is CONDITIONAL ON STATUS: on `planned` the nodes do not exist YET.
                if (!resolved && req.requiresLiveNodes()) {
                    // The hint answers an OBJECT that failed to resolve; when the object resolved
                    // and only the member is gone, name the member instead.
                    // A name the model says was renamed has one answer, so it replaces the guesses.
                    String renamed = formerNameHint.apply("'" + ref + "'.");
                    String hint = !renamed.isEmpty() ? renamed
                        : node == null ? ValidationPhase.didYouMeanHint(root, split.owner())
                        : missingMemberHint(node, split.path());
                    out.add(error(ERR_REQUIREMENT_DANGLING_REF, reqPath,
                        "'" + ref + "' does not resolve in the loaded model (status '" + show(req.getStatus())
                            + "' — the model moved and the requirement is stale)." + hint));
                }
            }

            // -- @supersededBy resolution (FR-039) --------------------------------
            // Resolved against the LEDGER, not the model: a capability is replaced by another one.
            String superseded = req.getSupersededBy();
            if (superseded != null && resolveRequirementRef(ledger, superseded, referrerPkg) == null) {
                out.add(error(ERR_REQUIREMENT_DANGLING_REF, reqPath,
                    "@supersededBy '" + superseded + "' does not name a requirement in the loaded "
                        + "ledger. It must name the requirement that REPLACED this one — if nothing did, "
                        + "drop the attribute and let `notes` carry why the capability went."));
            }

            // -- architectural universality: claim-set arithmetic -------------------
            // In a package `verify.requirements.answered` lists, the answer decides.
            String status = req.getStatus();
            boolean live = req.requiresLiveNodes();
            if (architectural && live && refs.isEmpty() && req.mayReferenceModel()
                    && !scan.answered().contains(effectivePackage(req))) {
                out.add(error(ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS, reqPath,
                    "architectural requirement is '" + show(status) + "' but nothing implements it. "
                        + "Its check is universality — a claim set of zero means the policy is declared and unapplied."));
            }

            // -- disposition: the decision, not the state -------------------------
            String disposition = req.getDisposition();
            if (disposition != null && !req.hasOutstandingWork()) {
                out.add(warn(WARN_REQUIREMENT_DISPOSITION_NOT_APPLICABLE, reqPath,
                    "carries @disposition '" + disposition + "' but its status is '" + show(status) + "', which has no "
                        + "outstanding work to decide about. A disposition is meaningful on 'planned' and 'partial' only — "
                        + "on any other status the decision IS the status."));
            }

            // -- functional existence, SUBTREE-scoped -----------------------------
            // Counts @implementedBy and estate ref-facet links. The strict switch raises
            // the SEVERITY only; the code keeps its WARN_ name because it identifies the finding.
            if (!architectural && live && !subtreeHasTypedLink(req, scan.estateLinks())) {
                out.add(new Diagnostic(scan.requireImplementers() ? Severity.ERROR : Severity.WARN,
                    WARN_REQUIREMENT_NOTHING_IMPLEMENTS, reqPath,
                    "is '" + show(status) + "' but neither it nor anything nested under it has a "
                        + "typed link. A functional requirement's check is existence — a subtree with "
                        + "no typed link is connected to nothing in the model."));
            }

            // -- test-result verification for live L4/L5 functional requirements --
            if (isVerifiableLiveRequirement(req)) {
                if (scan.testResults() != null) {
                    VerificationState state = scan.verificationByReq().get(req);
                    if (state != null && state.status() != VerificationStatus.VERIFIED) {
                        String idsText = String.join(", ", state.ids().stream().map(i -> "'" + i + "'").toList());
                        String reason = switch (state.status()) {
                            case FAILED -> "failed (" + idsText + ")";
                            case SKIPPED -> "was skipped (" + idsText + ")";
                            default -> "is not in the results (" + idsText + ")";
                        };
                        StringBuilder shared = new StringBuilder();
                        state.sharedKeys().forEach((key, others) -> shared
                            .append(" Witness key '").append(key).append("' is shared with ")
                            .append(String.join(", ", others.stream().map(o -> "'" + o + "'").toList()))
                            .append(", so only the full id counts."));
                        out.add(new Diagnostic(scan.requireVerified() ? Severity.ERROR : Severity.WARN,
                            WARN_REQUIREMENT_LIVE_NOT_VERIFIED, reqPath,
                            "is 'live' but its requirement test " + reason + "." + shared));
                    }
                } else if (scan.requireVerified()) {
                    out.add(new Diagnostic(Severity.ERROR,
                        WARN_REQUIREMENT_LIVE_NOT_VERIFIED, reqPath,
                        "is 'live' and verification is required, but no test results file was supplied."));
                }
            }

            if (MetaRequirement.DISPOSITION_DEFERRED.equals(disposition) && req.getTrackedBy().isEmpty()) {
                out.add(warn(WARN_REQUIREMENT_DEFERRED_UNTRACKED, reqPath,
                    "is deferred but names no @trackedBy issue. Deferring without a ticket is how a known gap "
                        + "becomes an unknown one — nothing will raise it again."));
            }
        }

        // -- object coverage: adding an entity forces a requirement ---------------
        // Binary per entity, object grain only, adopter-authored requirements only.
        if (scan.measureCoverage()) {
            for (MetaData ent : coverableEntities(root)) {
                String key = ent.getName();
                if (!scan.claimedObjects().contains(key)) {
                    out.add(new Diagnostic(OBJECT_COVERAGE_SEVERITY, WARN_REQUIREMENT_OBJECT_UNCLAIMED, null,
                        "no requirement claims '" + key + "'. Add it to an L" + MetaRequirement.LINK_FLOOR_LEVEL
                            + " requirement's 'implementedBy'."));
                }
            }
        }
        return out;
    }

    /**
     * What {@code verify.requirements.levels: required} refuses about one requirement: no level,
     * no level 1 above it, a functional level 5 with no level 4 directly above it. A requirement
     * with no level has nothing to place, so it gets that one error; a functional one already has
     * {@link #ERR_REQUIREMENT_BAD_LEVEL} for it, as has a level outside 1 to 5.
     *
     * <p>Nesting is checked on every run, so a requirement with a requirement above it is placed
     * when its own top entry is: only the top entry is asked.</p>
     */
    private static void placeErrors(MetaRequirement req, String reqPath, List<Diagnostic> out) {
        Integer level = req.getLevel();
        if (level == null) {
            if (req.isFunctional()) return;
            out.add(error(ERR_REQUIREMENT_NO_LEVEL, reqPath,
                "has no level. This project sets verify.requirements.levels to \"required\": nest it under the "
                    + "quality it belongs to and give it a level below its parent."));
            return;
        }
        if (level < MetaRequirement.MIN_LEVEL || level > MetaRequirement.MAX_LEVEL) return;

        MetaRequirement parent = req.getParent() instanceof MetaRequirement p ? p : null;
        if (parent == null && level > MetaRequirement.LEVEL_SOLUTION) {
            out.add(error(ERR_REQUIREMENT_NO_LEVEL_ONE, reqPath,
                "is level " + level + " and has no parent. Nest it under the level "
                    + MetaRequirement.LEVEL_SOLUTION + " it belongs to."));
        }
        boolean underLevelFour = parent != null
            && Integer.valueOf(MetaRequirement.LINK_FLOOR_LEVEL).equals(parent.getLevel());
        if (req.isFunctional() && level == MetaRequirement.LEVEL_MEMBER && !underLevelFour) {
            out.add(error(ERR_REQUIREMENT_L5_WITHOUT_L4, reqPath,
                "says how something works, but no level 4 above it says what. Nest it under the level 4 it "
                    + "explains, or make it level 4 if it is a feature of its own."));
        }
    }

    /**
     * Why a default from a package in {@code verify.requirements.answered} has no answer yet, or
     * {@code null} when it has one. It reads THAT there is an answer, never whether the answer is
     * true. {@code deferred} is an answer (an untracked one keeps its own warning), and so is
     * {@code retired}.
     */
    private static String unansweredMessage(MetaRequirement req, Map<MetaRequirement, Integer> estateLinks) {
        // ADR-0039: resolving read, as every accessor of MetaRequirement is.
        String notes = req.hasMetaAttr(DocumentationConstants.DOC_ATTR_NOTES)
            ? req.getMetaAttr(DocumentationConstants.DOC_ATTR_NOTES).getValueAsString() : null;
        boolean hasNotes = notes != null && !notes.isBlank();
        if (req.hasOutstandingWork()) {
            String disposition = req.getDisposition();
            if (disposition == null) {
                return "nobody has answered this default. Set status live with the claim that makes it true, or "
                    + "disposition deferred with a ticket, or, when it does not apply, disposition accepted with "
                    + "the reason in notes.";
            }
            if (MetaRequirement.DISPOSITION_ACCEPTED.equals(disposition) && !hasNotes) {
                return "is accepted without a reason. Say in notes why this default does not apply here, or why "
                    + "the gap stays open.";
            }
            return null;
        }
        if (MetaRequirement.STATUS_LIVE.equals(req.getStatus()) && !hasNotes && !subtreeHasTypedLink(req, estateLinks)) {
            return "is live, and nothing says what makes it true. Nest the claim that makes it true under it, "
                + "with its implementedBy, or name the tool or the person that checks it in notes.";
        }
        return null;
    }

    private static Diagnostic error(String code, String path, String message) {
        return new Diagnostic(Severity.ERROR, code, path, message);
    }

    private static Diagnostic warn(String code, String path, String message) {
        return new Diagnostic(Severity.WARN, code, path, message);
    }

    /** The reference prints a missing value as {@code undefined}. */
    private static String show(Object value) {
        return value == null ? "undefined" : String.valueOf(value);
    }

    /**
     * Names the FIRST segment of a non-empty, unresolvable {@code path} under {@code obj}, and
     * the node it was looked for under: {@code acme::shop::Order.reference.display} with
     * {@code reference} still present reads "'acme::shop::Order.reference' has no member
     * 'display'", not the whole tail.
     */
    private static String missingMemberHint(MetaData obj, List<String> path) {
        int found = 0;
        while (found < path.size() - 1 && RequirementClaims.resolveMember(obj, path.subList(0, found + 1)) != null) found++;
        List<String> parent = new ArrayList<>();
        parent.add(obj.getName());
        parent.addAll(path.subList(0, found));
        return " '" + String.join(".", parent) + "' has no member '" + path.get(found) + "'.";
    }

    /**
     * True when this requirement, or anything nested beneath it, has a typed link
     * ({@code @implementedBy} or an estate {@code ref}-facet link).
     */
    private static boolean subtreeHasTypedLink(MetaRequirement req, Map<MetaRequirement, Integer> estateLinks) {
        if (!req.getImplementedBy().isEmpty() || estateLinks.getOrDefault(req, 0) > 0) return true;
        for (MetaRequirement child : req.getChildRequirements()) {
            if (subtreeHasTypedLink(child, estateLinks)) return true;
        }
        return false;
    }

    /** True when a live requirement itself has at least one cleanly resolving typed link and no dangling @implementedBy. */
    private static boolean isCleanlyLinked(MetaRoot root, SymbolTable symbols, MetaRequirement req,
                                           Map<MetaRequirement, Integer> estateLinks) {
        List<String> refs = req.getImplementedBy();
        int estateCount = estateLinks.getOrDefault(req, 0);
        if (refs.isEmpty() && estateCount == 0) return false;
        String referrerPkg = effectivePackage(req);
        for (String ref : refs) {
            if (RequirementClaims.resolveClaim(root, symbols, ref, referrerPkg) == null) return false;
        }
        return true;
    }

    /**
     * The ledger index {@code @supersededBy} resolves against: {@code <effective package>::<path>}
     * for every packaged requirement, and the bare {@code <path>} (first one wins).
     */
    private static Map<String, MetaRequirement> ledgerIndex(List<Addressed> addressed) {
        Map<String, MetaRequirement> keyed = new HashMap<>();
        for (Addressed a : addressed) {
            String pkg = effectivePackage(a.node());
            if (!pkg.isEmpty()) keyed.put(pkg + MetaData.PKG_SEPARATOR + a.path(), a.node());
            keyed.putIfAbsent(a.path(), a.node());
        }
        return keyed;
    }

    /** An FQN binds exactly; a bare ref prefers the referrer's own package. */
    private static MetaRequirement resolveRequirementRef(Map<String, MetaRequirement> ledger, String ref, String referrerPkg) {
        MetaRequirement exact = ledger.get(ref);
        if (exact != null) return exact;
        if (!referrerPkg.isEmpty()) return ledger.get(referrerPkg + MetaData.PKG_SEPARATOR + ref);
        return null;
    }

    // ------------------------------------------------------------------
    // the summary
    // ------------------------------------------------------------------

    /**
     * Count what the ledger contains, for the line printed on EVERY run, including a clean one.
     *
     * @return the counts, or {@code null} when the model declares no requirement
     */
    public static Summary summarise(MetaRoot root, Scan scan) {
        if (scan.addressed().isEmpty()) return null; // opt-in by declaration

        // `undecided` counts only the requirements a @disposition could actually SETTLE. Every
        // ANCESTOR of a node with outstanding work is a roll-up and is excluded, whether or not
        // the descendant has a disposition. Ancestry is by dotted path SEGMENT, not by string
        // prefix: `DeliveryNote` is not under `Delivery`.
        Set<String> rollUpAncestors = new HashSet<>();
        for (Addressed a : scan.addressed()) {
            if (!a.node().hasOutstandingWork()) continue;
            String[] segments = a.path().split("\\.", -1);
            for (int i = 1; i < segments.length; i++) {
                rollUpAncestors.add(String.join(".", java.util.Arrays.asList(segments).subList(0, i)));
            }
        }

        int functional = 0, architectural = 0, undecided = 0, deferredUntracked = 0;
        int liveLinked = 0;
        boolean measured = scan.testResults() != null;
        int liveVerified = 0, liveNotVerified = 0, liveFailed = 0, liveSkipped = 0, liveMissing = 0;
        Map<String, Integer> byStatus = new LinkedHashMap<>();
        for (Addressed a : scan.addressed()) {
            MetaRequirement req = a.node();
            if (req.isArchitectural()) architectural++;
            else functional++;
            if (req.getStatus() != null) byStatus.merge(req.getStatus(), 1, Integer::sum);
            if (req.hasOutstandingWork() && req.getDisposition() == null && !rollUpAncestors.contains(a.path())) undecided++;
            if (MetaRequirement.DISPOSITION_DEFERRED.equals(req.getDisposition()) && req.getTrackedBy().isEmpty()) deferredUntracked++;
            if (MetaRequirement.STATUS_LIVE.equals(req.getStatus())
                    && isCleanlyLinked(root, scan.symbols(), req, scan.estateLinks())) {
                liveLinked++;
            }
            if (measured && isVerifiableLiveRequirement(req)) {
                VerificationState state = scan.verificationByReq().get(req);
                if (state != null && state.status() == VerificationStatus.VERIFIED) {
                    liveVerified++;
                } else {
                    liveNotVerified++;
                    if (state != null && state.status() == VerificationStatus.FAILED) liveFailed++;
                    else if (state != null && state.status() == VerificationStatus.SKIPPED) liveSkipped++;
                    else liveMissing++;
                }
            }
        }

        Integer entitiesClaimed = null;
        Integer entitiesTotal = null;
        if (scan.measureCoverage()) {
            int total = 0, claimedCount = 0;
            for (MetaData ent : coverableEntities(root)) {
                total++;
                if (scan.claimedObjects().contains(ent.getName())) claimedCount++;
            }
            entitiesClaimed = claimedCount;
            entitiesTotal = total;
        }
        return new Summary(scan.addressed().size(), functional, architectural, byStatus, undecided,
            deferredUntracked, entitiesClaimed, entitiesTotal,
            liveLinked, measured, 0,
            measured ? liveVerified : null,
            measured ? liveNotVerified : null,
            measured ? liveFailed : null,
            measured ? liveSkipped : null,
            measured ? liveMissing : null);
    }

    // ------------------------------------------------------------------
    // what verify prints (everything after the port's own command prefix)
    // ------------------------------------------------------------------

    /**
     * {@code requirements: <total> entries (...) — <n> live: <L> linked, ...; } then either the
     * not-measured sentence or {@code <claimed>/<total> entities claimed, counted over <files>
     * metadata file(s).} Statuses appear in declaration order, zero counts omitted.
     */
    public static String summaryText(Summary s, int metadataFiles) {
        List<String> parts = new ArrayList<>();
        for (String status : MetaRequirement.STATUSES) {
            int n = s.byStatus().getOrDefault(status, 0);
            if (n <= 0) continue;
            if (!MetaRequirement.STATUS_LIVE.equals(status)) {
                parts.add(n + " " + status);
                continue;
            }
            List<String> details = new ArrayList<>();
            details.add(s.liveLinked() + " linked");
            if (s.verificationMeasured()) {
                int verified = s.liveVerified() != null ? s.liveVerified() : 0;
                int notVerified = s.liveNotVerified() != null ? s.liveNotVerified() : 0;
                details.add(verified + " verified");
                if (notVerified > 0) {
                    List<String> breakdown = new ArrayList<>();
                    if (s.liveFailed() != null && s.liveFailed() > 0) breakdown.add(s.liveFailed() + " failed");
                    if (s.liveSkipped() != null && s.liveSkipped() > 0) breakdown.add(s.liveSkipped() + " skipped");
                    if (s.liveMissing() != null && s.liveMissing() > 0) breakdown.add(s.liveMissing() + " not in results");
                    details.add(notVerified + " not verified (" + String.join(", ", breakdown) + ")");
                }
            } else {
                details.add("verified: not measured");
            }
            parts.add(n + " live: " + String.join(", ", details));
        }
        return "requirements: " + s.total() + " entries (" + s.functional() + " functional, "
            + s.architectural() + " architectural) — " + String.join(", ", parts) + "; "
            + (s.entitiesTotal() == null
                ? "coverage: not measured (no project-authored requirements)."
                : s.entitiesClaimed() + "/" + s.entitiesTotal() + " entities claimed, counted over "
                    + metadataFiles + " metadata file(s).");
    }

    /** The recorded-gaps line, or {@code null} when nothing is undecided. */
    public static String undecidedText(Summary s) {
        if (s.undecided() <= 0) return null;
        return "requirements: " + s.undecided() + " recorded gap(s) with no @disposition. "
            + "These are known problems nobody has ruled on — set 'accepted' or 'deferred' to close the question.";
    }

    /** {@code  <code> [<path>]: <message>}, or {@code  <code>: <message>} when there is no path. */
    public static String formatDiagnostic(Diagnostic d) {
        return "  " + d.code() + (d.path() == null ? "" : " [" + d.path() + "]") + ": " + d.message();
    }
}
