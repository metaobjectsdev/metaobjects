package com.metaobjects;

import com.metaobjects.attr.StringAttribute;
import com.metaobjects.field.IntegerField;
import com.metaobjects.field.MetaField;
import com.metaobjects.field.StringField;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.EntityMetaObject;
import org.junit.Test;

import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * A node lists its own children first, in the order they were added, then what it inherits and does
 * not declare itself. These tests hold that list through adding, replacing and removing children.
 */
public class MetaDataChildListTest {

    private static EntityMetaObject object(String name, MetaData... children) {
        EntityMetaObject object = new EntityMetaObject(name);
        for (MetaData child : children) object.addChild(child);
        return object;
    }

    private static StringAttribute attr(String name, String value) {
        StringAttribute attr = new StringAttribute(name);
        attr.setValueAsString(value);
        return attr;
    }

    private static List<String> names(List<? extends MetaData> children) {
        return children.stream().map(c -> c.getType() + ":" + c.getName()).toList();
    }

    /** The node's own children and what it inherits. */
    private static List<MetaData> all(MetaData node) { return node.getChildren(MetaData.class, true); }

    @Test
    public void childrenAreListedInOrderAfterEachChange() {
        StringField a = new StringField("a");
        EntityMetaObject object = object("Thing", a, new StringField("b"), attr("a", "same name, another type"));
        assertEquals(List.of("field:a", "field:b", "attr:a"), names(object.getChildren()));
        assertEquals(List.of("field:a", "field:b"), names(object.getChildren(MetaField.class)));
        assertEquals(List.of("attr:a"), names(object.getChildrenOfType("attr", true)));

        // An attribute added again takes the place of the first, at the end; a field is refused.
        StringAttribute replacement = attr("a", "new value");
        object.addChild(replacement);
        object.addChild(attr("b", "same name, another type"));
        assertEquals(List.of("field:a", "field:b", "attr:a", "attr:b"), names(object.getChildren()));
        assertSame(replacement, object.getChildOfType("attr", "a"));
        try {
            object.addChild(new IntegerField("a"));
            fail("expected the second field to be refused");
        } catch (InvalidMetaDataException e) {
            assertSame(a, object.getChildOfType("field", "a"));
        }
        object.addChild(attr("a", "again"));
        assertEquals(List.of("field:a", "field:b", "attr:b", "attr:a"), names(object.getChildren()));

        object.deleteChildOfType("field", "a");
        assertEquals(List.of("field:b", "attr:b", "attr:a"), names(object.getChildren()));
        assertFalse(object.hasChild("a", MetaField.class));

        object.addChild(new StringField("c"));
        assertEquals(List.of("field:b", "attr:b", "attr:a", "field:c"), names(object.getChildren()));
        object.clearChildren();
        assertEquals(List.of(), names(object.getChildren()));
    }

    @Test
    public void inheritedChildrenFollowAndADeclaredOneHidesItsParents() {
        EntityMetaObject grandparent = object("Grandparent", new StringField("id"), new StringField("deep"));
        EntityMetaObject parent = object("Parent", new StringField("id"), new StringField("name"));
        EntityMetaObject child = object("Child", new StringField("name"), new StringField("own"));
        parent.setSuperData(grandparent);
        child.setSuperData(parent);

        assertEquals(List.of("field:name", "field:own", "field:id", "field:deep"), names(all(child)));
        assertEquals(List.of("field:name", "field:own"), names(child.getChildren()));
        assertSame(child.getChildOfType("field", "name", false), child.getChildOfType("field", "name"));
        assertSame(parent.getChildOfType("field", "id", false), child.getChildOfType("field", "id"));
        assertSame(grandparent.getChildOfType("field", "deep", false), child.getChildOfType("field", "deep"));

        // Each change to any level shows in the next list.
        child.deleteChildOfType("field", "name");
        assertEquals(List.of("field:own", "field:id", "field:name", "field:deep"), names(all(child)));
        parent.deleteChildOfType("field", "id");
        assertSame(grandparent.getChildOfType("field", "id", false), child.getChildOfType("field", "id"));
        grandparent.addChild(new StringField("late"));
        assertEquals(List.of("field:own", "field:name", "field:id", "field:deep", "field:late"),
            names(all(child)));
    }

    @Test
    public void aMissIsReportedByTheNodeThatWasAsked() {
        EntityMetaObject parent = object("Parent", new StringField("id"));
        EntityMetaObject child = object("Child");
        child.setSuperData(parent);
        assertTrue(child.hasChild("id", MetaData.class));
        try {
            child.getChild("absent", MetaData.class);
            fail("expected a miss");
        } catch (MetaDataNotFoundException e) {
            assertEquals("MetaData child of class [" + MetaData.class + "] with name [absent] not found in ["
                + child + "]", e.getMessage());
        }
    }

    @Test
    public void aListInHandDoesNotChange() {
        MetaObject object = object("Thing", new StringField("a"), new StringField("b"));
        List<MetaData> before = object.getChildren();
        for (MetaData child : before) object.deleteChild(child);
        assertEquals(List.of("field:a", "field:b"), names(before));
        assertEquals(List.of(), names(object.getChildren()));
    }
}
