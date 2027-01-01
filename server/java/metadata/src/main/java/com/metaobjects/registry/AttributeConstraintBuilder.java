package com.metaobjects.registry;

import com.metaobjects.MetaData;
import com.metaobjects.attr.MetaAttribute;
import com.metaobjects.attr.StringAttribute;
import com.metaobjects.constraint.PlacementConstraint;
import com.metaobjects.constraint.CustomConstraint;
import com.metaobjects.validation.NameFacet;
import com.metaobjects.validation.ReferenceFacet;

import java.util.Arrays;
import java.util.function.Predicate;

/**
 * Fluent builder for creating attribute constraints with comprehensive type safety and validation.
 *
 * <p>This builder provides a self-documenting API for defining attribute constraints that specify:</p>
 * <ul>
 *   <li><strong>Type specification:</strong> The underlying attribute type (string, int, boolean, etc.)</li>
 *   <li><strong>Cardinality:</strong> Single value, array, set, or map semantics</li>
 *   <li><strong>Value constraints:</strong> Ranges, enums, patterns, and custom validation</li>
 * </ul>
 *
 * <strong>Usage Examples:</strong>
 * <pre>{@code
 * // Array of strings (like identity fields)
 * .optionalAttribute(ATTR_FIELDS).ofType(SUBTYPE_STRING).asArray()
 *
 * // Enumerated generation strategies
 * .optionalAttribute(ATTR_GENERATION).ofType(SUBTYPE_STRING).withEnum("increment", "uuid", "assigned")
 *
 * // Integer with range constraint
 * .optionalAttribute(ATTR_MAX_LENGTH).ofType(SUBTYPE_INT).withRange(1, 10000)
 *
 * // String with regex pattern validation
 * .optionalAttribute(ATTR_PATTERN).ofType(SUBTYPE_STRING).withRegex()
 * }</pre>
 *
 * @since 6.2.8
 */
public class AttributeConstraintBuilder {

    private final TypeDefinitionBuilder parent;
    private final String attributeName;
    private final boolean required;

    /**
     * Create an attribute constraint builder
     *
     * @param parent Parent TypeDefinitionBuilder for method chaining
     * @param attributeName Name of the attribute being constrained
     * @param required Whether this attribute is required (true) or optional (false)
     */
    public AttributeConstraintBuilder(TypeDefinitionBuilder parent, String attributeName, boolean required) {
        this.parent = parent;
        this.attributeName = attributeName;
        this.required = required;
    }

    /**
     * Specify the underlying attribute type (string, int, boolean, etc.)
     *
     * @param attributeSubType The attribute subType using constants from attribute classes
     * @return AttributeTypeBuilder for cardinality and constraint specification
     */
    public AttributeTypeBuilder ofType(String attributeSubType) {
        return new AttributeTypeBuilder(parent, attributeName, attributeSubType, required);
    }

    /**
     * Fluent builder for attribute type specification and constraints
     */
    public static class AttributeTypeBuilder {

        private final TypeDefinitionBuilder parent;
        private final String attributeName;
        private final String attributeSubType;
        private final boolean required;
        private ReferenceFacet ref;
        private NameFacet names;

        /**
         * Create an attribute type builder
         *
         * @param parent Parent TypeDefinitionBuilder for method chaining
         * @param attributeName Name of the attribute being constrained
         * @param attributeSubType The attribute subType (string, int, boolean, etc.)
         * @param required Whether this attribute is required (true) or optional (false)
         */
        public AttributeTypeBuilder(TypeDefinitionBuilder parent, String attributeName,
                                  String attributeSubType, boolean required) {
            this.parent = parent;
            this.attributeName = attributeName;
            this.attributeSubType = attributeSubType;
            this.required = required;
        }

        // ==================== REFERENCE SPECIFICATION ====================

        /**
         * Make this attribute a checked link: its value must name a node of one of
         * {@code targetTypes}. The loader refuses a value that names nothing with
         * {@code ERR_REF_UNRESOLVED} and one that names another kind of node with
         * {@code ERR_REF_WRONG_KIND}.
         *
         * <pre>{@code
         * def.optionalAttributeWithConstraints("usesConstant").ofType("string").references("constant").asSingle();
         * }</pre>
         *
         * @param targetTypes one or more type names, never {@code *}
         * @return This builder, for the cardinality method that registers the attribute
         */
        public AttributeTypeBuilder references(String... targetTypes) {
            return references(ReferenceFacet.to(targetTypes));
        }

        /**
         * Make this attribute a checked link with a full reference facet: target subtypes, a
         * {@code Target.field} path, a scope or the provider's own error codes.
         *
         * @param facet What the value must resolve to
         * @return This builder, for the cardinality method that registers the attribute
         * @throws IllegalStateException if the attribute is not a string
         */
        public AttributeTypeBuilder references(ReferenceFacet facet) {
            if (!StringAttribute.SUBTYPE_STRING.equals(attributeSubType)) {
                throw new IllegalStateException("only a string attr may be a reference (@" + attributeName
                    + " is \"" + attributeSubType + "\")");
            }
            if (names != null) {
                throw new IllegalStateException(nameRefusal("an attr is a name or a reference, never both"));
            }
            this.ref = facet;
            return this;
        }

        /**
         * Say that this attribute holds a name of the item it is written on, so
         * {@code @renamedFrom} may carry an old value of it (ADR-0076). For example:
         * {@code def.optionalAttributeWithConstraints("topic").ofType("string").names("topic").asSingle();}
         *
         * @param form The full form of an old name: labels joined by dots ({@code schema.table.column})
         * @return This builder, for the cardinality method that registers the attribute
         * @throws IllegalStateException if the attribute is not a string, is a reference, or the form
         *         is not labels joined by dots
         */
        public AttributeTypeBuilder names(String form) {
            if (!StringAttribute.SUBTYPE_STRING.equals(attributeSubType)) {
                throw new IllegalStateException(nameRefusal("only a single-valued string attr may hold a name"));
            }
            if (ref != null) {
                throw new IllegalStateException(nameRefusal("an attr is a name or a reference, never both"));
            }
            if (!NameFacet.isForm(form)) {
                throw new IllegalStateException(nameRefusal(NameFacet.FORM_RULE));
            }
            this.names = new NameFacet(form);
            return this;
        }

        private String nameRefusal(String why) {
            return "@" + attributeName + " has an invalid name facet: " + why + ".";
        }

        // ==================== CARDINALITY SPECIFICATION ====================

        /**
         * Specify this attribute holds a single value (default behavior)
         *
         * @return Parent TypeDefinitionBuilder for method chaining
         */
        public TypeDefinitionBuilder asSingle() {
            return registerAttributeWithConstraints(false, false, false);
        }

        /**
         * Specify this attribute holds an array of values
         *
         * <p>This is the key method for fields like identity.fields that contain multiple values.</p>
         *
         * @return Parent TypeDefinitionBuilder for method chaining
         */
        public TypeDefinitionBuilder asArray() {
            return registerAttributeWithConstraints(true, false, false);
        }

        /**
         * Specify this attribute holds a set of unique values
         *
         * @return Parent TypeDefinitionBuilder for method chaining
         */
        public TypeDefinitionBuilder asSet() {
            return registerAttributeWithConstraints(false, true, false);
        }

        /**
         * Specify this attribute holds a map/properties structure
         *
         * @return Parent TypeDefinitionBuilder for method chaining
         */
        public TypeDefinitionBuilder asMap() {
            return registerAttributeWithConstraints(false, false, true);
        }

        // ==================== CONSTRAINT SPECIFICATION ====================

        /**
         * Add an enumeration constraint (valid values)
         *
         * @param validValues Array of valid string values
         * @return Parent TypeDefinitionBuilder for method chaining
         */
        public TypeDefinitionBuilder withEnum(String... validValues) {
            AttributeConstraintSpecBuilder builder = new AttributeConstraintSpecBuilder(this);
            return builder.withEnum(validValues);
        }

        /**
         * Add a range constraint for numeric values
         *
         * @param min Minimum value (inclusive)
         * @param max Maximum value (inclusive)
         * @return Parent TypeDefinitionBuilder for method chaining
         */
        public TypeDefinitionBuilder withRange(int min, int max) {
            AttributeConstraintSpecBuilder builder = new AttributeConstraintSpecBuilder(this);
            return builder.withRange(min, max);
        }

        /**
         * Add regex pattern validation for string values
         *
         * @return Parent TypeDefinitionBuilder for method chaining
         */
        public TypeDefinitionBuilder withRegex() {
            AttributeConstraintSpecBuilder builder = new AttributeConstraintSpecBuilder(this);
            return builder.withRegex();
        }

        /**
         * Add custom validation logic
         *
         * @param validator Custom predicate for value validation
         * @return Parent TypeDefinitionBuilder for method chaining
         */
        public TypeDefinitionBuilder withCustom(Predicate<Object> validator) {
            AttributeConstraintSpecBuilder builder = new AttributeConstraintSpecBuilder(this);
            return builder.withCustom(validator);
        }

        /**
         * Internal method to register the attribute with specified cardinality constraints
         */
        private TypeDefinitionBuilder registerAttributeWithConstraints(boolean isArray, boolean isSet, boolean isMap) {
            if (names != null && (isArray || isSet || isMap)) {
                throw new IllegalStateException(nameRefusal("only a single-valued string attr may hold a name"));
            }

            // 1. Register basic child requirement
            if (required) {
                parent.requiredChild(MetaAttribute.TYPE_ATTR, attributeSubType, attributeName);
            } else {
                parent.optionalChild(MetaAttribute.TYPE_ATTR, attributeSubType, attributeName);
            }

            if (ref != null) {
                parent.attrRef(attributeName, ref);
            }
            if (names != null) {
                parent.attrNames(attributeName, names);
            }

            // 2. Generate cardinality constraints
            if (isArray) {
                generateArrayConstraint();
            } else if (isSet) {
                generateSetConstraint();
            } else if (isMap) {
                generateMapConstraint();
            }

            return parent;
        }

        /**
         * Generate array constraint for this attribute
         */
        private void generateArrayConstraint() {
            String constraintId = parent.getType() + "." + parent.getSubType() + "." + attributeName + ".array";
            String description = attributeName + " attribute must be an array on " +
                               parent.getType() + "." + parent.getSubType();

            CustomConstraint arrayConstraint = new CustomConstraint(
                constraintId, description,
                (metadata) -> parent.getType().equals(metadata.getType()) &&
                             parent.getSubType().equals(metadata.getSubType()),
                (metadata, value) -> isArrayValue(value),
                "Array constraint validation"
            );

            parent.addAutoGeneratedConstraint(arrayConstraint);
        }

        /**
         * Generate set constraint for this attribute
         */
        private void generateSetConstraint() {
            String constraintId = parent.getType() + "." + parent.getSubType() + "." + attributeName + ".set";
            String description = attributeName + " attribute must be a set on " +
                               parent.getType() + "." + parent.getSubType();

            CustomConstraint setConstraint = new CustomConstraint(
                constraintId, description,
                (metadata) -> parent.getType().equals(metadata.getType()) &&
                             parent.getSubType().equals(metadata.getSubType()),
                (metadata, value) -> isSetValue(value),
                "Set constraint validation"
            );

            parent.addAutoGeneratedConstraint(setConstraint);
        }

        /**
         * Generate map constraint for this attribute
         */
        private void generateMapConstraint() {
            String constraintId = parent.getType() + "." + parent.getSubType() + "." + attributeName + ".map";
            String description = attributeName + " attribute must be a map on " +
                               parent.getType() + "." + parent.getSubType();

            CustomConstraint mapConstraint = new CustomConstraint(
                constraintId, description,
                (metadata) -> parent.getType().equals(metadata.getType()) &&
                             parent.getSubType().equals(metadata.getSubType()),
                (metadata, value) -> isMapValue(value),
                "Map constraint validation"
            );

            parent.addAutoGeneratedConstraint(mapConstraint);
        }

        /**
         * Check if value represents an array (JSON array or comma-delimited string)
         */
        private boolean isArrayValue(Object value) {
            if (value == null) return true; // null is valid for optional arrays
            if (value instanceof String) {
                // Any string is acceptable: JSON-array text ("[...]"), the
                // comma-delimited internal form ("a,b"), OR the cross-port
                // bare-string single-element sugar (e.g. @fields: "id" ≡ ["id"]
                // — pinned by deserializesBareStringAsArrayForIdentityFields and
                // the conformance corpus). NOTE: this constraint was effectively
                // dead until FR-024's nested-name fix (the enforcer's attr
                // lookup matched by bare name while attrs registered folded, so
                // the value was always null) — rejecting single-value sugar was
                // never the contract.
                return true;
            }
            return false;
        }

        /**
         * Check if value represents a set (unique values)
         */
        private boolean isSetValue(Object value) {
            // For now, same validation as array - uniqueness checked elsewhere
            return isArrayValue(value);
        }

        /**
         * Check if value represents a map/properties
         */
        private boolean isMapValue(Object value) {
            if (value == null) return true; // null is valid for optional maps
            if (value instanceof String) {
                String str = (String) value;
                // Check for JSON object format or properties format
                return str.startsWith("{") && str.endsWith("}") || str.contains("=");
            }
            return false;
        }
    }

    /**
     * Builder for additional constraint specifications
     */
    public static class AttributeConstraintSpecBuilder {

        private final AttributeTypeBuilder typeBuilder;

        public AttributeConstraintSpecBuilder(AttributeTypeBuilder typeBuilder) {
            this.typeBuilder = typeBuilder;
        }

        /**
         * Add enumeration constraint and finalize as single value
         */
        public TypeDefinitionBuilder withEnum(String... validValues) {
            generateEnumConstraint(validValues);
            return typeBuilder.asSingle();
        }

        /**
         * Add range constraint and finalize as single value
         */
        public TypeDefinitionBuilder withRange(int min, int max) {
            generateRangeConstraint(min, max);
            return typeBuilder.asSingle();
        }

        /**
         * Add regex constraint and finalize as single value
         */
        public TypeDefinitionBuilder withRegex() {
            generateRegexConstraint();
            return typeBuilder.asSingle();
        }

        /**
         * Add custom constraint and finalize as single value
         */
        public TypeDefinitionBuilder withCustom(Predicate<Object> validator) {
            generateCustomConstraint(validator);
            return typeBuilder.asSingle();
        }

        // Chain to cardinality methods
        public TypeDefinitionBuilder andAsArray() { return typeBuilder.asArray(); }
        public TypeDefinitionBuilder andAsSingle() { return typeBuilder.asSingle(); }
        public TypeDefinitionBuilder andAsSet() { return typeBuilder.asSet(); }
        public TypeDefinitionBuilder andAsMap() { return typeBuilder.asMap(); }

        private void generateEnumConstraint(String... validValues) {
            String constraintId = typeBuilder.parent.getType() + "." + typeBuilder.parent.getSubType() +
                                "." + typeBuilder.attributeName + ".enum";
            String description = typeBuilder.attributeName + " must be one of: " + Arrays.toString(validValues);

            CustomConstraint enumConstraint = new CustomConstraint(
                constraintId, description,
                (metadata) -> typeBuilder.parent.getType().equals(metadata.getType()) &&
                             typeBuilder.parent.getSubType().equals(metadata.getSubType()),
                (metadata, value) -> value == null || Arrays.asList(validValues).contains(value.toString()),
                "Enum constraint validation"
            );

            typeBuilder.parent.addAutoGeneratedConstraint(enumConstraint);
        }

        private void generateRangeConstraint(int min, int max) {
            String constraintId = typeBuilder.parent.getType() + "." + typeBuilder.parent.getSubType() +
                                "." + typeBuilder.attributeName + ".range";
            String description = typeBuilder.attributeName + " must be between " + min + " and " + max;

            CustomConstraint rangeConstraint = new CustomConstraint(
                constraintId, description,
                (metadata) -> typeBuilder.parent.getType().equals(metadata.getType()) &&
                             typeBuilder.parent.getSubType().equals(metadata.getSubType()),
                (metadata, value) -> {
                    if (value == null) return true;
                    try {
                        int intValue = Integer.parseInt(value.toString());
                        return intValue >= min && intValue <= max;
                    } catch (NumberFormatException e) {
                        return false;
                    }
                },
                "Range constraint validation"
            );

            typeBuilder.parent.addAutoGeneratedConstraint(rangeConstraint);
        }

        private void generateRegexConstraint() {
            String constraintId = typeBuilder.parent.getType() + "." + typeBuilder.parent.getSubType() +
                                "." + typeBuilder.attributeName + ".regex";
            String description = typeBuilder.attributeName + " must match regex pattern";

            CustomConstraint regexConstraint = new CustomConstraint(
                constraintId, description,
                (metadata) -> typeBuilder.parent.getType().equals(metadata.getType()) &&
                             typeBuilder.parent.getSubType().equals(metadata.getSubType()),
                (metadata, value) -> value == null || value.toString().matches("^[a-zA-Z_][a-zA-Z0-9_]*$"),
                "Regex constraint validation"
            );

            typeBuilder.parent.addAutoGeneratedConstraint(regexConstraint);
        }

        private void generateCustomConstraint(Predicate<Object> validator) {
            String constraintId = typeBuilder.parent.getType() + "." + typeBuilder.parent.getSubType() +
                                "." + typeBuilder.attributeName + ".custom";
            String description = typeBuilder.attributeName + " must pass custom validation";

            CustomConstraint customConstraint = new CustomConstraint(
                constraintId, description,
                (metadata) -> typeBuilder.parent.getType().equals(metadata.getType()) &&
                             typeBuilder.parent.getSubType().equals(metadata.getSubType()),
                (metadata, value) -> validator.test(value),
                "Custom validation logic"
            );

            typeBuilder.parent.addAutoGeneratedConstraint(customConstraint);
        }
    }
}