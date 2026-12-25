// Load-time validation for places (`place.page`) and `@opens` (`ERR_PLACE_UNRESOLVED`).
// Mirrors TypeScript `presentation/screens/places.ts` (`validatePlaces`).

using MetaObjects.Meta;
using MetaObjects.Presentation.Screens;
using static MetaObjects.Core.Api.ApiConstants;
using static MetaObjects.Core.Transition.TransitionConstants;
using static MetaObjects.Presentation.Screens.ScreensConstants;
using static MetaObjects.Presentation.View.ViewConstants;
using static MetaObjects.Shared.BaseTypes;

namespace MetaObjects.Loader;

public static partial class ValidationPasses
{
    public static IReadOnlyList<MetaError> ValidatePlaces(MetaData root)
    {
        var index = ScreenMaps.BuildPlaceIndex(root);
        var errors = new List<MetaError>();
        var reportedViews = new HashSet<MetaData>(ReferenceEqualityComparer.Instance);

        void CheckHotlink(MetaData view, MetaData? owner, string carrier)
        {
            if (reportedViews.Contains(view) || view.Attr(PLACE_ATTR_OPENS) is not string target) return;
            var res = ScreenMaps.ResolveOpensTarget(index, target, view, owner);
            if (res.Status != ScreenMaps.PlaceResolutionStatus.Ok
                && res.Status != ScreenMaps.PlaceResolutionStatus.OkAbstractTemplate)
            {
                reportedViews.Add(view);
                errors.Add(new MetaError(
                    ScreenMaps.FormatUnresolvedMessage(carrier, target, res),
                    ErrorCode.ERR_PLACE_UNRESOLVED,
                    Envelope: view.Source));
            }
        }

        void CheckPlace(MetaData place)
        {
            string carrier = $"place \"{place.Name}\"";
            foreach (var target in ScreenMaps.StringArrayAttr(place, PLACE_ATTR_OPENS))
            {
                var res = ScreenMaps.ResolveOpensTarget(index, target, place, null);
                if (res.Status != ScreenMaps.PlaceResolutionStatus.Ok
                    && res.Status != ScreenMaps.PlaceResolutionStatus.OkAbstractTemplate)
                {
                    errors.Add(new MetaError(
                        ScreenMaps.FormatUnresolvedMessage(carrier, target, res),
                        ErrorCode.ERR_PLACE_UNRESOLVED,
                        Envelope: place.Source));
                }
            }
            foreach (var child in place.OwnChildren())
            {
                if (ScreenMaps.IsPlacePage(child)) CheckPlace(child);
            }
        }

        // 1. Written places (top-level and nested steps).
        foreach (var child in root.OwnChildren())
        {
            if (ScreenMaps.IsPlacePage(child)) CheckPlace(child);
        }

        // 2. Objects' own fields -> view.hotlink @opens and transition.action @opens.
        foreach (var obj in root.OwnChildren())
        {
            if (obj.Type != TYPE_OBJECT) continue;
            foreach (var field in obj.OwnChildren())
            {
                if (field.Type != TYPE_FIELD) continue;
                foreach (var child in field.OwnChildren())
                {
                    if (child.Type == TYPE_VIEW && child.SubType == VIEW_SUBTYPE_HOTLINK)
                    {
                        CheckHotlink(child, obj, $"view \"{field.Name}.{child.Name}\" on \"{obj.Name}\"");
                    }
                    else if (child.Type == TYPE_TRANSITION && child.SubType == TRANSITION_SUBTYPE_ACTION)
                    {
                        if (child.Attr(PLACE_ATTR_OPENS) is string target)
                        {
                            var res = ScreenMaps.ResolveOpensTarget(index, target, child, null);
                            if (res.Status != ScreenMaps.PlaceResolutionStatus.Ok
                                && res.Status != ScreenMaps.PlaceResolutionStatus.OkAbstractTemplate)
                            {
                                errors.Add(new MetaError(
                                    ScreenMaps.FormatUnresolvedMessage(
                                        $"transition \"{child.Name}\" on \"{obj.Name}.{field.Name}\"", target, res),
                                    ErrorCode.ERR_PLACE_UNRESOLVED,
                                    Envelope: child.Source));
                            }
                        }
                    }
                }
            }
        }

        // 3. Top-level fields -> view.hotlink @opens.
        foreach (var field in root.OwnChildren())
        {
            if (field.Type != TYPE_FIELD) continue;
            foreach (var child in field.OwnChildren())
            {
                if (child.Type == TYPE_VIEW && child.SubType == VIEW_SUBTYPE_HOTLINK)
                {
                    CheckHotlink(child, null, $"view \"{field.Name}.{child.Name}\"");
                }
            }
        }

        // 4. APIs -> operation.command @opens.
        foreach (var api in root.OwnChildren())
        {
            if (api.Type != TYPE_API) continue;
            foreach (var op in api.OwnChildren())
            {
                if (op.Type != TYPE_OPERATION || op.SubType != OPERATION_SUBTYPE_COMMAND) continue;
                if (op.Attr(PLACE_ATTR_OPENS) is string target)
                {
                    var res = ScreenMaps.ResolveOpensTarget(index, target, op, null);
                    if (res.Status != ScreenMaps.PlaceResolutionStatus.Ok
                        && res.Status != ScreenMaps.PlaceResolutionStatus.OkAbstractTemplate)
                    {
                        errors.Add(new MetaError(
                            ScreenMaps.FormatUnresolvedMessage(
                                $"operation \"{op.Name}\" on \"{api.Name}\"", target, res),
                            ErrorCode.ERR_PLACE_UNRESOLVED,
                            Envelope: op.Source));
                    }
                }
            }
        }

        // 5. Drawn objects' effective link views: an inherited short-form @opens must name a
        // place of each drawn object that inherits it.
        foreach (var obj in index.DrawnObjects)
        {
            foreach (var field in obj.Children())
            {
                if (field.Type != TYPE_FIELD) continue;
                foreach (var child in field.Children())
                {
                    if (child.Type == TYPE_VIEW && child.SubType == VIEW_SUBTYPE_HOTLINK)
                    {
                        CheckHotlink(child, obj, $"view \"{field.Name}.{child.Name}\" on \"{obj.Name}\"");
                    }
                }
            }
        }

        return errors;
    }
}
