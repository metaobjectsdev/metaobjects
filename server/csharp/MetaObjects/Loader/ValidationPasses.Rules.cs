// ADR-0066 — cross-node rules for operations (slice A) and lifecycles (slice B).
//
// Ported rule-for-rule, WITH THE SAME MESSAGE TEXT, from the TS reference
// server/typescript/packages/metadata/src/loader/rules-validation.ts; the fixtures under
// fixtures/conformance/ (`error-rules-*`, with the positive `rules-*` cases) are the contract.
//
// One broken rule yields one error:
//   - Each error's source is the offending node: the transition, the enum field (L3), the
//     entity (L2b), the operation or the binding.
//   - An operation whose @inputRef / @outputRef fails O1 is not checked further; one whose
//     target fails O2 or O3 is not checked for O4 or B1.
//   - An error is reported once per (node, code), so a broken transition on an abstract base
//     is reported once, not once per inheritor.
//
// Rules:
//   L1 ERR_TRANSITION_NOT_ON_ENTITY   a transition under an enum field not declared on an object.entity
//   L2 ERR_TRANSITION_NOT_ON_ENTITY   a concrete entity with a lifecycle and a source, none of them writable
//                                      (on the entity). An entity with no relational source (none, or only
//                                      source.document / source.search) is inert (LifecycleIsLive).
//   L3 ERR_LIFECYCLE_NO_INITIAL       an enum field declaring transitions has no @default
//   L4 ERR_TRANSITION_UNKNOWN_STATE   a @from or @to value is not one of the enum's @values
//   L5 ERR_TRANSITION_NAME_COLLISION  a transition named create/get/list/update/delete, in any case
//   L6 ERR_TRANSITION_NAME_COLLISION  two transitions of one entity (across its lifecycles) share a
//                                      name, compared without case
//   L7 ERR_BAD_ATTR_VALUE             @condition names a field the entity does not have, or is not boolean
//   L8 ERR_BAD_ATTR_VALUE             @from is empty
//   L9 ERR_BAD_ATTR_VALUE             a lifecycle field is an array (@isArray: true)
//   L10 ERR_LIFECYCLE_REDECLARED      an entity redeclares an inherited lifecycle field without
//                                      extending it, so the base's transitions would be lost
//   P1 ERR_PERMISSION_PUBLIC_CONFLICT @public: true with @permission (operation or transition)
//   P2 ERR_BAD_ATTR_VALUE             @permission is not a dotted identifier path (PERMISSION_NAME_PATTERN)
//   O0 ERR_TRANSITION_NAME_COLLISION  an operation named create/get/list/update/delete, in any case
//   O6 ERR_TRANSITION_NAME_COLLISION  two operations of one package share a name, compared without case, in
//                                      one API or across its APIs; one operation declared twice merges, and
//                                      the same operation declared identically in two APIs is exposed twice (SameOperation)
//   O1 ERR_OPERATION_SHAPE            @inputRef is not an object.value; @outputRef is not an entity, projection or value
//   O2 ERR_OPERATION_TARGET_UNRESOLVED @objectRef is not an object.entity, or a command lists
//                                      @transitions and no target is declared or derivable
//   O3 ERR_OPERATION_TARGET_MISMATCH  a declared @objectRef disagrees with the derived target
//   O4 ERR_OPERATION_UNKNOWN_TRANSITION a @transitions name is not a transition of the target
//   O5 ERR_BAD_ATTR_VALUE             an @errors code is not lower snake case, is listed twice, or is
//                                      one the route answers itself (RESERVED_ERROR_CODES)
//   P3 ERR_TRANSITION_NAME_COLLISION  two permission points ask the policy about one permission name, and at
//                                      least one of the two names is derived (two DECLARED @permission values
//                                      may be equal: that sharing is the point)
//   B1 ERR_BINDING_PATH_MISMATCH      a binding.rest @path's placeholders are not the target's key fields
//                                      (a keyed operation) or are not empty (an unkeyed one)
//   B2 ERR_BINDING_PATH_MISMATCH      two binding.rest of one API declaring a @path have the same
//                                      effective method and the same path once placeholder names are ignored
//
// Operations of an api.eventing or api.batch (event, export, import) are not commands or queries:
// only O1 applies to them, with three rules of their own:
//   D1 ERR_BAD_ATTR_VALUE             an operation.export @availableBy does not have the form its
//                                      @frequency gives (AVAILABLE_BY_PATTERNS)
//   D2 ERR_BAD_ATTR_VALUE             a binding.file @fileName holds a placeholder other than {date} or
//                                      {timestamp}, or an unclosed brace
//   D3 ERR_BAD_ATTR_VALUE             an operation.event @key is not an effective field of the
//                                      object its @outputRef names

using System.Text.RegularExpressions;
using MetaObjects.Core.Transition;
using MetaObjects.Meta;

namespace MetaObjects.Loader;

public static partial class ValidationPasses
{
    private static readonly string ReservedOperationNameList = string.Join(", ", RESERVED_OPERATION_NAMES);

    private static readonly Regex BindingPlaceholder = new(@"\{([^}]*)\}", RegexOptions.CultureInvariant);

    /// <summary><c>"Entity.field.transition"</c> for a transition, <c>"Api.operation"</c> for an operation.</summary>
    private static string RulesLabel(MetaData node)
    {
        var parts = new List<string>();
        // A binding is unnamed: its label is its operation's.
        for (MetaData? n = node; n is not null && n.Parent is not null; n = n.Parent)
        {
            if (n.Name != "") parts.Insert(0, n.Name);
        }
        return string.Join(".", parts);
    }

    private static readonly HashSet<string> ReservedErrorCodes = new(RESERVED_ERROR_CODES, StringComparer.Ordinal);

    /// <summary>A derived name is compared without case: a command, a permission constant or a file named
    /// from it collides with another that differs only in case on a case-folding target.</summary>
    private static bool IsReservedName(string name) =>
        RESERVED_OPERATION_NAMES.Contains(name.ToLowerInvariant());

    private static string RulesQuoteList(IEnumerable<string> xs) => string.Join(", ", xs.Select(x => $"\"{x}\""));

    private sealed class RulesErrorSink
    {
        public readonly List<MetaError> Errors = [];
        private readonly Dictionary<MetaData, HashSet<ErrorCode>> _seen = new(ReferenceEqualityComparer.Instance);

        public void Add(MetaData node, ErrorCode code, string message)
        {
            if (!_seen.TryGetValue(node, out var codes)) _seen[node] = codes = [];
            if (!codes.Add(code)) return;
            Errors.Add(new MetaError(message, code, Envelope: node.Source));
        }
    }

    /// <summary>P1 and P2 for an operation or a transition.</summary>
    private static void CheckPermission(MetaData node, RulesErrorSink sink)
    {
        var permission = node.Attr(OPERATION_ATTR_PERMISSION);
        if (node.Attr(OPERATION_ATTR_PUBLIC) is true && permission is not null)
        {
            sink.Add(node, ErrorCode.ERR_PERMISSION_PUBLIC_CONFLICT,
                $"{node.Type}.{node.SubType} \"{RulesLabel(node)}\" declares both @public: true and @permission; a public {node.Type} calls no permission check, so remove one.");
        }
        if (permission is string name && !PERMISSION_NAME_PATTERN.IsMatch(name))
        {
            sink.Add(node, ErrorCode.ERR_BAD_ATTR_VALUE,
                $"{node.Type}.{node.SubType} \"{RulesLabel(node)}\" @permission \"{name}\" is not a dotted identifier path; use names of letters, digits and _ joined by \".\" (a package prefix may use \"::\"), such as \"purchasing.approve\".");
        }
    }

    /// <summary>L1, L3, L4, L5, L7 and P1 for the transitions declared on one field.</summary>
    private static void CheckDeclaredTransitions(MetaData field, RulesErrorSink sink)
    {
        // ADR-0039: own — each transition is checked where it is declared.
        var declared = field.OwnChildren().Where(c => c.Type == TYPE_TRANSITION && c.SubType == TRANSITION_SUBTYPE_ACTION).ToList();
        if (declared.Count == 0) return;
        var owner = field.Parent;
        if (owner is null || owner.Type != TYPE_OBJECT || owner.SubType != OBJECT_SUBTYPE_ENTITY)
        {
            var where = owner is null || owner.Type != TYPE_OBJECT ? "the document root" : $"object.{owner.SubType} \"{owner.Name}\"";
            foreach (var t in declared)
            {
                sink.Add(t, ErrorCode.ERR_TRANSITION_NOT_ON_ENTITY,
                    $"transition.action \"{RulesLabel(t)}\" is declared on a field of {where}; a lifecycle belongs to an object.entity with a writable source.");
            }
            return;
        }
        if (field.SubType == FIELD_SUBTYPE_ENUM && field.Attr(FIELD_ATTR_DEFAULT) is not string)
        {
            sink.Add(field, ErrorCode.ERR_LIFECYCLE_NO_INITIAL,
                $"field.enum \"{RulesLabel(field)}\" declares transitions but no @default; its @default is the lifecycle's initial state.");
        }
        if (field.ResolvedIsArray())
        {
            sink.Add(field, ErrorCode.ERR_BAD_ATTR_VALUE,
                $"field.{field.SubType} \"{RulesLabel(field)}\" declares transitions but is an array (@isArray: true); a lifecycle's state is one value.");
        }
        var stateList = Lifecycles.StringList(field, FIELD_ATTR_VALUES).Distinct(StringComparer.Ordinal).ToList();
        var states = stateList.ToHashSet(StringComparer.Ordinal);
        foreach (var t in declared)
        {
            CheckPermission(t, sink);
            if (Lifecycles.TransitionFrom(t).Count == 0)
            {
                sink.Add(t, ErrorCode.ERR_BAD_ATTR_VALUE,
                    $"transition.action \"{RulesLabel(t)}\" @from is empty; name at least one state the transition leaves.");
            }
            var to = Lifecycles.TransitionTo(t);
            var unknown = Lifecycles.TransitionFrom(t).Concat(to is null ? [] : [to])
                .Distinct(StringComparer.Ordinal).Where(s => !states.Contains(s)).ToList();
            if (unknown.Count > 0)
            {
                sink.Add(t, ErrorCode.ERR_TRANSITION_UNKNOWN_STATE,
                    $"transition.action \"{RulesLabel(t)}\" names {RulesQuoteList(unknown)}, which {(unknown.Count == 1 ? "is not a member" : "are not members")} of \"{field.Name}\" @values ({RulesQuoteList(stateList)}).");
            }
            if (IsReservedName(t.Name))
            {
                sink.Add(t, ErrorCode.ERR_TRANSITION_NAME_COLLISION,
                    $"transition.action \"{RulesLabel(t)}\" is named \"{t.Name}\", which is a derived CRUD verb ({ReservedOperationNameList}); rename it.");
            }
            var condition = t.Attr(TRANSITION_ATTR_CONDITION);
            if (condition is not null && owner is MetaObject ownerObject)
            {
                var message = ConditionMessage(condition, ownerObject, $"transition.action \"{RulesLabel(t)}\" @condition");
                if (message is not null) sink.Add(t, ErrorCode.ERR_BAD_ATTR_VALUE, message);
            }
        }
    }

    /// <summary>Every field declared in the tree: at the root and on every object.</summary>
    private static List<MetaData> RulesDeclaredFields(MetaData root)
    {
        var output = new List<MetaData>();
        // ADR-0039: own — a structural walk over the declarations themselves.
        foreach (var top in root.OwnChildren())
        {
            if (top.Type == TYPE_FIELD) output.Add(top);
            else if (top.Type == TYPE_OBJECT) output.AddRange(top.OwnChildren().Where(c => c.Type == TYPE_FIELD));
        }
        return output;
    }

    /// <summary>L10: an entity's field named like an ancestor's lifecycle field that does not carry that
    /// lifecycle's transitions. Redeclaring the field replaces it, so the base's state machine would
    /// silently stop applying to this entity.</summary>
    private static void CheckRedeclaredLifecycles(MetaData entity, RulesErrorSink sink)
    {
        foreach (var ancestor in Lifecycles.EntityLineage(entity).Skip(1))
        {
            // ADR-0039: own — the lifecycle fields the ancestor itself declares.
            foreach (var baseField in ancestor.OwnChildren())
            {
                if (baseField.Type != TYPE_FIELD) continue;
                var baseTransitions = Lifecycles.LifecycleTransitionsOf(ancestor, baseField);
                if (baseTransitions.Count == 0) continue;
                var field = entity.Children().FirstOrDefault(c => c.Type == TYPE_FIELD && c.Name == baseField.Name);
                if (field is null || ReferenceEquals(field, baseField)) continue;
                var kept = Lifecycles.LifecycleTransitionsOf(entity, field).ToHashSet(ReferenceEqualityComparer.Instance);
                if (baseTransitions.All(kept.Contains)) continue;
                sink.Add(field, ErrorCode.ERR_LIFECYCLE_REDECLARED,
                    $"field.{field.SubType} \"{RulesLabel(field)}\" redeclares \"{RulesLabel(baseField)}\", which has a lifecycle, and drops its transitions; extend it (\"extends\": \"{ancestor.Name}.{baseField.Name}\") or give the field another name.");
            }
        }
    }

    /// <summary>L2, L6 and L10 for one entity, over its effective (inherited) lifecycles.</summary>
    private static void CheckEntityLifecycles(MetaData entity, RulesErrorSink sink)
    {
        CheckRedeclaredLifecycles(entity, sink);
        var transitions = Lifecycles.EntityTransitions(entity);
        if (transitions.Count == 0) return;
        var byName = new Dictionary<string, MetaData>(StringComparer.Ordinal);
        foreach (var t in transitions)
        {
            var key = t.Name.ToLowerInvariant();
            if (!byName.TryGetValue(key, out var first))
            {
                byName[key] = t;
            }
            else if (!ReferenceEquals(first, t))
            {
                sink.Add(t, ErrorCode.ERR_TRANSITION_NAME_COLLISION,
                    $"transition.action \"{RulesLabel(t)}\" has the same name as \"{RulesLabel(first)}\" (names are compared without case); the transitions of \"{entity.Name}\" share one namespace (each may derive a command), so rename one.");
            }
        }
        if (!entity.IsAbstract && Lifecycles.LifecycleIsLive(entity) &&
            !entity.Children().Any(c => c is MetaSource ms && ms.IsWritable()))
        {
            sink.Add(entity, ErrorCode.ERR_TRANSITION_NOT_ON_ENTITY,
                $"object.entity \"{entity.Name}\" has a lifecycle (transitions on {RulesQuoteList(transitions.Select(t => t.Parent?.Name ?? "").Distinct(StringComparer.Ordinal))}) and a source, but no writable one; a transition is a guarded update of a stored row. (An entity with no relational source may carry a lifecycle: it is inert until a source.rdb is added.)");
        }
    }

    /// <summary>O1 — an operation's @inputRef and @outputRef shapes. False when one is wrong.</summary>
    private static bool CheckShapes(MetaData op, RulesErrorSink sink)
    {
        if (op.Attr(OPERATION_ATTR_INPUT_REF) is string inputRef)
        {
            var input = Lifecycles.ResolveObjectOn(op, inputRef);
            if (input is null || input.SubType != OBJECT_SUBTYPE_VALUE)
            {
                sink.Add(op, ErrorCode.ERR_OPERATION_SHAPE,
                    $"operation.{op.SubType} \"{RulesLabel(op)}\" @inputRef \"{inputRef}\" {(input is null ? "names no object" : $"is an object.{input.SubType}")}; an operation's input is an object.value.");
                return false;
            }
        }
        if (op.Attr(OPERATION_ATTR_OUTPUT_REF) is string outputRef)
        {
            var output = Lifecycles.ResolveObjectOn(op, outputRef);
            var legal = output is not null &&
                (output.SubType == OBJECT_SUBTYPE_ENTITY || output.SubType == OBJECT_SUBTYPE_PROJECTION || output.SubType == OBJECT_SUBTYPE_VALUE);
            if (!legal)
            {
                sink.Add(op, ErrorCode.ERR_OPERATION_SHAPE,
                    $"operation.{op.SubType} \"{RulesLabel(op)}\" @outputRef \"{outputRef}\" {(output is null ? "names no object" : $"is an object.{output.SubType}")}; an operation returns an object.entity, object.projection or object.value.");
                return false;
            }
        }
        return true;
    }

    /// <summary>The checks for one operation of an api.eventing or api.batch: its shapes (O1), the form of an
    /// export's @availableBy (D1), the placeholders of each binding.file @fileName (D2) and an event's @key (D3).</summary>
    private static void CheckDeliveryOperation(MetaData op, RulesErrorSink sink)
    {
        if (!CheckShapes(op, sink)) return;
        if (op.SubType == OPERATION_SUBTYPE_EVENT && op.Attr(OPERATION_ATTR_KEY) is string key
            && op.Attr(OPERATION_ATTR_OUTPUT_REF) is string outputRef
            && Lifecycles.ResolveObjectOn(op, outputRef) is { } output
            && !output.Children().Any(c => c.Type == TYPE_FIELD && c.Name == key))
        {
            sink.Add(op, ErrorCode.ERR_BAD_ATTR_VALUE,
                $"operation.event \"{RulesLabel(op)}\" @key \"{key}\" is not a field of \"{output.Name}\"; @key names the payload field whose events stay in order.");
        }
        if (op.Attr(OPERATION_ATTR_AVAILABLE_BY) is string availableBy && op.Attr(OPERATION_ATTR_FREQUENCY) is string frequency
            && AVAILABLE_BY_PATTERNS.TryGetValue(frequency, out var pattern) && !pattern.IsMatch(availableBy))
        {
            sink.Add(op, ErrorCode.ERR_BAD_ATTR_VALUE,
                $"operation.{op.SubType} \"{RulesLabel(op)}\" @availableBy \"{availableBy}\" is not a {frequency} time; a {frequency} file's @availableBy is written like \"{AVAILABLE_BY_EXAMPLES[frequency]}\" (UTC).");
        }
        // ADR-0039: own — a binding is checked on the operation that declares it.
        foreach (var b in op.OwnChildren())
        {
            if (b.Type != TYPE_BINDING || b.SubType != BINDING_SUBTYPE_FILE) continue;
            if (b.Attr(BINDING_ATTR_FILE_NAME) is not string fileName) continue;
            if (FileNamePlaceholderProblem(fileName) is { } bad)
            {
                sink.Add(b, ErrorCode.ERR_BAD_ATTR_VALUE,
                    $"binding.file on \"{RulesLabel(b)}\" @fileName \"{fileName}\" {bad}; the placeholders are {{{string.Join("} and {", FILE_NAME_PLACEHOLDERS)}}}.");
            }
        }
    }

    private static readonly Regex FileNameBraces = new(@"\{([^{}]*)\}", RegexOptions.CultureInvariant);

    /// <summary>What is wrong with a @fileName's placeholders, or null when nothing is.</summary>
    private static string? FileNamePlaceholderProblem(string fileName)
    {
        foreach (Match m in FileNameBraces.Matches(fileName))
        {
            if (!FILE_NAME_PLACEHOLDERS.Contains(m.Groups[1].Value, StringComparer.Ordinal))
                return $"holds the placeholder {{{m.Groups[1].Value}}}";
        }
        return FileNameBraces.Replace(fileName, "").IndexOfAny(['{', '}']) >= 0 ? "has an unmatched brace" : null;
    }

    /// <summary>O0-O5, P1 and B1 for one operation.</summary>
    private static void CheckOperation(MetaData op, RulesErrorSink sink)
    {
        if (IsReservedName(op.Name))
        {
            sink.Add(op, ErrorCode.ERR_TRANSITION_NAME_COLLISION,
                $"operation.{op.SubType} \"{RulesLabel(op)}\" is named \"{op.Name}\", which is a derived CRUD verb ({ReservedOperationNameList}); rename it.");
        }
        CheckPermission(op, sink);

        var errorCodes = Lifecycles.StringList(op, OPERATION_ATTR_ERRORS);
        var bad = errorCodes.Where(c => !BUSINESS_ERROR_CODE_PATTERN.IsMatch(c)).ToList();
        var dup = errorCodes.Where((c, i) => errorCodes.ToList().IndexOf(c) != i).ToList();
        var reserved = errorCodes.Where(ReservedErrorCodes.Contains).Distinct(StringComparer.Ordinal).ToList();
        if (bad.Count > 0 || dup.Count > 0 || reserved.Count > 0)
        {
            var dupSet = dup.Distinct(StringComparer.Ordinal).ToList();
            var why = bad.Count > 0
                ? $"{RulesQuoteList(bad)} {(bad.Count == 1 ? "is not a" : "are not")} lower snake case code{(bad.Count == 1 ? "" : "s")}"
                : dup.Count > 0
                    ? $"{RulesQuoteList(dupSet)} {(dupSet.Count == 1 ? "is" : "are")} listed twice"
                    : $"{RulesQuoteList(reserved)} {(reserved.Count == 1 ? "is a code" : "are codes")} the route answers itself ({string.Join(", ", RESERVED_ERROR_CODES)})";
            sink.Add(op, ErrorCode.ERR_BAD_ATTR_VALUE, $"operation.{op.SubType} \"{RulesLabel(op)}\" @errors: {why}.");
        }

        // O1 — shapes.
        if (!CheckShapes(op, sink)) return;

        // O2, O3 — the target.
        var derived = Lifecycles.DeriveOperationTarget(op)?.Entity;
        var target = derived;
        if (op.Attr(OPERATION_ATTR_OBJECT_REF) is string objectRef)
        {
            var declared = Lifecycles.ResolveObjectOn(op, objectRef);
            if (declared is null || declared.SubType != OBJECT_SUBTYPE_ENTITY)
            {
                sink.Add(op, ErrorCode.ERR_OPERATION_TARGET_UNRESOLVED,
                    $"operation.{op.SubType} \"{RulesLabel(op)}\" @objectRef \"{objectRef}\" {(declared is null ? "names no object" : $"is an object.{declared.SubType}")}; an operation acts on an object.entity.");
                return;
            }
            if (derived is not null && !ReferenceEquals(derived, declared))
            {
                sink.Add(op, ErrorCode.ERR_OPERATION_TARGET_MISMATCH,
                    $"operation.{op.SubType} \"{RulesLabel(op)}\" @objectRef names \"{declared.Name}\", but its input and output derive \"{derived.Name}\"; remove @objectRef or make them agree.");
                return;
            }
            target = declared;
        }
        var transitions = op.SubType == OPERATION_SUBTYPE_COMMAND ? Lifecycles.StringList(op, OPERATION_ATTR_TRANSITIONS) : [];
        if (transitions.Count > 0 && target is null)
        {
            sink.Add(op, ErrorCode.ERR_OPERATION_TARGET_UNRESOLVED,
                $"operation.command \"{RulesLabel(op)}\" lists @transitions but has no target entity: the @inputRef does not borrow one entity's whole primary key (each key field extended exactly once), no @outputRef has a base entity, and there is no @objectRef.");
            return;
        }

        // O4 — the transitions it may make.
        if (target is not null && transitions.Count > 0)
        {
            var known = Lifecycles.EntityTransitions(target).Select(t => t.Name).ToHashSet(StringComparer.Ordinal);
            var unknown = transitions.Distinct(StringComparer.Ordinal).Where(n => !known.Contains(n)).ToList();
            if (unknown.Count > 0)
            {
                sink.Add(op, ErrorCode.ERR_OPERATION_UNKNOWN_TRANSITION,
                    $"operation.command \"{RulesLabel(op)}\" @transitions names {RulesQuoteList(unknown)}, which {(unknown.Count == 1 ? "is not a transition" : "are not transitions")} of \"{target.Name}\".");
            }
        }

        // B1 — binding paths.
        // ADR-0039: own — a binding is checked on the operation that declares it.
        foreach (var b in op.OwnChildren())
        {
            if (b.Type != TYPE_BINDING || b.SubType != BINDING_SUBTYPE_REST) continue;
            if (b.Attr(BINDING_ATTR_PATH) is not string path) continue;
            var placeholders = BindingPlaceholder.Matches(path).Select(m => m.Groups[1].Value).ToList();
            IReadOnlyList<string> expected = target is not null && Lifecycles.OperationIsKeyed(op) ? Lifecycles.PrimaryKeyFields(target) : [];
            var sortedPlaceholders = placeholders.Order(StringComparer.Ordinal).ToList();
            var sortedExpected = expected.Order(StringComparer.Ordinal).ToList();
            var same = sortedPlaceholders.Count == sortedExpected.Count && sortedPlaceholders.SequenceEqual(sortedExpected);
            if (!same)
            {
                sink.Add(b, ErrorCode.ERR_BINDING_PATH_MISMATCH,
                    $"binding.rest on \"{RulesLabel(b)}\" @path \"{path}\" has placeholders [{RulesQuoteList(placeholders)}]; " +
                    (expected.Count == 0
                        ? $"\"{RulesLabel(op)}\" addresses no row by key, so its path takes none."
                        : $"\"{RulesLabel(op)}\" addresses one \"{target!.Name}\" by key, so its path takes exactly [{RulesQuoteList(expected)}]."));
            }
        }
    }

    /// <summary>ADR-0066 — the rules pass. Runs after reference-bearing validation, before freeze.</summary>
    public static IReadOnlyList<MetaError> ValidateRules(MetaData root)
    {
        var sink = new RulesErrorSink();
        foreach (var field in RulesDeclaredFields(root)) CheckDeclaredTransitions(field, sink);
        foreach (var obj in root.Children())
        {
            if (obj.Type == TYPE_OBJECT && obj.SubType == OBJECT_SUBTYPE_ENTITY) CheckEntityLifecycles(obj, sink);
        }
        // O6 — keyed by package, then by the name without case.
        var byName = new Dictionary<string, MetaData>(StringComparer.Ordinal);
        foreach (var api in root.Children())
        {
            if (api.Type != TYPE_API) continue;
            var ops = api.Children().Where(c => c.Type == TYPE_OPERATION).ToList();
            if (api.SubType != API_SUBTYPE_OPERATIONAL)
            {
                foreach (var op in ops) CheckDeliveryOperation(op, sink);
                continue;
            }
            foreach (var op in ops) CheckOperation(op, sink);
            foreach (var op in ops)
            {
                var pkg = NamingRefs.EffectivePackageOf(api);
                var key = $"{pkg}\0{op.Name.ToLowerInvariant()}";
                if (!byName.TryGetValue(key, out var first)) byName[key] = op;
                else if (!ReferenceEquals(first, op) && !SameOperation(first, op))
                {
                    sink.Add(op, ErrorCode.ERR_TRANSITION_NAME_COLLISION,
                        $"operation.{op.SubType} \"{RulesLabel(op)}\" has the same name as \"{RulesLabel(first)}\" (names are compared without case) and is not the same operation; the operations of package \"{pkg}\" share one namespace (each derives the permission name <package>.<operation>), so rename one, or declare both identically to expose one operation in two APIs.");
                }
            }
            CheckApiRoutes(ops, sink);
        }
        CheckPermissionNames(root, sink);
        return sink.Errors;
    }

    private sealed record PermissionPoint(MetaData Node, bool Derived);

    /// <summary>The name a permission point asks the policy about: its @permission, else <c>&lt;package&gt;.&lt;path&gt;</c>
    /// (the path is the operation name, or <c>&lt;Entity&gt;.&lt;transition&gt;</c> for a transition's command). The package
    /// prefix is dropped when there is none. The name is compared exactly as the policy receives it: <c>::</c> and <c>.</c>
    /// are different things in the metadata, so <c>p::Order.open</c> and <c>p.Order.open</c> are two names.</summary>
    private static (string Name, bool Derived) PermissionNameOf(MetaData node, MetaData owner, string path)
    {
        var declared = node.Attr(OPERATION_ATTR_PERMISSION) as string;
        var pkg = NamingRefs.EffectivePackageOf(NamingRefs.TopLevelNodeOf(owner));
        var name = declared ?? (pkg.Length == 0 ? path : $"{pkg}.{path}");
        return (name, declared is null);
    }

    /// <summary>P3: two permission points, one name, at least one of the two derived. Points are every non-public
    /// operation and every transition of a live concrete entity. Compared case-sensitively (a grant key is exact).
    /// Transitions register first, so the error lands on the operation when an operation meets a transition.</summary>
    private static void CheckPermissionNames(MetaData root, RulesErrorSink sink)
    {
        var byName = new Dictionary<string, List<PermissionPoint>>(StringComparer.Ordinal);
        void Register(MetaData node, MetaData owner, string path)
        {
            if (node.Attr(OPERATION_ATTR_PUBLIC) is true) return;
            var (name, derived) = PermissionNameOf(node, owner, path);
            if (!byName.TryGetValue(name, out var points)) byName[name] = points = [];
            var clash = points.FirstOrDefault(q =>
                !ReferenceEquals(q.Node, node) && (derived || q.Derived)
                && !(node.Type == TYPE_OPERATION && q.Node.Type == TYPE_OPERATION && SameOperation(q.Node, node)));
            if (clash is not null)
            {
                sink.Add(node, ErrorCode.ERR_TRANSITION_NAME_COLLISION,
                    $"{node.Type}.{node.SubType} \"{RulesLabel(node)}\" asks the policy about the permission name \"{name}\", which {clash.Node.Type}.{clash.Node.SubType} \"{RulesLabel(clash.Node)}\" also asks about, and one of the two names is derived rather than declared; declare a distinct @permission on one, or rename it.");
            }
            points.Add(new PermissionPoint(node, derived));
        }
        foreach (var entity in root.Children())
        {
            if (entity.Type != TYPE_OBJECT || entity.SubType != OBJECT_SUBTYPE_ENTITY) continue;
            if (entity.IsAbstract || !Lifecycles.LifecycleIsLive(entity)) continue;
            foreach (var t in Lifecycles.EntityTransitions(entity)) Register(t, entity, $"{entity.Name}.{t.Name}");
        }
        foreach (var api in root.Children())
        {
            if (api.Type != TYPE_API || api.SubType != API_SUBTYPE_OPERATIONAL) continue;
            foreach (var op in api.Children().Where(c => c.Type == TYPE_OPERATION)) Register(op, api, op.Name);
        }
    }

    /// <summary>A reference attr's identity: the node it resolves to, else the raw value.</summary>
    private static object? RefIdentity(MetaData op, string attr) =>
        op.Attr(attr) is string r ? (object?)Lifecycles.ResolveObjectOn(op, r) ?? r : op.Attr(attr);

    private static string SetKey(MetaData op, string attr) =>
        string.Join("\0", Lifecycles.StringList(op, attr).Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal));

    /// <summary>Whether two operations of one package in different APIs are one operation exposed twice
    /// (a versioned API beside its successor, ADR-0067 section 2): same name and subtype, same contract.
    /// Bindings are per API and are not compared.</summary>
    private static bool SameOperation(MetaData a, MetaData b)
    {
        if (a.Name != b.Name || a.SubType != b.SubType) return false;
        foreach (var attr in new[] { OPERATION_ATTR_INPUT_REF, OPERATION_ATTR_OUTPUT_REF, OPERATION_ATTR_OBJECT_REF })
        {
            if (!Equals(RefIdentity(a, attr), RefIdentity(b, attr))) return false;
        }
        foreach (var attr in new[] { OPERATION_ATTR_TRANSITIONS, OPERATION_ATTR_ERRORS })
        {
            if (SetKey(a, attr) != SetKey(b, attr)) return false;
        }
        return Equals(a.Attr(OPERATION_ATTR_PERMISSION), b.Attr(OPERATION_ATTR_PERMISSION))
            && (a.Attr(OPERATION_ATTR_PUBLIC) is true) == (b.Attr(OPERATION_ATTR_PUBLIC) is true)
            && (a.Attr(OPERATION_ATTR_MANY) is true) == (b.Attr(OPERATION_ATTR_MANY) is true);
    }

    /// <summary>B2 across the operations of one API.</summary>
    private static void CheckApiRoutes(IReadOnlyList<MetaData> ops, RulesErrorSink sink)
    {
        var byRoute = new Dictionary<string, MetaData>(StringComparer.Ordinal);
        foreach (var op in ops)
        {
            // ADR-0039: own — a binding is checked on the operation that declares it.
            foreach (var b in op.OwnChildren())
            {
                if (b.Type != TYPE_BINDING || b.SubType != BINDING_SUBTYPE_REST) continue;
                if (b.Attr(BINDING_ATTR_PATH) is not string path) continue;
                // The effective method: the declared one, else the derived (ADR-0066 section 1).
                var method = b.Attr(BINDING_ATTR_METHOD) is string declaredMethod
                    ? declaredMethod
                    : op.SubType == OPERATION_SUBTYPE_COMMAND ? "POST" : "GET";
                var route = $"{method} {BindingPlaceholder.Replace(path, "{}")}";
                if (!byRoute.TryGetValue(route, out var other)) byRoute[route] = b;
                else
                {
                    sink.Add(b, ErrorCode.ERR_BINDING_PATH_MISMATCH,
                        $"binding.rest on \"{RulesLabel(b)}\" declares {method} \"{path}\", the same route as the binding on \"{RulesLabel(other)}\"; two operations cannot share a method and path.");
                }
            }
        }
    }
}
