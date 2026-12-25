//! Load-time validation for places (`place.page`) and `@opens` (`ERR_PLACE_UNRESOLVED`).
//! Mirrors TypeScript `presentation/screens/places.ts` (`validatePlaces`).

use std::collections::HashSet;

use crate::errors::{ERR_PLACE_UNRESOLVED, MetaError};
use crate::node::NodeId;
use crate::places::{
    PLACE_ATTR_OPENS, PlaceIndex, PlaceResolution, build_place_index, format_unresolved_message,
    is_place_page, raw_str_attr, resolve_opens_target, str_array_attr,
};
use crate::validate::{Ctx, Findings};

const TYPE_API: &str = "api";
const TYPE_FIELD: &str = "field";
const TYPE_OBJECT: &str = "object";
const TYPE_OPERATION: &str = "operation";
const TYPE_TRANSITION: &str = "transition";
const TYPE_VIEW: &str = "view";
const VIEW_SUBTYPE_HOTLINK: &str = "hotlink";
const TRANSITION_SUBTYPE_ACTION: &str = "action";
const OPERATION_SUBTYPE_COMMAND: &str = "command";

fn is_ok(res: &PlaceResolution) -> bool {
    matches!(
        res,
        PlaceResolution::Ok(_) | PlaceResolution::OkAbstractTemplate
    )
}

fn check_place(index: &PlaceIndex<'_>, place: NodeId, findings: &mut Findings) {
    let tree = index.tree;
    let carrier = format!("place \"{}\"", tree.node(place).name);
    for target in str_array_attr(tree, place, PLACE_ATTR_OPENS) {
        let res = resolve_opens_target(index, &target, place, None);
        if !is_ok(&res) {
            findings.errors.push(MetaError::at(
                ERR_PLACE_UNRESOLVED,
                format_unresolved_message(&carrier, &target, &res),
                tree.node(place).source.clone(),
            ));
        }
    }
    for &child in tree.own_children(place) {
        if is_place_page(tree, child) {
            check_place(index, child, findings);
        }
    }
}

fn check_hotlink(
    index: &PlaceIndex<'_>,
    view: NodeId,
    owner: Option<NodeId>,
    carrier: impl FnOnce() -> String,
    reported_views: &mut HashSet<NodeId>,
    findings: &mut Findings,
) {
    let tree = index.tree;
    if reported_views.contains(&view) {
        return;
    }
    let Some(target) = raw_str_attr(tree, view, PLACE_ATTR_OPENS) else {
        return;
    };
    let res = resolve_opens_target(index, target, view, owner);
    if !is_ok(&res) {
        reported_views.insert(view);
        findings.errors.push(MetaError::at(
            ERR_PLACE_UNRESOLVED,
            format_unresolved_message(&carrier(), target, &res),
            tree.node(view).source.clone(),
        ));
    }
}

pub fn validate_places(ctx: &Ctx<'_>, findings: &mut Findings) {
    let tree = ctx.tree;
    let index = build_place_index(tree, ctx.root, ctx.objects);
    let top_level = tree.own_children(ctx.root);
    let mut reported_views = HashSet::new();

    // 1. Written places (top-level and nested steps).
    for &child in top_level {
        if is_place_page(tree, child) {
            check_place(&index, child, findings);
        }
    }

    // 2. Objects' own fields -> view.hotlink @opens and transition.action @opens.
    for &obj in top_level {
        if tree.node(obj).type_name != TYPE_OBJECT {
            continue;
        }
        let obj_name = &tree.node(obj).name;
        for &field in tree.own_children(obj) {
            if tree.node(field).type_name != TYPE_FIELD {
                continue;
            }
            let field_name = &tree.node(field).name;
            for &child in tree.own_children(field) {
                let cn = tree.node(child);
                if cn.type_name == TYPE_VIEW && cn.sub_type == VIEW_SUBTYPE_HOTLINK {
                    check_hotlink(
                        &index,
                        child,
                        Some(obj),
                        || format!("view \"{field_name}.{}\" on \"{obj_name}\"", cn.name),
                        &mut reported_views,
                        findings,
                    );
                } else if cn.type_name == TYPE_TRANSITION
                    && cn.sub_type == TRANSITION_SUBTYPE_ACTION
                    && let Some(target) = raw_str_attr(tree, child, PLACE_ATTR_OPENS)
                {
                    let res = resolve_opens_target(&index, target, child, None);
                    if !is_ok(&res) {
                        let carrier =
                            format!("transition \"{}\" on \"{obj_name}.{field_name}\"", cn.name);
                        findings.errors.push(MetaError::at(
                            ERR_PLACE_UNRESOLVED,
                            format_unresolved_message(&carrier, target, &res),
                            cn.source.clone(),
                        ));
                    }
                }
            }
        }
    }

    // 3. Top-level fields -> view.hotlink @opens.
    for &field in top_level {
        if tree.node(field).type_name != TYPE_FIELD {
            continue;
        }
        let field_name = &tree.node(field).name;
        for &child in tree.own_children(field) {
            let cn = tree.node(child);
            if cn.type_name == TYPE_VIEW && cn.sub_type == VIEW_SUBTYPE_HOTLINK {
                check_hotlink(
                    &index,
                    child,
                    None,
                    || format!("view \"{field_name}.{}\"", cn.name),
                    &mut reported_views,
                    findings,
                );
            }
        }
    }

    // 4. APIs -> operation.command @opens.
    for &api in top_level {
        if tree.node(api).type_name != TYPE_API {
            continue;
        }
        let api_name = &tree.node(api).name;
        for &op in tree.own_children(api) {
            let on = tree.node(op);
            if on.type_name == TYPE_OPERATION
                && on.sub_type == OPERATION_SUBTYPE_COMMAND
                && let Some(target) = raw_str_attr(tree, op, PLACE_ATTR_OPENS)
            {
                let res = resolve_opens_target(&index, target, op, None);
                if !is_ok(&res) {
                    let carrier = format!("operation \"{}\" on \"{api_name}\"", on.name);
                    findings.errors.push(MetaError::at(
                        ERR_PLACE_UNRESOLVED,
                        format_unresolved_message(&carrier, target, &res),
                        on.source.clone(),
                    ));
                }
            }
        }
    }

    // 5. Drawn objects' effective link views: an inherited short-form @opens must name a
    // place of each drawn object that inherits it.
    for &obj in &index.drawn_objects {
        let obj_name = &tree.node(obj).name;
        for &field in tree.children(obj).iter() {
            if tree.node(field).type_name != TYPE_FIELD {
                continue;
            }
            let field_name = &tree.node(field).name;
            for &child in tree.children(field).iter() {
                let cn = tree.node(child);
                if cn.type_name == TYPE_VIEW && cn.sub_type == VIEW_SUBTYPE_HOTLINK {
                    check_hotlink(
                        &index,
                        child,
                        Some(obj),
                        || format!("view \"{field_name}.{}\" on \"{obj_name}\"", cn.name),
                        &mut reported_views,
                        findings,
                    );
                }
            }
        }
    }
}
