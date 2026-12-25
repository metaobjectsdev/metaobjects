/*
 * Copyright 2003 Doug Mealing LLC dba Meta Objects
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
package com.metaobjects.loader;

import com.metaobjects.ErrorCode;
import com.metaobjects.MetaData;
import com.metaobjects.MetaDataException;
import com.metaobjects.MetaRoot;
import com.metaobjects.api.ApiConstants;
import com.metaobjects.attr.MetaAttribute;
import com.metaobjects.field.MetaField;
import com.metaobjects.object.MetaObject;
import com.metaobjects.screens.MetaGroups;
import com.metaobjects.screens.MetaPlace;
import com.metaobjects.screens.ScreenMaps;
import com.metaobjects.view.MetaView;

import java.util.ArrayList;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Set;

/**
 * Load-time validation for places ({@code place.page}) and {@code @opens} ({@code ERR_PLACE_UNRESOLVED}).
 * Mirrors TypeScript {@code presentation/screens/places.ts} ({@code validatePlaces}).
 */
final class PlacesValidation {

    private static final String VIEW_SUBTYPE_HOTLINK = "hotlink";

    private PlacesValidation() {}

    private static List<MetaData> ownStructural(MetaData node) {
        List<MetaData> out = new ArrayList<>();
        for (MetaData c : node.getChildren(MetaData.class, false)) {
            if (!(c instanceof MetaAttribute)) out.add(c);
        }
        return out;
    }

    private static String shortName(MetaData node) {
        String s = node.getShortName();
        return s == null ? "" : s;
    }

    private static void checkPlace(
            ScreenMaps.PlaceIndex index, MetaData place, List<MetaDataException> errors) {
        String carrier = "place \"" + shortName(place) + "\"";
        for (String target : ScreenMaps.stringArrayAttr(place, MetaPlace.ATTR_OPENS)) {
            ScreenMaps.PlaceResolution res = ScreenMaps.resolveOpensTarget(index, target, place, null);
            if (res.status() != ScreenMaps.PlaceResolutionStatus.OK
                    && res.status() != ScreenMaps.PlaceResolutionStatus.OK_ABSTRACT_TEMPLATE) {
                errors.add(new MetaDataException(
                        ScreenMaps.formatUnresolvedMessage(carrier, target, res),
                        ErrorCode.ERR_PLACE_UNRESOLVED,
                        place.getSource()));
            }
        }
        for (MetaData child : ownStructural(place)) {
            if (ScreenMaps.isPlacePage(child)) {
                checkPlace(index, child, errors);
            }
        }
    }

    private static void checkHotlink(
            ScreenMaps.PlaceIndex index, MetaData view, MetaData owner, String carrier,
            Set<MetaData> reportedViews, List<MetaDataException> errors) {
        if (reportedViews.contains(view)) return;
        String target = ScreenMaps.rawStringAttr(view, MetaPlace.ATTR_OPENS);
        if (target == null) return;
        ScreenMaps.PlaceResolution res = ScreenMaps.resolveOpensTarget(index, target, view, owner);
        if (res.status() != ScreenMaps.PlaceResolutionStatus.OK
                && res.status() != ScreenMaps.PlaceResolutionStatus.OK_ABSTRACT_TEMPLATE) {
            reportedViews.add(view);
            errors.add(new MetaDataException(
                    ScreenMaps.formatUnresolvedMessage(carrier, target, res),
                    ErrorCode.ERR_PLACE_UNRESOLVED,
                    view.getSource()));
        }
    }

    static List<MetaDataException> validate(MetaRoot root) {
        ScreenMaps.PlaceIndex index = ScreenMaps.buildPlaceIndex(root);
        List<MetaDataException> errors = new ArrayList<>();
        List<MetaData> topLevel = ownStructural(root);
        Set<MetaData> reportedViews = Collections.newSetFromMap(new IdentityHashMap<>());

        // 1. Written places (top-level and nested steps).
        for (MetaData child : topLevel) {
            if (ScreenMaps.isPlacePage(child)) {
                checkPlace(index, child, errors);
            }
        }

        // 2. Objects' own fields -> view.hotlink @opens and transition.action @opens.
        for (MetaData obj : topLevel) {
            if (!MetaObject.TYPE_OBJECT.equals(obj.getType())) continue;
            for (MetaData field : ownStructural(obj)) {
                if (!MetaField.TYPE_FIELD.equals(field.getType())) continue;
                for (MetaData child : ownStructural(field)) {
                    if (MetaView.TYPE_VIEW.equals(child.getType())
                            && VIEW_SUBTYPE_HOTLINK.equals(child.getSubType())) {
                        checkHotlink(index, child, obj,
                                "view \"" + shortName(field) + "." + shortName(child)
                                        + "\" on \"" + shortName(obj) + "\"",
                                reportedViews, errors);
                    } else if ("transition".equals(child.getType())
                            && "action".equals(child.getSubType())) {
                        String target = ScreenMaps.rawStringAttr(child, MetaPlace.ATTR_OPENS);
                        if (target != null) {
                            ScreenMaps.PlaceResolution res =
                                    ScreenMaps.resolveOpensTarget(index, target, child, null);
                            if (res.status() != ScreenMaps.PlaceResolutionStatus.OK
                                    && res.status() != ScreenMaps.PlaceResolutionStatus.OK_ABSTRACT_TEMPLATE) {
                                errors.add(new MetaDataException(
                                        ScreenMaps.formatUnresolvedMessage(
                                                "transition \"" + shortName(child) + "\" on \""
                                                        + shortName(obj) + "." + shortName(field) + "\"",
                                                target, res),
                                        ErrorCode.ERR_PLACE_UNRESOLVED,
                                        child.getSource()));
                            }
                        }
                    }
                }
            }
        }

        // 3. Top-level fields -> view.hotlink @opens.
        for (MetaData field : topLevel) {
            if (!MetaField.TYPE_FIELD.equals(field.getType())) continue;
            for (MetaData child : ownStructural(field)) {
                if (MetaView.TYPE_VIEW.equals(child.getType())
                        && VIEW_SUBTYPE_HOTLINK.equals(child.getSubType())) {
                    checkHotlink(index, child, null,
                            "view \"" + shortName(field) + "." + shortName(child) + "\"",
                            reportedViews, errors);
                }
            }
        }

        // 4. APIs -> operation.command @opens.
        for (MetaData api : topLevel) {
            if (!ApiConstants.TYPE_API.equals(api.getType())) continue;
            for (MetaData op : ownStructural(api)) {
                if (!ApiConstants.TYPE_OPERATION.equals(op.getType())
                        || !ApiConstants.OPERATION_SUBTYPE_COMMAND.equals(op.getSubType())) continue;
                String target = ScreenMaps.rawStringAttr(op, MetaPlace.ATTR_OPENS);
                if (target != null) {
                    ScreenMaps.PlaceResolution res =
                            ScreenMaps.resolveOpensTarget(index, target, op, null);
                    if (res.status() != ScreenMaps.PlaceResolutionStatus.OK
                            && res.status() != ScreenMaps.PlaceResolutionStatus.OK_ABSTRACT_TEMPLATE) {
                        errors.add(new MetaDataException(
                                ScreenMaps.formatUnresolvedMessage(
                                        "operation \"" + shortName(op) + "\" on \"" + shortName(api) + "\"",
                                        target, res),
                                ErrorCode.ERR_PLACE_UNRESOLVED,
                                op.getSource()));
                    }
                }
            }
        }

        // 5. Drawn objects' effective link views: an inherited short-form @opens must name a
        // place of each drawn object that inherits it.
        for (MetaData obj : index.drawnObjects) {
            for (MetaData field : MetaGroups.effectiveChildrenInOrder(obj)) {
                if (!MetaField.TYPE_FIELD.equals(field.getType())) continue;
                for (MetaData child : MetaGroups.effectiveChildrenInOrder(field)) {
                    if (MetaView.TYPE_VIEW.equals(child.getType())
                            && VIEW_SUBTYPE_HOTLINK.equals(child.getSubType())) {
                        checkHotlink(index, child, obj,
                                "view \"" + shortName(field) + "." + shortName(child)
                                        + "\" on \"" + shortName(obj) + "\"",
                                reportedViews, errors);
                    }
                }
            }
        }

        return errors;
    }
}
