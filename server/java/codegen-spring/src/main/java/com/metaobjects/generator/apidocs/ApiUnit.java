package com.metaobjects.generator.apidocs;
import java.util.List;
/** One documented unit (an entity or a template) + its symbols + an optional worked example + view groups. */
public record ApiUnit(String node, String pkg, String kind /* "entity" | "projection" | "report" | "value" | "template" */,
                      List<ApiSymbol> symbols, UnitExample example /* nullable */, List<String> viewGroups) {
    public ApiUnit {
        viewGroups = viewGroups == null ? List.of() : List.copyOf(viewGroups);
    }

    public ApiUnit(String node, String pkg, String kind, List<ApiSymbol> symbols, UnitExample example) {
        this(node, pkg, kind, symbols, example, List.of());
    }
}
