package com.metaobjects.loader.validation;

import com.metaobjects.MetaData;
import com.metaobjects.MetaRoot;
import com.metaobjects.attr.MetaAttribute;
import com.metaobjects.loader.References;
import com.metaobjects.object.MetaObject;
import com.metaobjects.registry.ChildRequirement;
import com.metaobjects.registry.CommonAttributeDef;
import com.metaobjects.registry.MetaDataRegistry;
import com.metaobjects.registry.TypeDefinition;
import com.metaobjects.validation.ReferenceDescriptor;
import com.metaobjects.validation.ReferenceFacet;
import com.metaobjects.validation.ReferenceMatch;
import com.metaobjects.validation.SymbolTable;
import com.metaobjects.validation.ValidationContext;
import com.metaobjects.validation.ValidationError;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The single recursive walk that backs {@code root.validate(ctx)}. Validation is DERIVED
 * FROM THE TYPE REGISTRY: each node's {@link TypeDefinition} carries its reference
 * descriptors + imperative validator, so a downstream provider's type validates itself
 * simply by being registered — no separate wiring, no core changes. Per node: apply the
 * type's declared references (resolve against the symbol table), invoke its validator, then
 * recurse. Phase 2 prototype.
 */
public final class RegisteredValidation {

    private RegisteredValidation() {}

    /**
     * ADR-0070 — the {@code system} type. Not registered yet (core registers it in 1.4.0): the
     * reference facet's {@code sameSystem} check reads it to find a node's system, its nearest
     * ancestor of this type.
     */
    private static final String TYPE_SYSTEM = com.metaobjects.systems.SystemsNode.TYPE_SYSTEM;

    /** ADR-0070 — the {@code credential} type: an unresolved reference to it says how to declare one. */
    private static final String TYPE_CREDENTIAL = com.metaobjects.systems.SystemsNode.TYPE_CREDENTIAL;

    /** Run validation derived from {@code registry} over the tree, COLLECTING all findings. */
    public static List<ValidationError> run(MetaRoot root, MetaDataRegistry registry) {
        ValidationContext ctx = new ValidationContext(SymbolTable.build(root));
        Map<TypeDefinition, List<ReferenceDescriptor>> descriptorCache = new IdentityHashMap<>();
        walk(root, root, registry, ctx, descriptorCache);
        return ctx.errors();
    }

    private static void walk(MetaRoot root, MetaData node, MetaDataRegistry registry, ValidationContext ctx,
                             Map<TypeDefinition, List<ReferenceDescriptor>> descriptorCache) {
        String type = node.getType();
        String subType = node.getSubType();
        if (type != null && subType != null) {
            TypeDefinition def = registry.getTypeDefinition(type, subType);
            if (def != null) {
                List<ReferenceDescriptor> descriptors = descriptorCache.computeIfAbsent(def, d -> {
                    List<ReferenceDescriptor> all = new ArrayList<>(d.getReferences());
                    all.addAll(referenceAttrDescriptors(d, registry));
                    return all;
                });
                for (ReferenceDescriptor desc : descriptors) {
                    checkReference(root, node, desc, ctx, descriptors);
                }
                if (def.getValidator() != null) {
                    def.getValidator().validate(node, ctx);
                }
            }
        }
        // ADR-0039: structural tree recursion — descend via OWN children so each declared
        // node is validated exactly once at its declaration site (inherited members are
        // validated on the parent, not re-walked here).
        for (MetaData child : node.getChildren(MetaData.class, false)) {
            walk(root, child, registry, ctx, descriptorCache);
        }
    }

    /**
     * Reference descriptors for every attribute of {@code def} (and every common attribute) whose
     * requirement carries the reference facet ({@code spec/metamodel-definitions.md}). Public so
     * the loader's reference pass binds the same attributes this walk enforces.
     */
    public static List<ReferenceDescriptor> referenceAttrDescriptors(TypeDefinition def, MetaDataRegistry registry) {
        List<ReferenceDescriptor> out = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (ChildRequirement req : def.getChildRequirements()) {
            if (!MetaAttribute.TYPE_ATTR.equals(req.getExpectedType()) || req.getRef() == null) continue;
            if (seen.add(req.getName())) out.add(new ReferenceDescriptor(req.getName(), req.getRef()));
        }
        for (CommonAttributeDef common : registry.getCommonAttributes()) {
            if (common.ref() != null && seen.add(common.name())) {
                out.add(new ReferenceDescriptor(common.name(), common.ref()));
            }
        }
        return out;
    }

    /** Enforce one reference attribute on {@code node}, every value of it when it is a list
     *  ({@code spec/metamodel-definitions.md}, "What the loader checks, in order"). */
    private static void checkReference(MetaRoot root, MetaData node, ReferenceDescriptor desc,
                                       ValidationContext ctx, List<ReferenceDescriptor> siblings) {
        ReferenceFacet facet = desc.facet();
        // ADR-0039: resolving — a reference attr (e.g. @objectRef on a relationship,
        // @references on identity.reference) may be inherited via extends; read the EFFECTIVE
        // value so an inherited reference is still resolution-checked.
        if (!node.hasMetaAttr(desc.attr())) return;
        List<String> values = stringValues(node.getMetaAttr(desc.attr()).getValue());
        if (values.isEmpty()) return;
        // ADR-0059 R3 and rule 5: an inherited reference is looked up from the node that
        // physically declares it, in that node's package, not from the inheritor.
        MetaData declarer = declaringNodeFor(node, desc.attr());
        String pkg = References.effectivePackageOf(declarer);
        // Qualify the node name with its owning entity (e.g. "Order.items") so the error is
        // locatable from the message alone, not just the source envelope. A root-level node has
        // no owning entity: the parent is the root, whose name must not be printed as an owner.
        String qname = (node.getParent() != null && !(node.getParent() instanceof MetaRoot)
                && node.getParent().getShortName() != null
                && !node.getParent().getShortName().isEmpty())
            ? node.getParent().getShortName() + "." + node.getShortName()
            : node.getShortName();
        List<String> targetTypes = facet.targetTypes();
        List<String> articled = new ArrayList<>();
        for (String t : targetTypes) articled.add((isVowel(t) ? "an " : "a ") + t);
        String wantKind;
        if (facet.targetSubTypes() == null) {
            wantKind = String.join(" or ", articled);
        } else if (targetTypes.size() == 1) {
            String prefix = (isVowel(targetTypes.get(0)) ? "an " : "a ") + targetTypes.get(0) + ".";
            List<String> kinds = new ArrayList<>();
            for (String s : facet.targetSubTypes()) kinds.add(prefix + s);
            wantKind = String.join(" or ", kinds);
        } else {
            wantKind = String.join(" or ", articled) + " of subtype " + String.join(" or ", facet.targetSubTypes());
        }
        if (facet.within() != null) {
            checkWithin(node, desc, values, siblings, ctx, qname, wantKind);
            return;
        }
        for (String value : values) {
            if (value.isEmpty()) continue; // absence is the required-attr pass's job
            String label = node.getType() + "." + node.getSubType() + " \"" + qname + "\" @" + desc.attr()
                + " \"" + value + "\"";
            ReferenceMatch found = ctx.symbols().lookup(declarer, value, facet, pkg);
            if (found.overDrop()) {
                ctx.error("ERR_BAD_ATTR_VALUE", node, label
                    + " climbs above the root package — each '..::' drops one segment of the declaring package.");
                continue;
            }
            if (found.ambiguous() != null) {
                List<String> names = new ArrayList<>();
                for (MetaData n : found.ambiguous()) {
                    names.add(n.getType() + "." + n.getSubType() + " \"" + n.getShortName() + "\"");
                }
                ctx.error(facet.errorCode() != null ? facet.errorCode() : ReferenceFacet.UNRESOLVED_CODE, node,
                    label + " is ambiguous: it names both " + String.join(" and ", names) + ". Rename one of them.");
                continue;
            }
            List<MetaData> path = found.path();
            if (path == null || path.isEmpty()) {
                // ADR-0042 §5: `did-you-mean` is object-scoped (its candidate scan is over
                // objects), so only append it for object targets.
                String hint = targetTypes.contains(MetaObject.TYPE_OBJECT)
                    ? didYouMeanHint(root, References.splitChildTail(value).owner()) : "";
                MetaData w = found.wrongKind();
                if (w != null) {
                    ctx.error(facet.errorCode() != null ? facet.errorCode() : ReferenceFacet.WRONG_KIND_CODE, node,
                        label + " names " + w.getType() + "." + w.getSubType() + " \"" + w.getShortName()
                            + "\", not " + wantKind + "." + hint);
                    continue;
                }
                ctx.error(facet.errorCode() != null ? facet.errorCode() : ReferenceFacet.UNRESOLVED_CODE, node,
                    label + " does not resolve to " + wantKind + "." + hint + credentialHint(targetTypes));
                continue;
            }
            MetaData target = path.get(path.size() - 1);
            // The system the path went through: an inherited child is in the system it was reached through.
            MetaData theirs = null;
            for (MetaData n : path) {
                if (TYPE_SYSTEM.equals(n.getType())) theirs = n;
            }
            String where = theirs == null ? "no system" : "system \"" + theirs.getName() + "\"";
            String resolved = label + " resolves to " + target.getType() + "." + target.getSubType() + " \""
                + target.getShortName() + "\" in " + where;
            if (facet.targetSubTypes() != null && !facet.targetSubTypes().contains(target.getSubType())) {
                // The typed lookup already guarantees the target's type; only the subType can mismatch.
                ctx.error(facet.errorCode() != null ? facet.errorCode() : ReferenceFacet.WRONG_KIND_CODE, node,
                    resolved + ", not " + wantKind + ".");
                continue;
            }
            if (facet.sameSystem()) {
                MetaData mine = systemOf(declarer);
                if (mine == null || mine != theirs) {
                    String from = mine == null ? "a node outside any system" : "system \"" + mine.getName() + "\"";
                    ctx.error(facet.wrongSystemCode() != null ? facet.wrongSystemCode() : ReferenceFacet.WRONG_KIND_CODE,
                        node, resolved + ", but it must be in the same system as the node that declares it,"
                            + " which is in " + from + ".");
                }
            }
        }
    }

    /** What an unresolved credential reference adds to its message: how to declare the
     *  credential. A value from before the credential type ({@code keys/LARKSPUR_API_KEY}, a key's
     *  name in its store) lands here. */
    private static String credentialHint(List<String> targetTypes) {
        if (!targetTypes.contains(TYPE_CREDENTIAL)) return "";
        return " A credential is a node: declare it as a `credential.secret` child of the system"
            + " (`name: larkspurApiKey`, with `issuerSystem` or `issuerOrganization` when another party issued it) and name that"
            + " node here. The name of the key in its store is a setting, `credentials` keyed by the"
            + " credential's fully qualified name (`key`, `store`), never part of the model.";
    }

    /** A facet with {@code within}: each value is the bare name of a child of the node the sibling
     *  reference attribute {@code within} resolves to ({@code spec/metamodel-definitions.md},
     *  "within"). When that attribute is absent or does not resolve, its own check reports it and
     *  the values here are not checked. */
    private static void checkWithin(MetaData node, ReferenceDescriptor desc, List<String> values,
                                    List<ReferenceDescriptor> siblings, ValidationContext ctx,
                                    String qname, String wantKind) {
        ReferenceFacet facet = desc.facet();
        ReferenceDescriptor scopeDesc = null;
        for (ReferenceDescriptor d : siblings) {
            if (d.attr().equals(facet.within())) { scopeDesc = d; break; }
        }
        // ADR-0039: resolving — the scope reference may be inherited.
        if (scopeDesc == null || !node.hasMetaAttr(facet.within())) return;
        List<String> scopeValues = stringValues(node.getMetaAttr(facet.within()).getValue());
        if (scopeValues.size() != 1 || scopeValues.get(0).isEmpty()) return;
        MetaData scopeDeclarer = declaringNodeFor(node, scopeDesc.attr());
        List<MetaData> scopePath = ctx.symbols().lookup(scopeDeclarer, scopeValues.get(0), scopeDesc.facet(),
            References.effectivePackageOf(scopeDeclarer)).path();
        if (scopePath == null || scopePath.isEmpty()) return;
        MetaData scope = scopePath.get(scopePath.size() - 1);
        List<String> targetTypes = facet.targetTypes();
        // ADR-0039: resolving — the scope's effective children, inherited ones included.
        List<MetaData> children = new ArrayList<>();
        for (MetaData c : scope.getChildren(MetaData.class, true)) {
            if (!(c instanceof MetaAttribute)) children.add(c);
        }
        List<String> declared = new ArrayList<>();
        for (MetaData c : children) {
            if (targetTypes.contains(c.getType())) declared.add("\"" + c.getShortName() + "\"");
        }
        String of = scope.getType() + "." + scope.getSubType() + " \"" + scope.getShortName() + "\"";
        for (String value : values) {
            if (value.isEmpty()) continue;
            String label = node.getType() + "." + node.getSubType() + " \"" + qname + "\" @" + desc.attr()
                + " \"" + value + "\"";
            MetaData typed = null;
            MetaData any = null;
            for (MetaData c : children) {
                if (!value.equals(c.getShortName())) continue;
                if (any == null) any = c;
                if (typed == null && targetTypes.contains(c.getType())) typed = c;
            }
            if (typed != null && (facet.targetSubTypes() == null || facet.targetSubTypes().contains(typed.getSubType()))) {
                continue;
            }
            MetaData wrong = typed != null ? typed : any;
            if (wrong != null) {
                ctx.error(facet.errorCode() != null ? facet.errorCode() : ReferenceFacet.WRONG_KIND_CODE, node,
                    label + " names " + wrong.getType() + "." + wrong.getSubType() + " \"" + wrong.getShortName()
                        + "\" of " + of + ", not " + wantKind + ".");
                continue;
            }
            String listed = declared.isEmpty() ? "it declares none" : "it declares " + String.join(", ", declared);
            ctx.error(facet.errorCode() != null ? facet.errorCode() : ReferenceFacet.UNRESOLVED_CODE, node,
                label + " is not " + wantKind + " of " + of + " (@" + facet.within() + "): " + listed + ".");
        }
    }

    private static boolean isVowel(String t) {
        return !t.isEmpty() && "aeiouAEIOU".indexOf(t.charAt(0)) >= 0;
    }

    /** A reference attribute's value as a list: one string, or each string of a list. */
    private static List<String> stringValues(Object value) {
        if (value instanceof String) return List.of((String) value);
        List<String> out = new ArrayList<>();
        if (value instanceof List) {
            for (Object v : (List<?>) value) {
                if (v instanceof String) out.add((String) v);
            }
        }
        return out;
    }

    /** The node that physically declares {@code attrName} for {@code node}: {@code node} itself, or
     *  the ancestor along its {@code extends} chain that wrote it ({@code node} when none does). */
    private static MetaData declaringNodeFor(MetaData node, String attrName) {
        MetaData declarer = node;
        Set<MetaData> seen = Collections.newSetFromMap(new IdentityHashMap<>());
        // ADR-0039: own — locating the layer that physically declares the attr.
        while (declarer != null && !declarer.hasMetaAttr(attrName, false) && seen.add(declarer)) {
            declarer = declarer.hasSuperData() ? declarer.getSuperData() : null;
        }
        return declarer != null ? declarer : node;
    }

    /** The system of a node: its nearest ancestor, or itself, of type {@code system}. */
    private static MetaData systemOf(MetaData node) {
        for (MetaData n = node; n != null; n = n.getParent()) {
            if (TYPE_SYSTEM.equals(n.getType())) return n;
        }
        return null;
    }

    /**
     * ADR-0042 §5 — a did-you-mean suffix for an UNRESOLVED object reference: the FQNs of
     * same-short-name objects that DO exist (typically in other packages), so the author can
     * qualify a bare ref they meant to point across a package boundary. Returns "" when no
     * same-short-name object exists. Mirrors the TS {@code didYouMeanHint}.
     */
    private static String didYouMeanHint(MetaRoot root, String ref) {
        int sep = ref.lastIndexOf(MetaData.PKG_SEPARATOR);
        String shortName = (sep >= 0) ? ref.substring(sep + MetaData.PKG_SEPARATOR.length()) : ref;
        StringBuilder candidates = new StringBuilder();
        for (MetaData child : root.getChildren(MetaData.class, false)) {
            if (!(child instanceof MetaObject)) continue;
            if (!shortName.equals(child.getShortName())) continue;
            if (candidates.length() > 0) candidates.append(", ");
            candidates.append(child.getName());
        }
        if (candidates.length() == 0) return "";
        return " An object named \"" + shortName + "\" exists in: " + candidates
            + ". Qualify it with its package (FQN).";
    }
}
