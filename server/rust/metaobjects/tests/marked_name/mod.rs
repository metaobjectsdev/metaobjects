//! The `example-marked-name` test provider of the shared corpora.

use metaobjects::errors::MetaError;
use metaobjects::registry::{AttrSchema, NameFacet, TypeDefinition, TypeRegistry};

/// A project's own `source.topic`, whose `@topic` holds a name.
pub fn register_marked_name(r: &mut TypeRegistry) -> Result<(), MetaError> {
    let mut def = TypeDefinition::new("source", "topic", "");
    let mut topic = AttrSchema::simple("topic", Some("string"), "");
    topic.required = true;
    topic.names = Some(NameFacet {
        form: "topic".to_string(),
    });
    def.attributes = vec![topic];
    r.register(def)
}
