package com.metaobjects.database;

import com.metaobjects.MetaData;
import com.metaobjects.MetaRoot;
import com.metaobjects.field.EnumField;
import com.metaobjects.field.MetaField;
import com.metaobjects.modelrules.ModelRule;
import com.metaobjects.modelrules.ModelRuleContext;
import com.metaobjects.modelrules.ModelRuleFinding;
import com.metaobjects.systems.SystemsRules;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Which of a field's two defaults applies, and whether it is a value or a SQL expression.
 *
 * <p>{@code @default} is a plain value. {@code @dbDefault} is a SQL expression the database works
 * out. The one overlap is {@link #SPELLINGS}: before {@code @dbDefault} existed, {@code @default}
 * carried these spellings, and models written that way keep working. The list is matched whole and
 * is the same in every port ({@code fixtures/default-expression-conformance/expected.json}).
 * Nothing else is read as SQL, so {@code Untitled()} is text. Mirrors TypeScript's
 * {@code default-expression.ts}.</p>
 */
public final class DatabaseDefault {

    /** The {@code @default} spellings still read as a database expression, lower-cased. Closed: a
     *  new expression is written as {@code @dbDefault}. */
    public static final List<String> SPELLINGS = List.of(
        "now", "now()", "current_timestamp", "current_date", "current_time", "gen_random_uuid()");

    /** A {@code @default} holds one of the old database-expression spellings. */
    public static final String WARN_DEFAULT_IS_EXPRESSION = "WARN_DEFAULT_IS_EXPRESSION";

    private DatabaseDefault() {}

    /**
     * The SQL a listed {@code @default} spelling stands for, or {@code null} when the value is
     * plain. Bare {@code now} is not SQL, so it reads as {@code now()}; every other spelling is
     * kept as written.
     */
    public static String spelling(Object value) {
        if (!(value instanceof String s)) return null;
        String lower = s.toLowerCase(Locale.ROOT);
        if (!SPELLINGS.contains(lower)) return null;
        return "now".equals(lower) ? "now()" : s;
    }

    /** The SQL expression the database fills {@code field} with, or {@code null} when it has none. */
    public static String expression(MetaField<?> field) {
        // ADR-0039: resolving — both attributes are inherited through extends.
        if (field.hasMetaAttr(MetaField.ATTR_DB_DEFAULT)) {
            return field.getMetaAttr(MetaField.ATTR_DB_DEFAULT).getValueAsString();
        }
        // An enum's @default names a member, so a member called `now` is a value.
        if (field instanceof EnumField || !field.hasMetaAttr(MetaField.ATTR_DEFAULT)) return null;
        return spelling(field.getMetaAttr(MetaField.ATTR_DEFAULT).getValue());
    }

    /** The field's {@code @default} when it is a plain value; {@code null} when it has none or the
     *  database works it out. */
    public static Object plainDefault(MetaField<?> field) {
        if (!field.hasMetaAttr(MetaField.ATTR_DEFAULT) || expression(field) != null) return null;
        return field.getMetaAttr(MetaField.ATTR_DEFAULT).getValue();
    }

    /** True when either attribute gives the field a starting value, so a create may omit it. */
    public static boolean hasStartingValue(MetaField<?> field) {
        return field.hasMetaAttr(MetaField.ATTR_DEFAULT) || field.hasMetaAttr(MetaField.ATTR_DB_DEFAULT);
    }

    /** Advises when {@code @default} holds a database expression that belongs in {@code @dbDefault}. */
    public static final ModelRule RULE = new ModelRule() {
        @Override
        public String id() {
            return "default-is-expression";
        }

        @Override
        public List<ModelRuleFinding> check(MetaRoot root, ModelRuleContext context) {
            List<ModelRuleFinding> out = new ArrayList<>();
            // ADR-0039 sanctioned own: the root has no super chain, and an inherited field is
            // reported once, on the base that declares it.
            for (MetaData top : root.getChildren(MetaData.class, false)) {
                if (!SystemsRules.isOwnTopLevel(root, top)) continue;
                if (top instanceof MetaField<?> f) {
                    checkField(null, f, out);
                } else {
                    for (MetaData child : top.getChildren(MetaData.class, false)) {
                        if (child instanceof MetaField<?> f) checkField(top.getShortName(), f, out);
                    }
                }
            }
            return out;
        }
    };

    private static void checkField(String owner, MetaField<?> field, List<ModelRuleFinding> out) {
        // ADR-0039 sanctioned own: reported once, on the field that declares the value.
        if (field instanceof EnumField || !field.hasMetaAttr(MetaField.ATTR_DEFAULT, false)) return;
        Object value = field.getMetaAttr(MetaField.ATTR_DEFAULT, false).getValue();
        String expression = spelling(value);
        if (expression == null) return;
        out.add(ModelRuleFinding.at(ModelRuleFinding.WARN, WARN_DEFAULT_IS_EXPRESSION, field,
            "field \"" + (owner == null ? "" : owner + ".") + field.getShortName() + "\" sets @default: \"" + value
                + "\", which is read as a database expression. @default is for a plain value; write @dbDefault: \""
                + expression + "\" (or run `meta upgrade --apply`)."));
    }
}
