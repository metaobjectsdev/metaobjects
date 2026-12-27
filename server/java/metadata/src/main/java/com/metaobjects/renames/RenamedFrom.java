package com.metaobjects.renames;

import com.metaobjects.ErrorCode;
import com.metaobjects.MetaData;
import com.metaobjects.MetaDataException;
import com.metaobjects.MetaRoot;
import com.metaobjects.attr.MetaAttribute;
import com.metaobjects.database.ColumnNaming;
import com.metaobjects.field.MetaField;
import com.metaobjects.registry.ChildRequirement;
import com.metaobjects.registry.CommonAttributeDef;
import com.metaobjects.registry.MetaDataRegistry;
import com.metaobjects.registry.TypeDefinition;
import com.metaobjects.source.MetaSource;
import com.metaobjects.validation.NameFacet;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.UnaryOperator;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * {@code @renamedFrom} (ADR-0076): reading the map, and the five load-time checks on it.
 *
 * <p>An old name is one string of dot-joined parts; several are separated by commas. A part that
 * holds a dot or a comma is written in double quotes, with {@code ""} for a double quote.</p>
 *
 * <p>Whether an old column or table is still in a database is NOT a loader question:
 * {@code meta migrate} decides it. The loader checks only what the model alone can answer.</p>
 */
public final class RenamedFrom {

    /** The common attr. */
    public static final String ATTR_RENAMED_FROM = "renamedFrom";

    /** The map key for the item's own name. */
    public static final String KEY_NAME = "name";

    /** The schema of an old database name when the model names none. */
    public static final String DEFAULT_SCHEMA = "public";

    private static final Pattern NEEDS_QUOTES = Pattern.compile("[.,\"]");

    private RenamedFrom() {
    }

    /** One key of a {@code @renamedFrom} map with every old name its value lists. */
    public record Entry(String key, List<List<String>> oldNames) {
    }

    // ------------------------------------------------------------------
    // Reading
    // ------------------------------------------------------------------

    /**
     * The old names one value lists, or {@code null} when the text is not a list of dotted names
     * (an empty part, an unclosed quote, text beside a quoted part).
     */
    public static List<List<String>> parseOldNames(String text) {
        Parser parser = new Parser();
        for (int i = 0; i < text.length(); i++) {
            char ch = text.charAt(i);
            if (parser.inQuotes) {
                if (ch != '"') {
                    parser.current.append(ch);
                } else if (i + 1 < text.length() && text.charAt(i + 1) == '"') {
                    parser.current.append(ch);
                    i++;
                } else {
                    parser.inQuotes = false;
                }
            } else if (ch == '"') {
                if (parser.quoted || !parser.current.toString().isBlank()) return null;
                parser.current.setLength(0);
                parser.quoted = true;
                parser.inQuotes = true;
            } else if (ch == '.' || ch == ',') {
                if (!parser.endPart()) return null;
                if (ch == ',') parser.endName();
            } else if (!parser.quoted) {
                parser.current.append(ch);
            } else if (!Character.isWhitespace(ch)) {
                return null;
            }
        }
        if (parser.inQuotes || !parser.endPart()) return null;
        parser.endName();
        return parser.names;
    }

    private static final class Parser {
        private final List<List<String>> names = new ArrayList<>();
        private List<String> parts = new ArrayList<>();
        private final StringBuilder current = new StringBuilder();
        private boolean quoted;
        private boolean inQuotes;

        private boolean endPart() {
            String part = quoted ? current.toString() : current.toString().strip();
            current.setLength(0);
            quoted = false;
            if (part.isEmpty()) return false;
            parts.add(part);
            return true;
        }

        private void endName() {
            names.add(parts);
            parts = new ArrayList<>();
        }
    }

    /** An old name as it is written: a part holding a dot, a comma, a quote or outer space is quoted. */
    public static String formatOldName(List<String> parts) {
        List<String> written = new ArrayList<>(parts.size());
        for (String p : parts) {
            written.add(NEEDS_QUOTES.matcher(p).find() || !p.strip().equals(p)
                    ? "\"" + p.replace("\"", "\"\"") + "\"" : p);
        }
        return String.join(".", written);
    }

    /** The {@code @renamedFrom} map written ON this node, or {@code null} when it carries none. */
    private static Map<?, ?> ownMap(MetaData node) {
        // ADR-0039: own — a rename is a fact about the node that declares it. Read through `extends`,
        // one renamed base would claim its old name once for every child.
        if (!node.hasMetaAttr(ATTR_RENAMED_FROM, false)) return null;
        Object value = node.getMetaAttr(ATTR_RENAMED_FROM, false).getValue();
        return value instanceof Map<?, ?> map ? map : null;
    }

    private static Map<String, String> sorted(Map<?, ?> map) {
        Map<String, String> out = new TreeMap<>();
        for (Map.Entry<?, ?> entry : map.entrySet()) {
            if (entry.getKey() == null) continue;
            out.put(String.valueOf(entry.getKey()), entry.getValue() instanceof String s ? s : "");
        }
        return out;
    }

    /** The entries written ON this node, in key order. Keys whose value does not parse are left out. */
    public static List<Entry> entries(MetaData node) {
        Map<?, ?> map = ownMap(node);
        if (map == null) return List.of();
        List<Entry> entries = new ArrayList<>();
        sorted(map).forEach((key, value) -> {
            List<List<String>> oldNames = parseOldNames(value);
            if (oldNames != null) entries.add(new Entry(key, oldNames));
        });
        return entries;
    }

    /** The old names a node lists under one key. */
    public static List<List<String>> oldNamesOf(MetaData node, String key) {
        for (Entry e : entries(node)) {
            if (e.key().equals(key)) return e.oldNames();
        }
        return List.of();
    }

    /** True for a node written directly under the root: its name carries its package. */
    private static boolean isTopLevel(MetaData node) {
        return node.getParent() == null || node.getParent() instanceof MetaRoot;
    }

    /** A node's authored name; {@code ""} when it was written without one. */
    private static String authoredName(MetaData node) {
        if (node.isAutoNamed()) return "";
        String name = node.getShortName();
        return name == null ? "" : name;
    }

    /** A node's present name in full, as parts: {@code ["acme::crm::Customer", "email"]}. */
    public static List<String> presentNamePath(MetaData node) {
        List<String> path;
        if (isTopLevel(node)) {
            path = new ArrayList<>();
            path.add(node.isAutoNamed() ? "" : node.getName());
        } else {
            path = presentNamePath(node.getParent());
            path.add(authoredName(node));
        }
        return path;
    }

    /** The marked attributes a node may use as a key, with the form each declares. */
    public static Map<String, NameFacet> nameKeys(MetaData node, MetaDataRegistry registry) {
        Map<String, NameFacet> keys = new TreeMap<>();
        for (CommonAttributeDef def : registry.getCommonAttributes()) {
            if (def.names() != null) keys.put(def.name(), def.names());
        }
        TypeDefinition def = registry.getTypeDefinition(node.getType(), node.getSubType());
        if (def != null) {
            for (ChildRequirement req : def.getChildRequirements()) {
                if (MetaAttribute.TYPE_ATTR.equals(req.getExpectedType()) && req.getNames() != null) {
                    keys.put(req.getName(), req.getNames());
                }
            }
        }
        return keys;
    }

    private static String schemaOf(MetaSource source) {
        // ADR-0039: resolving — an inherited source's @schema lives on the super node.
        String schema = source.getSchema();
        return schema != null && !schema.isEmpty() ? schema : DEFAULT_SCHEMA;
    }

    private static boolean isAbstract(MetaData node) {
        // ADR-0039: own — abstractness belongs to the declaration and is never inherited.
        return node.hasMetaAttr(MetaData.ATTR_IS_ABSTRACT, false)
                && "true".equalsIgnoreCase(String.valueOf(node.getMetaAttr(MetaData.ATTR_IS_ABSTRACT, false).getValue()));
    }

    /**
     * The present value of a marked attribute in its full form, or {@code null} when the model alone
     * does not say (a column of a field on an abstract base: it depends on who extends it).
     */
    public static List<String> presentFullName(MetaData node, String key) {
        if (node instanceof MetaField<?> field && MetaField.ATTR_COLUMN.equals(key)) {
            MetaData owner = node.getParent();
            if (owner == null || isAbstract(owner)) return null;
            for (MetaSource source : owner.getChildren(MetaSource.class, true)) {
                if (source.isRdb() && MetaSource.ROLE_PRIMARY.equals(source.getRole())) {
                    return List.of(schemaOf(source), source.getPhysicalName(), ColumnNaming.resolve(field));
                }
            }
            return null;
        }
        // ADR-0039: resolving — the item's present value, wherever it is declared.
        Object value = node.hasMetaAttr(key) ? node.getMetaAttr(key).getValue() : null;
        if (node instanceof MetaSource source && source.isRdb()
                && (MetaSource.ATTR_TABLE.equals(key) || MetaSource.ATTR_VIEW.equals(key))) {
            Object name = key.equals(MetaSource.PHYSICAL_NAME_ATTR_BY_KIND.get(source.getEffectiveKind()))
                    ? source.getPhysicalName() : value;
            return name instanceof String s && !s.isEmpty() ? List.of(schemaOf(source), s) : null;
        }
        if (!(value instanceof String s) || s.isEmpty()) return null;
        List<List<String>> parsed = parseOldNames(s);
        return parsed != null ? parsed.get(0) : List.of(s);
    }

    // ------------------------------------------------------------------
    // The five checks
    // ------------------------------------------------------------------

    /** The five checks (ADR-0076), run over every node on the map as written there. */
    public static List<MetaDataException> validate(MetaData root, MetaDataRegistry registry) {
        Check check = new Check(root, registry);
        check.visit(root);
        return check.errors;
    }

    private static String label(MetaData node) {
        String head = node.getType() + "." + node.getSubType();
        if (!authoredName(node).isEmpty()) return head + " '" + String.join(".", presentNamePath(node)) + "'";
        // A source is often written without a name: say whose it is.
        MetaData owner = node.getParent();
        return owner != null && !(owner instanceof MetaRoot)
                ? head + " of '" + String.join(".", presentNamePath(owner)) + "'" : head;
    }

    /** What a caller must write for the {@code name} key on this node: {@code pkg::Object.member}. */
    private static String nameForm(MetaData node) {
        return "pkg::Object" + ".member".repeat(presentNamePath(node).size() - 1);
    }

    /** The full name a partial one most likely means: the missing leading parts are the present ones. */
    private static String fullSpelling(List<String> old, List<String> present, int size) {
        if (present == null || present.size() != size || old.size() > size) return null;
        List<String> parts = new ArrayList<>(present.subList(0, size - old.size()));
        parts.addAll(old);
        if (old.size() == size) {
            // Every part is there, so what is missing is the first one's package.
            String first = present.get(0);
            int at = first.lastIndexOf(MetaData.PKG_SEPARATOR);
            String pkg = at < 0 ? "" : first.substring(0, at + MetaData.PKG_SEPARATOR.length());
            parts.set(0, pkg + old.get(0));
        }
        return formatOldName(parts);
    }

    /** Every full name an item has or had, as written text: its own names under each of its owner's. */
    private static List<String> allNamePaths(MetaData node) {
        List<String> names = new ArrayList<>();
        for (List<String> old : oldNamesOf(node, KEY_NAME)) names.add(old.get(old.size() - 1));
        List<String> out = new ArrayList<>();
        if (isTopLevel(node)) {
            names.add(0, node.getName());
            for (String n : names) out.add(formatOldName(List.of(n)));
            return out;
        }
        names.add(0, authoredName(node));
        for (String p : allNamePaths(node.getParent())) {
            for (String n : names) out.add(p + "." + formatOldName(List.of(n)));
        }
        return out;
    }

    // ------------------------------------------------------------------
    // What an old name is called now, for any error that quotes one
    // ------------------------------------------------------------------

    private static final String REFERENCE =
            "((?:\\.\\.::|::)*)([A-Za-z0-9_$-]+(?:(?:::|\\.)[A-Za-z0-9_$-]+)*)";

    /**
     * One quoted reference in a message: {@code "Customer"}, {@code 'acme::crm::Customer.email'},
     * {@code "..::x::Y"}, and {@code [Customer]}, which is how several Java loader messages quote.
     */
    private static final Pattern QUOTED_REFERENCE =
            Pattern.compile("(['\"])" + REFERENCE + "\\1|\\[" + REFERENCE + "\\]");

    private static final Pattern NOT_A_WORD = Pattern.compile("[^A-Za-z0-9_$-]+");

    private static final Pattern ENDS_A_SENTENCE = Pattern.compile("[.!?]$");

    /** A member's old name alone, with the owner's present short name. */
    private record FormerMember(String owner, String oldName, String now) {
    }

    /** The names in use and the old ones, each old one with what it is called now. */
    private static final class FormerNames {
        /** Old full name, or old name without its package, to the present full name. */
        private final Map<String, String> paths = new HashMap<>();
        private final List<FormerMember> members = new ArrayList<>();
        private final Set<String> inUse = new HashSet<>();

        /** {@code names} holds every full name the node has or had, the present one first. */
        private void visit(MetaData node, List<String> names) {
            String now = names.get(0);
            inUse.add(now);
            inUse.add(withoutPackage(now));
            for (String old : names.subList(1, names.size())) {
                paths.putIfAbsent(old, now);
                paths.putIfAbsent(withoutPackage(old), now);
            }
            // Resolving: a reference may name an inherited member under any object that has it.
            List<MetaData> children = new ArrayList<>();
            Set<String> present = new HashSet<>();
            for (MetaData child : node.getChildren(MetaData.class, true)) {
                if (child instanceof MetaAttribute || authoredName(child).isEmpty()) continue;
                children.add(child);
                present.add(authoredName(child));
            }
            for (MetaData child : children) {
                String name = authoredName(child);
                List<String> own = formerSimpleNames(child);
                for (String oldName : own) {
                    if (!present.contains(oldName)) {
                        members.add(new FormerMember(node.getShortName(), oldName, now + "." + name));
                    }
                }
                List<String> below = new ArrayList<>();
                for (String p : names) {
                    below.add(p + "." + name);
                    for (String n : own) below.add(p + "." + n);
                }
                visit(child, below);
            }
        }

        /** The renamed item a quoted reference names: itself, or the nearest owner on its path. */
        private Map.Entry<String, String> renamedTo(String reference) {
            for (String path = reference; ; path = path.substring(0, path.lastIndexOf('.'))) {
                // A name that exists is not an old one, whatever an item elsewhere was called.
                if (inUse.contains(path)) return null;
                String now = paths.get(path);
                if (now != null) return Map.entry(path, now);
                if (path.indexOf('.') < 0) return null;
            }
        }

        private String hint(String message) {
            if (message.contains("@" + ATTR_RENAMED_FROM)) return "";
            Set<String> words = Arrays.stream(NOT_A_WORD.split(message)).collect(Collectors.toSet());
            Map<String, String> found = new LinkedHashMap<>();
            Matcher m = QUOTED_REFERENCE.matcher(message);
            while (m.find()) {
                boolean quoted = m.group(1) != null;
                String climb = m.group(quoted ? 2 : 4);
                String name = m.group(quoted ? 3 : 5);
                // A relative reference has no full name of its own: look it up without its package.
                String reference = climb.isEmpty() ? name : withoutPackage(name);
                Map.Entry<String, String> hit = renamedTo(reference);
                if (hit != null) {
                    found.put(hit.getKey(), hit.getValue());
                } else if (reference.indexOf('.') < 0 && !reference.contains(MetaData.PKG_SEPARATOR)) {
                    for (FormerMember member : members) {
                        if (member.oldName().equals(reference) && words.contains(member.owner())) {
                            found.put(reference, member.now());
                            break;
                        }
                    }
                }
            }
            if (found.isEmpty()) return "";
            StringBuilder out = new StringBuilder(ENDS_A_SENTENCE.matcher(message).find() ? "" : ".");
            found.forEach((old, now) -> out.append(" '").append(old).append("' is an old name: it was renamed to '")
                    .append(now).append("'."));
            return out.toString();
        }
    }

    /** The old names of the item itself, without its owner or package. */
    public static List<String> formerSimpleNames(MetaData node) {
        List<String> names = new ArrayList<>();
        // An entry that differs only in its owner leaves the item's own name as it was.
        for (List<String> old : oldNamesOf(node, KEY_NAME)) {
            String last = old.get(old.size() - 1);
            if (!last.equals(authoredName(node))) names.add(last);
        }
        return names;
    }

    private static String withoutPackage(String fullName) {
        int dot = fullName.indexOf('.');
        String head = dot < 0 ? fullName : fullName.substring(0, dot);
        int at = head.lastIndexOf(MetaData.PKG_SEPARATOR);
        return at < 0 ? fullName : fullName.substring(at + MetaData.PKG_SEPARATOR.length());
    }

    /**
     * A function giving the sentence to put after a message that quotes a former name, or
     * {@code ""} when it quotes none. One rule for every check that reports a name it cannot
     * find, so no check has to know about renames. A member's old name written alone counts only
     * when the message also names its owner. A message about {@code @renamedFrom} itself gets
     * nothing.
     */
    public static UnaryOperator<String> formerNameHints(MetaData root) {
        FormerNames former = new FormerNames();
        for (MetaData node : root.getChildren(MetaData.class, true)) {
            if (node instanceof MetaAttribute || authoredName(node).isEmpty()) continue;
            List<String> names = new ArrayList<>();
            names.add(node.getName());
            for (List<String> old : oldNamesOf(node, KEY_NAME)) names.add(old.get(0));
            former.visit(node, names);
        }
        return former.paths.isEmpty() ? message -> "" : former::hint;
    }

    /** True when the node was written with a name of its own. */
    public static boolean isNamed(MetaData node) {
        return !authoredName(node).isEmpty();
    }

    /** One run of the checks over one tree. */
    private static final class Check {
        private final MetaData root;
        private final MetaDataRegistry registry;
        private final List<MetaDataException> errors = new ArrayList<>();
        /** An old name may be claimed once: address of the claim to the first item that claims it. */
        private final Map<String, MetaData> claims = new HashMap<>();
        private MetaData node;

        private Check(MetaData root, MetaDataRegistry registry) {
            this.root = root;
            this.registry = registry;
        }

        private void visit(MetaData current) {
            checkNode(current);
            // ADR-0039: own — each node is visited once, where it is declared.
            for (MetaData child : current.getChildren(MetaData.class, false)) {
                if (!(child instanceof MetaAttribute)) visit(child);
            }
        }

        private void fail(String message) {
            fail(message, ErrorCode.ERR_BAD_ATTR_VALUE);
        }

        private void fail(String message, ErrorCode code) {
            errors.add(new MetaDataException(
                    label(node) + " attribute '@" + ATTR_RENAMED_FROM + "' " + message, code, node.getSource()));
        }

        private void checkNode(MetaData current) {
            // A value that is not a map is the parser's error already.
            Map<?, ?> map = ownMap(current);
            if (map == null) return;
            node = current;

            Map<String, NameFacet> marked = nameKeys(node, registry);
            List<String> legal = new ArrayList<>();
            if (!authoredName(node).isEmpty() && !(node instanceof MetaRoot)) legal.add(KEY_NAME);
            legal.addAll(marked.keySet());

            for (Map.Entry<String, String> entry : sorted(map).entrySet()) {
                checkEntry(entry.getKey(), entry.getValue(), marked, legal);
            }
        }

        private void checkEntry(String key, String value, Map<String, NameFacet> marked, List<String> legal) {
            if (!legal.contains(key)) {
                fail("has the key '" + key + "', which is not a name of this item. Legal keys: "
                        + (legal.isEmpty() ? "none" : String.join(", ", legal)) + ".");
                return;
            }
            if (value.isBlank()) {
                fail("key '" + key + "' must be one non-empty string. Write several old names in that string, separated by commas.");
                return;
            }
            boolean isName = KEY_NAME.equals(key);
            List<String> present = isName ? presentNamePath(node) : presentFullName(node, key);
            String form = isName ? nameForm(node) : marked.get(key).form();
            int size = form.split("\\.").length;
            List<List<String>> oldNames = parseOldNames(value);
            if (oldNames == null) {
                fail("key '" + key + "' cannot be read: '" + value + "'. Write each old name as " + form
                        + ", separated by commas, with a part that holds a dot or a comma in double quotes.");
                return;
            }
            for (List<String> old : oldNames) {
                String written = formatOldName(old);
                boolean needsPackage = isName && present.get(0).contains(MetaData.PKG_SEPARATOR)
                        && !old.get(0).contains(MetaData.PKG_SEPARATOR);
                if (old.size() != size || needsPackage) {
                    String full = fullSpelling(old, present, size);
                    fail("key '" + key + "' must be a full old name, " + form + ", but is '" + written + "'."
                            + (full != null ? " Write '" + full + "'." : ""));
                    continue;
                }
                if (isName) checkOldName(old, written);
                else checkOldValue(key, written, present);
            }
        }

        private void checkOldName(List<String> old, String written) {
            String oldName = old.get(old.size() - 1);
            List<MetaData> siblings = new ArrayList<>();
            String owner = "";
            if (isTopLevel(node)) {
                // ADR-0039: own — the root extends nothing; these are the declared top-level items.
                for (MetaData c : root.getChildren(MetaData.class, false)) {
                    if (oldName.equals(c.getName())) siblings.add(c);
                }
            } else {
                MetaData parent = node.getParent();
                if (!allNamePaths(parent).contains(formatOldName(old.subList(0, old.size() - 1)))) {
                    List<String> here = presentNamePath(parent);
                    here.add(oldName);
                    fail("key '" + KEY_NAME + "' names '" + written + "', a member of another item. A renamed member stays in its own object: "
                                    + "write '" + formatOldName(here) + "'. Moving a member to another object is not a rename.",
                            ErrorCode.ERR_RENAMED_FROM_OTHER_OWNER);
                    return;
                }
                owner = formatOldName(presentNamePath(parent));
                // Resolving: an inherited member of that name is in use too.
                for (MetaData c : parent.getChildren(MetaData.class, true)) {
                    if (oldName.equals(authoredName(c))) siblings.add(c);
                }
            }
            if (siblings.stream().anyMatch(c -> c.getType().equals(node.getType()))) {
                fail("key '" + KEY_NAME + "' names '" + written + "', which is in use now. Remove it from the entry.",
                        ErrorCode.ERR_RENAMED_FROM_IN_USE);
                return;
            }
            claim(KEY_NAME + "\n" + node.getType() + "\n" + owner + "\n" + oldName, KEY_NAME, written);
        }

        private void checkOldValue(String key, String written, List<String> present) {
            if (present != null && formatOldName(present).equals(written)) {
                fail("key '" + key + "' names '" + written + "', which is this item's present value. Remove it from the entry.",
                        ErrorCode.ERR_RENAMED_FROM_IN_USE);
                return;
            }
            claim(key + "\n" + node.getType() + "\n" + written, key, written);
        }

        private void claim(String address, String key, String written) {
            MetaData first = claims.get(address);
            if (first != null && first != node) {
                fail("key '" + key + "' names '" + written + "', which " + label(first)
                        + " claims too. One item had that name: keep one entry.", ErrorCode.ERR_RENAMED_FROM_IN_USE);
                return;
            }
            claims.put(address, node);
        }
    }
}
