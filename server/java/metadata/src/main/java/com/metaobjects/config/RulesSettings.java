/*
 * Copyright 2026 Doug Mealing LLC dba Meta Objects
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
package com.metaobjects.config;

import java.util.List;
import java.util.Locale;

/**
 * ADR-0066 — the project settings the business-rules vocabulary reads, from the {@code rules}
 * and {@code verify} blocks of {@code .metaobjects/config.json}. Every port reads the same keys
 * with the same defaults. A key that is absent takes its default, which is always the behaviour a
 * project had before the setting existed: no project declared an operation or a transition
 * before 1.3.0, so every default here is the safe one.
 *
 * @param permissionNames      {@code rules.permissions.names}
 * @param lifecycleCreate      {@code rules.lifecycle.create}: read and validated, changes nothing yet
 * @param lifecycleCommands    {@code rules.lifecycle.commands}
 * @param lifecycleUnreachable {@code verify.lifecycle.unreachable}
 * @param requirementsMissing  {@code verify.requirements.missing}
 * @param requirementsVerified {@code verify.requirements.verified}
 * @param requirementsLevels   {@code verify.requirements.levels}
 * @param requirementsLevelOne {@code verify.requirements.levelOne}: how many functional level 1
 *                             requirements the project has of its own; {@code null} counts nothing
 * @param requirementsAnswered {@code verify.requirements.answered}: the packages whose
 *                             non-functional requirements with no level, or at level 3 or deeper, each need an answer
 */
public record RulesSettings(PermissionNames permissionNames, LifecycleCreate lifecycleCreate,
                            LifecycleCommands lifecycleCommands, LifecycleUnreachable lifecycleUnreachable,
                            RequirementsMissing requirementsMissing, RequirementsVerified requirementsVerified,
                            RequirementsLevels requirementsLevels, Long requirementsLevelOne,
                            List<String> requirementsAnswered) {

    public RulesSettings {
        requirementsAnswered = List.copyOf(requirementsAnswered);
    }

    /** The settings with {@code levels}, {@code levelOne} and {@code answered} off. */
    public RulesSettings(PermissionNames permissionNames, LifecycleCreate lifecycleCreate,
                         LifecycleCommands lifecycleCommands, LifecycleUnreachable lifecycleUnreachable,
                         RequirementsMissing requirementsMissing, RequirementsVerified requirementsVerified) {
        this(permissionNames, lifecycleCreate, lifecycleCommands, lifecycleUnreachable, requirementsMissing,
            requirementsVerified, RequirementsLevels.OPTIONAL, null, List.of());
    }

    public static final RulesSettings DEFAULT = new RulesSettings(
        PermissionNames.DERIVE, LifecycleCreate.INITIAL, LifecycleCommands.UNCLAIMED, LifecycleUnreachable.WARN,
        RequirementsMissing.WARN, RequirementsVerified.WARN);

    /**
     * Whether the project switched on any of {@code levels}, {@code levelOne} or {@code answered}.
     * Then code generation writes nothing while the requirement gate reports an error (ADR-0057
     * Amendment 3).
     */
    public boolean refusesBeforeGenerating() {
        return requirementsLevels == RequirementsLevels.REQUIRED || requirementsLevelOne != null
            || !requirementsAnswered.isEmpty();
    }

    /** {@code derive} (default) says nothing, {@code advise} warns, {@code require} fails the build. */
    public enum PermissionNames {
        DERIVE, ADVISE, REQUIRE;

        public String wireName() { return name().toLowerCase(Locale.ROOT); }

        public static PermissionNames of(String s) { return parse(values(), s); }
    }

    /** Whether a create may start a row in any state ({@code any}) or only the initial one ({@code initial}, default). */
    public enum LifecycleCreate {
        INITIAL, ANY;

        public String wireName() { return name().toLowerCase(Locale.ROOT); }

        public static LifecycleCreate of(String s) { return parse(values(), s); }
    }

    /** Which transitions derive a command of their own: {@code unclaimed} (default), {@code all} or {@code none}. */
    public enum LifecycleCommands {
        UNCLAIMED, ALL, NONE;

        public String wireName() { return name().toLowerCase(Locale.ROOT); }

        public static LifecycleCommands of(String s) { return parse(values(), s); }
    }

    /** Severity of an unreachable state or transition: {@code warn} (default), {@code error} or {@code off}. */
    public enum LifecycleUnreachable {
        WARN, ERROR, OFF;

        public String wireName() { return name().toLowerCase(Locale.ROOT); }

        public static LifecycleUnreachable of(String s) { return parse(values(), s); }
    }

    /**
     * {@code verify.requirements.missing}: whether the requirement gate advises a project that
     * declares writable entities and no requirement of its own. {@code warn} (default) or
     * {@code off}; never {@code error}, the advisory cannot fail a build.
     */
    public enum RequirementsMissing {
        WARN, OFF;

        public String wireName() { return name().toLowerCase(Locale.ROOT); }

        public static RequirementsMissing of(String s) { return parse(values(), s); }
    }

    /**
     * {@code verify.requirements.verified}: whether an unproven live L4/L5 functional
     * requirement is a warning ({@code warn}, default) or an error ({@code required}).
     */
    public enum RequirementsVerified {
        WARN, REQUIRED;

        public String wireName() { return name().toLowerCase(Locale.ROOT); }

        public static RequirementsVerified of(String s) { return parse(values(), s); }
    }

    /**
     * {@code verify.requirements.levels}: whether each requirement of the project's own must have a
     * place in a tree that starts at level 1 ({@code required}) or need not ({@code optional}, default).
     */
    public enum RequirementsLevels {
        OPTIONAL, REQUIRED;

        public String wireName() { return name().toLowerCase(Locale.ROOT); }

        public static RequirementsLevels of(String s) { return parse(values(), s); }
    }

    /** The constant whose wire name is {@code s}, or {@code null}. */
    private static <E extends Enum<E>> E parse(E[] values, String s) {
        for (E e : values) if (e.name().toLowerCase(Locale.ROOT).equals(s)) return e;
        return null;
    }
}
