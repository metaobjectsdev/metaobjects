package com.metaobjects.validation;

import java.util.regex.Pattern;

/**
 * The name facet of an attribute ({@code spec/metamodel-definitions.md}, "The name facet"): the
 * attr holds a name of the item it is written on, so {@code @renamedFrom} may carry an old value
 * of it (ADR-0076).
 *
 * @param form the full form of an old name: labels joined by dots, e.g. {@code schema.table.column}
 */
public record NameFacet(String form) {

    /** What a form must look like: labels of letters and digits joined by dots. */
    private static final Pattern FORM = Pattern.compile("^[A-Za-z][A-Za-z0-9]*(\\.[A-Za-z][A-Za-z0-9]*)*$");

    /** The reason given when a form is not labels joined by dots. */
    public static final String FORM_RULE = "form must be labels joined by dots, like \"schema.table.column\"";

    public NameFacet {
        if (!isForm(form)) throw new IllegalStateException("invalid name facet: " + FORM_RULE);
    }

    /** True when {@code form} is labels joined by dots. */
    public static boolean isForm(String form) {
        return form != null && FORM.matcher(form).matches();
    }
}
