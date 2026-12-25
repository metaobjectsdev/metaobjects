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
import com.metaobjects.screens.MetaPlace;
import com.metaobjects.screens.ScreenMaps;
import com.metaobjects.view.MetaView;

import java.util.ArrayList;
import java.util.List;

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

    static List<MetaDataException> validate(MetaRoot root) {
        ScreenMaps.PlaceIndex index = ScreenMaps.buildPlaceIndex(root);
        List<MetaDataException> errors = new ArrayList<>();
        List<MetaData> topLevel = ownStructural(root);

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
                        String target = ScreenMaps.rawStringAttr(child, MetaPlace.ATTR_OPENS);
                        if (target != null) {
                            ScreenMaps.PlaceResolution res =
                                    ScreenMaps.resolveOpensTarget(index, target, child, obj);
                            if (res.status() != ScreenMaps.PlaceResolutionStatus.OK
                                    && res.status() != ScreenMaps.PlaceResolutionStatus.OK_ABSTRACT_TEMPLATE) {
                                errors.add(new MetaDataException(
                                        ScreenMaps.formatUnresolvedMessage(
                                                "view \"" + shortName(field) + "." + shortName(child)
                                                        + "\" on \"" + shortName(obj) + "\"",
                                                target, res),
                                        ErrorCode.ERR_PLACE_UNRESOLVED,
                                        child.getSource()));
                            }
                        }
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
                    String target = ScreenMaps.rawStringAttr(child, MetaPlace.ATTR_OPENS);
                    if (target != null) {
                        ScreenMaps.PlaceResolution res =
                                ScreenMaps.resolveOpensTarget(index, target, child, null);
                        if (res.status() != ScreenMaps.PlaceResolutionStatus.OK
                                && res.status() != ScreenMaps.PlaceResolutionStatus.OK_ABSTRACT_TEMPLATE) {
                            errors.add(new MetaDataException(
                                    ScreenMaps.formatUnresolvedMessage(
                                            "view \"" + shortName(field) + "." + shortName(child) + "\"",
                                            target, res),
                                    ErrorCode.ERR_PLACE_UNRESOLVED,
                                    child.getSource()));
                        }
                    }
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

        return errors;
    }
}
