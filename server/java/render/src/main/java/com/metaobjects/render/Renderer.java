package com.metaobjects.render;

import com.github.mustachejava.Binding;
import com.github.mustachejava.Code;
import com.github.mustachejava.DefaultMustacheFactory;
import com.github.mustachejava.FragmentKey;
import com.github.mustachejava.Iteration;
import com.github.mustachejava.Mustache;
import com.github.mustachejava.DefaultMustacheVisitor;
import com.github.mustachejava.MustacheException;
import com.github.mustachejava.MustacheVisitor;
import com.github.mustachejava.TemplateContext;
import com.github.mustachejava.codes.ValueCode;
import com.github.mustachejava.reflect.GuardedBinding;
import com.github.mustachejava.reflect.GuardedWrapper;
import com.github.mustachejava.reflect.MissingWrapper;
import com.github.mustachejava.reflect.ReflectionObjectHandler;
import com.github.mustachejava.util.GuardException;
import com.github.mustachejava.util.Wrapper;

import java.io.IOException;
import java.io.StringWriter;
import java.io.Writer;
import java.lang.reflect.Array;
import java.math.BigDecimal;
import java.util.ArrayDeque;
import java.util.Collection;
import java.util.Collections;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * Mustache-driven render pipeline for the {@code template.*} metatype (FR-004).
 *
 * <p>Pipeline: resolve template text (inline or via provider) → verify it against the
 * request's payload field tree when one is given → pre-expand
 * partials by recursive inlining (cycle-guarded, MAX_DEPTH=32) →
 * Mustache.java compile + execute (HTML escaping DISABLED on the factory
 * because the {@link Escapers} layer owns escaping) → apply format-keyed
 * escaper → fail-closed if the result exceeds {@code maxChars} (THROWS, never
 * truncates).
 *
 * <p>Pre-expanding partials before Mustache compile guarantees deterministic
 * cross-port whitespace (matches TS + C#) and lets the engine own cycle
 * detection independent of the library.
 *
 * <p>Mirrors {@code server/csharp/MetaObjects.Render/Renderer.cs} and
 * {@code server/typescript/packages/render/src/render.ts}.
 */
public final class Renderer {

    static final int MAX_DEPTH = 32;

    /**
     * The most compiled templates one shared engine holds. Far above what an application stores; it
     * is there for a provider that returns new text on every call, and for a payload function that
     * returns template text, either of which would otherwise grow the cache without end.
     */
    static final int MAX_COMPILED_TEMPLATES = 256;

    /** One engine per output format, shared by every render of a stored template. */
    private static final Map<String, Engine> ENGINES = Escapers.formats().stream()
        .collect(Collectors.toUnmodifiableMap(format -> format, Engine::new));

    public String render(RenderRequest req) {
        validate(req);

        String body = req.template() != null
            ? req.template()
            : resolveOrThrow(req.provider(), req.ref());

        // Drift guard: when the request carries the payload field tree, the RESOLVED body is
        // verified against it before it renders, so `{{nmae}}` for `name` raises instead of
        // rendering empty. A warning-level result (a declared required slot the body never
        // uses) is not drift. Matches TS render.ts and C# Renderer.Render.
        if (req.verify() != null) {
            List<VerifyError> drift = Verify.check(body, req.verify(), new VerifyOptions(req.provider(), null, null))
                .stream()
                .filter(e -> !Verify.ERR_REQUIRED_SLOT_UNUSED.equals(e.code()))
                .toList();
            if (!drift.isEmpty()) {
                throw new RenderException("render verify failed: " + drift.stream()
                    .map(e -> e.code() + " (" + e.path() + ")")
                    .collect(java.util.stream.Collectors.joining(", ")));
            }
        }

        String expanded = preExpandPartials(body, req.provider(), new ArrayDeque<>());
        try {
            expanded = MustacheTags.withoutStandaloneComments(expanded);
        } catch (MustacheTags.SyntaxException e) {
            throw new RenderException("template syntax error: " + e.getMessage());
        }

        // Per-variable escaping via the Mustache encode() hook — equivalent to
        // C# Stubble's SetEncodingFunction. {{var}} runs through the escaper,
        // {{{var}}} bypasses it (raw form), and literal template text passes
        // through unmodified.
        String format = req.format() != null ? req.format() : Escapers.FORMAT_TEXT;

        String rendered;
        try {
            // A ref names a stored template, so the engine keeps its compiled form, and with it the
            // member lookups each tag has made. Inline text is the caller's to vary without limit,
            // so it gets an engine of its own that is dropped after the render. So does an Optional
            // payload: the engine remembers a lookup by the Optional's class, not by its content's.
            boolean reusable = req.ref() != null && !(req.payload() instanceof Optional<?>);
            Engine shared = reusable ? ENGINES.get(format) : null;
            Engine engine = shared != null ? shared : new Engine(format);
            Mustache compiled = engine.getFragment(new FragmentKey(
                new TemplateContext("{{", "}}", refOrInline(req), 0, true), expanded));
            StringWriter writer = new StringWriter();
            // Derived `has<Field>` accessors are part of the payload contract, not of the
            // caller's object — see PayloadAccessors. A generated record already answers
            // hasFoo(); this fills the same contract for a map-shaped payload, so the two
            // render identically.
            compiled.execute(writer, PayloadAccessors.withDerivedAccessors(req.payload())).flush();
            rendered = writer.toString();
        } catch (MustacheException | IOException e) {
            // A missing variable is raised from inside the engine, which wraps it; surface it as is.
            for (Throwable t = e; t != null; t = t.getCause()) {
                if (t instanceof RenderException re) throw re;
            }
            throw new RenderException("Mustache compile/execute failed", e);
        }

        // @maxChars is a fail-closed render budget: over-budget output THROWS
        // (never silently truncates). Canonical cross-port behavior — message
        // shape matches TS/C#/Python: "render exceeded maxChars budget: <len> > <cap>".
        if (req.maxChars() != null && rendered.length() > req.maxChars()) {
            throw new RenderException(
                "render exceeded maxChars budget: " + rendered.length() + " > " + req.maxChars());
        }
        return rendered;
    }

    private static void validate(RenderRequest req) {
        if (req.provider() == null) {
            throw new RenderException("RenderRequest.provider is required");
        }
        if (req.payload() == null) {
            throw new RenderException("RenderRequest.payload is required");
        }
        if (req.template() == null && req.ref() == null) {
            throw new RenderException("RenderRequest must set either template or ref");
        }
        if (req.template() != null && req.ref() != null) {
            throw new RenderException("RenderRequest must set template OR ref, not both");
        }
    }

    private static String resolveOrThrow(Provider provider, String ref) {
        String text = provider.resolve(ref);
        if (text == null) {
            throw new RenderException("unresolved ref: " + ref);
        }
        return text;
    }

    private static String refOrInline(RenderRequest req) {
        return req.ref() != null ? req.ref() : "<inline>";
    }

    private static String preExpandPartials(String text, Provider provider, Deque<String> stack) {
        if (stack.size() >= MAX_DEPTH) {
            throw new RenderException("partial depth exceeded " + MAX_DEPTH
                + " (chain: " + String.join(" -> ", stack) + ")");
        }

        // Partial tags are located by the shared scanner, so one written inside a comment
        // is not a partial and a {{=<% %>=}} delimiter change is honoured.
        List<MustacheTags.Tag> tags;
        try {
            tags = MustacheTags.scan(text);
        } catch (MustacheTags.SyntaxException e) {
            throw new RenderException("template syntax error: " + e.getMessage());
        }
        if (MustacheTags.delimiterConflict(tags, stack.peek()) != null) {
            throw new RenderException(
                "a template that uses partials cannot also change delimiters ({{=<% %>=}})");
        }
        List<MustacheTags.Tag> partials = tags.stream()
            .filter(t -> t.kind() == MustacheTags.Kind.PARTIAL).toList();
        if (partials.isEmpty()) return text;

        StringBuilder out = new StringBuilder(text.length());
        int last = 0;
        for (MustacheTags.Tag tag : partials) {
            String partialRef = tag.value();
            if (stack.contains(partialRef)) {
                throw new RenderException("partial cycle: "
                    + String.join(" -> ", stack) + " -> " + partialRef);
            }

            String partialText = provider.resolve(partialRef);
            if (partialText == null) {
                throw new RenderException("unresolved partial: " + partialRef);
            }

            stack.push(partialRef);
            String expanded = preExpandPartials(partialText, provider, stack);
            stack.pop();

            out.append(text, last, tag.start());
            out.append(expanded);
            last = tag.end();
        }
        out.append(text, last, text.length());
        return out.toString();
    }

    /** Compiled templates held by the shared engine of {@code format}. */
    static int compiledTemplates(String format) {
        return ENGINES.get(format).compiled();
    }

    /** The Mustache engine for one output format, its template cache bounded. Safe for use by several threads. */
    private static final class Engine extends DefaultMustacheFactory {
        private final String format;

        Engine(String format) {
            this.format = format;
            setObjectHandler(new MissingVariableObjectHandler());
        }

        int compiled() {
            return templateCache.size();
        }

        @Override
        public Mustache getFragment(FragmentKey key) {
            Mustache hit = templateCache.get(key);
            if (hit != null) return hit;
            // Starting again is enough of an eviction rule: the templates in use recompile once.
            if (templateCache.size() >= MAX_COMPILED_TEMPLATES) {
                templateCache.clear();
            }
            return super.getFragment(key);
        }

        /** Initialised before it is stored, so a template that fails to initialise fails every render. */
        @Override
        protected Function<FragmentKey, Mustache> getFragmentCacheFunction() {
            Function<FragmentKey, Mustache> compile = super.getFragmentCacheFunction();
            return key -> {
                Mustache compiled = compile.apply(key);
                compiled.init();
                return compiled;
            };
        }

        @Override
        public MustacheVisitor createMustacheVisitor() {
            return new DefaultMustacheVisitor(this) {
                @Override
                public void value(TemplateContext tc, String variable, boolean encoded) {
                    list.add(new CheckedValueCode(tc, this.df, variable, encoded));
                }
            };
        }

        @Override
        public void encode(String value, Writer writer) {
            try {
                writer.write(Escapers.escape(format, value));
            } catch (IOException e) {
                throw new MustacheException(e);
            }
        }
    }

    /**
     * A variable tag whose name is absent from the payload raises, with the message the opt-in
     * verify gate uses, so a typo like {@code {{nmae}}} fails on every render path. Section tags
     * stay silent: an absent section is simply falsy. The raise comes from the tag's binding, so the
     * engine remembers a miss as it remembers a hit.
     */
    private static final class CheckedValueCode extends ValueCode {
        CheckedValueCode(TemplateContext tc, DefaultMustacheFactory df, String variable, boolean encoded) {
            super(tc, df, variable, encoded);
        }

        @Override
        public Writer execute(Writer writer, List<Object> scopes) {
            // The binding of {{*name}} looks up another name, so the tag's own is checked here.
            if (dynamic && ((MissingVariableObjectHandler) oh).absent(name, scopes)) {
                throw notOnPayload(name);
            }
            return super.execute(writer, scopes);
        }

        static RenderException notOnPayload(String name) {
            return new RenderException(
                "render verify failed: " + Verify.ERR_VAR_NOT_ON_PAYLOAD + " (" + name + ")");
        }
    }

    /**
     * The engine's object handler, reading four rules the way the reference renderer does
     * (TypeScript on mustache.js) wherever the engine alone reads them differently:
     *
     * <ul>
     *   <li>a name on no scope is missing, while a key present with a null value is not;</li>
     *   <li>a dotted name is tried WHOLE against each context from the innermost outward, and
     *       the first context on which the full path resolves wins. The engine alone stops at
     *       the first context holding the first segment;</li>
     *   <li>a list's {@code length} is a property, as it is to a JavaScript read;</li>
     *   <li>a zero or NaN number is falsy for a section.</li>
     * </ul>
     */
    private static final class MissingVariableObjectHandler extends ReflectionObjectHandler {
        /** Marks a value the context does not carry, as distinct from a key present with a null value. */
        private static final Object ABSENT = new Object();

        /** The list property JavaScript exposes. */
        private static final String LENGTH_PROPERTY = "length";

        /** Whether {@code name} is on no scope of the payload. */
        boolean absent(String name, List<Object> scopes) {
            return name.indexOf('.') < 0
                ? super.find(name, scopes) instanceof MissingWrapper
                : resolve(name.split("\\.", -1), scopes) == ABSENT;
        }

        /** A variable tag's binding raises for a name on no scope; a section's reads it as null. */
        @Override
        public Binding createBinding(String name, TemplateContext tc, Code code) {
            if (!(code instanceof CheckedValueCode) || !name.equals(code.getName())) {
                return super.createBinding(name, tc, code);
            }
            return new GuardedBinding(this, name, tc, code) {
                @Override
                protected synchronized Wrapper getWrapper(String name, List<Object> scopes) {
                    if (name.indexOf('.') >= 0) {
                        String[] parts = name.split("\\.", -1);
                        return calledWith -> {
                            Object value = resolve(parts, calledWith);
                            if (value == ABSENT) throw CheckedValueCode.notOnPayload(name);
                            return value;
                        };
                    }
                    Wrapper found = super.getWrapper(name, scopes);
                    if (!(found instanceof MissingWrapper missing)) return found;
                    return new GuardedWrapper(missing.getGuards()) {
                        @Override
                        public Object call(List<Object> calledWith) throws GuardException {
                            guardCall(calledWith);
                            throw CheckedValueCode.notOnPayload(name);
                        }
                    };
                }
            };
        }

        @Override
        public Wrapper find(String name, List<Object> scopes) {
            if (name.indexOf('.') < 0) return super.find(name, scopes);
            String[] parts = name.split("\\.", -1);
            // Resolved against the scopes it is CALLED with, so the engine may cache it.
            return calledWith -> valueOf(parts, calledWith);
        }

        private Object valueOf(String[] parts, List<Object> scopes) {
            Object value = resolve(parts, scopes);
            return value == ABSENT ? null : value;
        }

        /** The whole of {@code parts} against each scope from the innermost outward. */
        private Object resolve(String[] parts, List<Object> scopes) {
            for (int i = scopes.size() - 1; i >= 0; i--) {
                Object value = scopes.get(i);
                for (String part : parts) {
                    value = property(value, part);
                    if (value == ABSENT) break;
                }
                if (value != ABSENT) return value;
            }
            return ABSENT;
        }

        /** One property read, as JavaScript finds it: the engine's own member lookup, or a list's length. */
        private Object property(Object scope, String part) {
            if (scope == null) return ABSENT;
            List<Object> one = Collections.singletonList(scope);
            Wrapper wrapper = super.find(part, one);
            if (!(wrapper instanceof MissingWrapper)) {
                try {
                    return coerce(wrapper.call(one));
                } catch (GuardException e) {
                    return ABSENT;
                }
            }
            if (LENGTH_PROPERTY.equals(part)) {
                if (scope instanceof Collection<?> collection) return collection.size();
                if (scope.getClass().isArray()) return Array.getLength(scope);
            }
            return ABSENT;
        }

        @Override
        public Writer iterate(Iteration iteration, Writer writer, Object object, List<Object> scopes) {
            return super.iterate(iteration, writer, falsyNumber(object) ? null : object, scopes);
        }

        @Override
        public Writer falsey(Iteration iteration, Writer writer, Object object, List<Object> scopes) {
            return super.falsey(iteration, writer, falsyNumber(object) ? null : object, scopes);
        }

        private static boolean falsyNumber(Object value) {
            if (value instanceof BigDecimal decimal) return decimal.signum() == 0;
            if (!(value instanceof Number number)) return false;
            double d = number.doubleValue();
            return d == 0 || d != d;
        }
    }
}
