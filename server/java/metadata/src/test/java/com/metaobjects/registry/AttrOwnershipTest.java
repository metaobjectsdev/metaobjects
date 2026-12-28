package com.metaobjects.registry;

import com.metaobjects.ErrorCode;
import com.metaobjects.MetaDataException;
import com.metaobjects.attr.BooleanAttribute;
import com.metaobjects.attr.StringAttribute;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.ValueMetaObject;
import com.metaobjects.registry.spec.SpecMetamodelReader;
import com.metaobjects.template.MetaTemplate;
import com.metaobjects.template.TemplateConstants;
import org.junit.Test;

import java.util.List;
import java.util.Map;
import java.util.function.Consumer;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * ADR-0062 — the registry records which provider registered each attribute and refuses a
 * second provider's claim on the same name. The cross-port scenarios live in
 * {@code fixtures/provider-composition-conformance/}; this class pins what the shared corpus
 * cannot (message text, same-slot extend, unowned registrations, the shipped core).
 */
public class AttrOwnershipTest {

    static final class RootTemplate extends MetaTemplate {
        RootTemplate(String name) { super(TemplateConstants.SUBTYPE_BASE, name); }
    }

    static final class ProbeTemplate extends MetaTemplate {
        ProbeTemplate(String name) { super("probe", name); }
    }

    static final class SiblingTemplate extends MetaTemplate {
        SiblingTemplate(String name) { super("sibling", name); }
    }

    private static void root(MetaDataRegistry r, String attr) {
        r.registerType(RootTemplate.class, def -> {
            def.type(TemplateConstants.TYPE_TEMPLATE).subType(TemplateConstants.SUBTYPE_BASE).description("root");
            def.optionalAttributeWithConstraints(attr).ofType(StringAttribute.SUBTYPE_STRING).asSingle();
        });
    }

    private static void probe(MetaDataRegistry r, String attr) {
        r.registerType(ProbeTemplate.class, def -> {
            def.type(TemplateConstants.TYPE_TEMPLATE).subType("probe").description("probe")
               .inheritsFrom(TemplateConstants.TYPE_TEMPLATE, TemplateConstants.SUBTYPE_BASE);
            def.optionalAttributeWithConstraints(attr).ofType(StringAttribute.SUBTYPE_STRING).asSingle();
        });
    }

    private static void sibling(MetaDataRegistry r, String attr) {
        r.registerType(SiblingTemplate.class, def -> {
            def.type(TemplateConstants.TYPE_TEMPLATE).subType("sibling").description("sibling");
            def.optionalAttributeWithConstraints(attr).ofType(StringAttribute.SUBTYPE_STRING).asSingle();
        });
    }

    private static MetaDataTypeProvider provider(String id, String[] deps, Consumer<MetaDataRegistry> body) {
        return new MetaDataTypeProvider() {
            @Override public String getProviderId() { return id; }
            @Override public String[] getDependencies() { return deps; }
            @Override public void registerTypes(MetaDataRegistry registry) { body.accept(registry); }
            @Override public String getDescription() { return "test " + id; }
        };
    }

    private static MetaDataException refusal(MetaDataTypeProvider... providers) {
        try {
            MetaDataRegistry.compose(List.of(providers));
        } catch (MetaDataException e) {
            return e;
        }
        fail("expected the composition to be refused");
        return null;
    }

    @Test
    public void shadowingRegistrationNamesBothProvidersAndTheAttribute() {
        MetaDataException e = refusal(
            provider("owner-a", new String[0], r -> root(r, "physicalName")),
            provider("owner-b", new String[]{"owner-a"}, r -> probe(r, "physicalName")));
        assertEquals(ErrorCode.ERR_PROVIDER_ATTR_SHADOW, e.getCode().orElseThrow());
        assertTrue(e.getMessage().contains("owner-a"));
        assertTrue(e.getMessage().contains("owner-b"));
        assertTrue(e.getMessage().contains("physicalName"));
    }

    @Test
    public void extendOntoTheSharedRootCollidesWithASubtypeName() {
        MetaDataException e = refusal(
            provider("owner-a", new String[0], r -> {
                root(r, "other");
                probe(r, "physicalName");
            }),
            provider("owner-b", new String[]{"owner-a"}, r ->
                r.extendType(RootTemplate.class, def ->
                    def.optionalAttributeWithConstraints("physicalName")
                       .ofType(StringAttribute.SUBTYPE_STRING).asSingle())));
        assertEquals(ErrorCode.ERR_PROVIDER_ATTR_SHADOW, e.getCode().orElseThrow());
    }

    @Test
    public void extendingASubtypeWithANameItOnlyInheritsIsAShadowEvenWhenTheSpecDiffers() {
        MetaDataException e = refusal(
            provider("owner-a", new String[0], r -> {
                root(r, "physicalName");
                probe(r, "other");
            }),
            provider("owner-b", new String[]{"owner-a"}, r ->
                r.extendType(ProbeTemplate.class, def ->
                    def.optionalAttributeWithConstraints("physicalName")
                       .ofType(StringAttribute.SUBTYPE_STRING).asArray())));
        assertEquals(ErrorCode.ERR_PROVIDER_ATTR_SHADOW, e.getCode().orElseThrow());
    }

    @Test
    public void ownerExtendingItsSubtypeWithAnInheritedNameIsLegalAndRecorded() {
        MetaDataRegistry registry = MetaDataRegistry.compose(List.of(
            provider("owner-a", new String[0], r -> {
                root(r, "physicalName");
                probe(r, "other");
                r.extendType(ProbeTemplate.class, def ->
                    def.optionalAttributeWithConstraints("physicalName")
                       .ofType(StringAttribute.SUBTYPE_STRING).asSingle());
            })));
        assertEquals("owner-a", registry.getAttrProvider(TemplateConstants.TYPE_TEMPLATE, "probe", "physicalName"));
    }

    @Test
    public void sameSlotExtendByAnotherProviderKeepsAttrConflictAndNamesTheOwner() {
        MetaDataException e = refusal(
            provider("owner-a", new String[0], r -> probe(r, "physicalName")),
            provider("owner-b", new String[]{"owner-a"}, r ->
                r.extendType(ProbeTemplate.class, def ->
                    def.optionalAttributeWithConstraints("physicalName")
                       .ofType(StringAttribute.SUBTYPE_STRING).asSingle())));
        assertEquals(ErrorCode.ERR_PROVIDER_ATTR_CONFLICT, e.getCode().orElseThrow());
        assertTrue(e.getMessage().contains("owner-a"));
        assertTrue(e.getMessage().contains("owner-b"));
        assertTrue(e.getMessage().contains(
            "If \"owner-a\" is part of MetaObjects, MetaObjects now has this itself: remove yours."));
    }

    @Test
    public void secondProviderDeclaringProvidedOnObjectValueNamesObjectTypes() {
        MetaDataTypeProvider custom = provider("custom-ext", new String[0], r ->
            r.extendType(ValueMetaObject.class, def ->
                def.optionalAttributeWithConstraints("provided")
                   .ofType(BooleanAttribute.SUBTYPE_BOOLEAN).asSingle()));
        try {
            RegistryManifest.composeMetamodelRegistry(List.of(custom));
            fail("expected ERR_PROVIDER_ATTR_CONFLICT when custom provider re-declares provided on object.value");
        } catch (MetaDataException e) {
            assertEquals(ErrorCode.ERR_PROVIDER_ATTR_CONFLICT, e.getCode().orElseThrow());
            assertTrue("expected owner \"object-types\", got: " + e.getMessage(),
                e.getMessage().contains("Declared by provider \"object-types\""));
            assertTrue("expected MetaObjects removal hint, got: " + e.getMessage(),
                e.getMessage().contains(
                    "If \"object-types\" is part of MetaObjects, MetaObjects now has this itself: remove yours."));
        }
    }

    @Test
    public void structuralChildAndFindTypeExtensionsPreserveOwnersAndInheritedPruning() {
        MetaDataTypeProvider childOnly = provider("child-ext", new String[0], r -> {
            r.extendStructuralChild(MetaObject.TYPE_OBJECT, MetaObject.SUBTYPE_VALUE, "view", "base");
            r.extendStructuralChild(MetaObject.TYPE_OBJECT, MetaObject.SUBTYPE_PROJECTION, "view", "base");
        });
        MetaDataTypeProvider findTypeExt = provider("find-type-ext", new String[]{"child-ext"}, r ->
            r.findType(MetaObject.TYPE_OBJECT, MetaObject.SUBTYPE_PROJECTION)
             .optionalAttribute("findTypeProbe", StringAttribute.SUBTYPE_STRING));

        MetaDataRegistry registry = RegistryManifest.composeMetamodelRegistry(List.of(childOnly, findTypeExt));

        assertEquals("object-types",
            registry.getAttrProvider(MetaObject.TYPE_OBJECT, MetaObject.SUBTYPE_VALUE, "provided"));
        assertEquals("find-type-ext",
            registry.getAttrProvider(MetaObject.TYPE_OBJECT, MetaObject.SUBTYPE_PROJECTION, "findTypeProbe"));
        assertNull("inherited @discriminator on object.projection must still be pruned after child/findType extensions",
            registry.getChildRequirement(MetaObject.TYPE_OBJECT, MetaObject.SUBTYPE_PROJECTION, "discriminator"));
    }

    @Test
    public void commonAttrConflictMessagesCarryMetaObjectsHint() {
        MetaDataException commonVsCommon = refusal(
            provider("owner-a", new String[0], r ->
                r.registerCommonAttribute("sharedNote", StringAttribute.SUBTYPE_STRING, false)),
            provider("owner-b", new String[]{"owner-a"}, r ->
                r.registerCommonAttribute("sharedNote", StringAttribute.SUBTYPE_STRING, false)));
        assertEquals(ErrorCode.ERR_PROVIDER_ATTR_CONFLICT, commonVsCommon.getCode().orElseThrow());
        assertTrue(commonVsCommon.getMessage().contains(
            "If \"owner-a\" is part of MetaObjects, MetaObjects now has this itself: remove yours."));

        MetaDataException typeVsCommon = refusal(
            provider("owner-a", new String[0], r ->
                r.registerCommonAttribute("sharedNote", StringAttribute.SUBTYPE_STRING, false)),
            provider("owner-b", new String[]{"owner-a"}, r -> probe(r, "sharedNote")));
        assertEquals(ErrorCode.ERR_PROVIDER_ATTR_CONFLICT, typeVsCommon.getCode().orElseThrow());
        assertTrue(typeVsCommon.getMessage().contains(
            "If \"owner-a\" is part of MetaObjects, MetaObjects now has this itself: remove yours."));

        MetaDataException commonVsType = refusal(
            provider("owner-a", new String[0], r -> probe(r, "sharedNote")),
            provider("owner-b", new String[]{"owner-a"}, r ->
                r.registerCommonAttribute("sharedNote", StringAttribute.SUBTYPE_STRING, false)));
        assertEquals(ErrorCode.ERR_PROVIDER_ATTR_CONFLICT, commonVsType.getCode().orElseThrow());
        assertTrue(commonVsType.getMessage().contains(
            "If \"owner-a\" is part of MetaObjects, MetaObjects now has this itself: remove yours."));
    }

    @Test
    public void siblingSubtypesMayUseOneName() {
        MetaDataRegistry registry = MetaDataRegistry.compose(List.of(
            provider("owner-a", new String[0], r -> probe(r, "physicalName")),
            provider("owner-b", new String[]{"owner-a"}, r -> sibling(r, "physicalName"))));
        assertEquals("owner-a", registry.getAttrProvider("template", "probe", "physicalName"));
        assertEquals("owner-b", registry.getAttrProvider("template", "sibling", "physicalName"));
    }

    @Test
    public void registrationOutsideAProviderTurnClaimsNothingAndCollidesWithNothing() {
        MetaDataRegistry registry = MetaDataRegistry.compose(List.of(
            provider("owner-a", new String[0], r -> root(r, "physicalName"))));
        // After compose no provider is running: unowned, so not refused.
        probe(registry, "physicalName");
        assertEquals("owner-a", registry.getAttrProvider("template", "base", "physicalName"));
        assertNull(registry.getAttrProvider("template", "probe", "physicalName"));
    }

    @Test
    public void shippedCoreProvidersComposeWithNoCollisionAndNameTheirOwner() {
        // Composing the shipped core is itself the audit: any cross-provider claim on a
        // node type would throw ERR_PROVIDER_ATTR_SHADOW here.
        MetaDataRegistry registry = RegistryManifest.composeMetamodelRegistry(List.of());
        assertNotNull(registry.getAttrProvider("metadata", "base", "isAbstract"));
    }

    @Test
    public void directiveExtensionResolvesAttributesAddedToParentAfterChildRegistration() {
        String directive = """
            {
              "provider": "owner-b",
              "extends": [
                {
                  "type": "template",
                  "subType": "probe",
                  "children": [
                    { "type": "attr", "subType": "string", "name": "addedOnChild", "min": 0, "max": 1, "description": "Child ext." }
                  ]
                }
              ]
            }
            """;
        MetaDataRegistry registry = MetaDataRegistry.compose(List.of(
            provider("owner-a", new String[0], r -> {
                root(r, "baseAttr");
                probe(r, "probeAttr");
            }),
            provider("owner-b", new String[]{"owner-a"}, r -> {
                r.extendType(RootTemplate.class, def ->
                    def.optionalAttributeWithConstraints("addedOnParent")
                       .ofType(StringAttribute.SUBTYPE_STRING).asSingle());
                r.applyProviderExtends(SpecMetamodelReader.fromJson(directive), "owner-b", Map.of());
            })));

        TypeDefinition probeDef = registry.getTypeDefinition(TemplateConstants.TYPE_TEMPLATE, "probe");
        assertNotNull(probeDef);
        assertTrue("extended child must inherit attribute added to parent after child registration",
            probeDef.getInheritedChildRequirements().containsKey("addedOnParent"));
        assertNotNull(probeDef.getChildRequirement("addedOnParent"));
        assertNotNull(probeDef.getChildRequirement("addedOnChild"));
        assertEquals("owner-a", registry.getAttrProvider(TemplateConstants.TYPE_TEMPLATE, "probe", "probeAttr"));
        assertEquals("owner-b", registry.getAttrProvider(TemplateConstants.TYPE_TEMPLATE, "probe", "addedOnChild"));
        assertNull("inherited parent attr must not be stamped as direct on the child",
            registry.getAttrProvider(TemplateConstants.TYPE_TEMPLATE, "probe", "addedOnParent"));
    }

    @Test
    public void directiveExtensionDefersInheritanceWhenParentRegistersLater() {
        String directive = """
            {
              "provider": "child-first",
              "extends": [
                {
                  "type": "template",
                  "subType": "probe",
                  "children": [
                    { "type": "attr", "subType": "string", "name": "childExtAttr", "min": 0, "max": 1, "description": "Child ext." }
                  ]
                }
              ]
            }
            """;
        MetaDataRegistry registry = MetaDataRegistry.compose(List.of(
            provider("child-first", new String[0], r -> {
                probe(r, "probeAttr");
                r.applyProviderExtends(SpecMetamodelReader.fromJson(directive), "child-first", Map.of());
            }),
            provider("parent-later", new String[]{"child-first"}, r -> root(r, "lateParentAttr"))));

        TypeDefinition probeDef = registry.getTypeDefinition(TemplateConstants.TYPE_TEMPLATE, "probe");
        assertNotNull(probeDef);
        assertTrue("extended child registered before parent must inherit parent's attribute once parent registers",
            probeDef.getInheritedChildRequirements().containsKey("lateParentAttr"));
        assertNotNull(probeDef.getChildRequirement("lateParentAttr"));
        assertEquals("child-first", registry.getAttrProvider(TemplateConstants.TYPE_TEMPLATE, "probe", "probeAttr"));
        assertEquals("child-first", registry.getAttrProvider(TemplateConstants.TYPE_TEMPLATE, "probe", "childExtAttr"));
        assertNull(registry.getAttrProvider(TemplateConstants.TYPE_TEMPLATE, "probe", "lateParentAttr"));
    }
}
