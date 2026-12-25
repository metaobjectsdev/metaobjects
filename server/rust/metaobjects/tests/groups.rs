use metaobjects::errors::{
    ERR_GROUP_EXTENDS_CYCLE, ERR_GROUP_EXTENDS_NOT_GROUP, ERR_GROUP_MEMBER_FORM_EXCLUDED,
    ERR_GROUP_MEMBER_UNRESOLVED,
};
use metaobjects::group_members;
use metaobjects::loader::{LoadResult, Loader};
use metaobjects::node::NodeId;
use metaobjects::providers::default_registry;

fn load(json: &str) -> LoadResult {
    let reg = default_registry().expect("default registry composes");
    Loader::new(&reg)
        .strict(true)
        .load_sources(&[("model.json".into(), json.into())])
}

fn find_obj(res: &LoadResult, name: &str) -> NodeId {
    res.tree
        .own_children(res.root)
        .iter()
        .copied()
        .find(|&c| {
            let n = res.tree.node(c);
            n.type_name == "object" && n.name == name
        })
        .expect("object exists")
}

#[test]
fn group_members_declared_inherited_extended_and_defaults() {
    let model = r#"{
      "metadata.root": {
        "package": "demo",
        "children": [
          {
            "object.entity": {
              "name": "Tracked",
              "abstract": true,
              "children": [
                { "field.uuid": { "name": "id", "@mutability": "readOnly" } },
                { "field.timestamp": { "name": "createdAt", "@autoSet": "onCreate" } },
                { "field.timestamp": { "name": "updatedAt", "@autoSet": "onUpdate" } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "uuid" } },
                {
                  "group.members": {
                    "name": "stamps",
                    "children": [
                      { "member.field": { "name": "id" } },
                      { "member.field": { "name": "createdAt" } }
                    ]
                  }
                }
              ]
            }
          },
          {
            "object.entity": {
              "name": "Client",
              "extends": "Tracked",
              "children": [
                { "field.string": { "name": "name" } },
                { "field.string": { "name": "site" } },
                { "field.string": { "name": "notes" } },
                { "field.string": { "name": "apiSecret", "@secret": true } },
                { "field.string": { "name": "internalFlag", "@formExclude": true } },
                { "field.timestamp": { "name": "syncedAt", "@default": "CURRENT_TIMESTAMP" } },
                { "layout.dataGrid": { "name": "list", "@columns": ["name", "site"] } },
                {
                  "group.members": {
                    "name": "create",
                    "children": [
                      { "member.field": { "name": "name" } },
                      { "member.field": { "name": "site" } }
                    ]
                  }
                },
                {
                  "group.members": {
                    "name": "view",
                    "extends": "Client.create",
                    "children": [
                      { "member.field": { "name": "notes" } }
                    ]
                  }
                }
              ]
            }
          },
          {
            "object.entity": {
              "name": "Plain",
              "extends": "Tracked",
              "children": [
                { "field.string": { "name": "title" } },
                { "field.string": { "name": "secretToken", "@secret": true } },
                { "field.string": { "name": "hidden", "@formExclude": true } }
              ]
            }
          }
        ]
      }
    }"#;

    let res = load(model);
    assert!(res.errors.is_empty(), "errors: {:?}", res.errors);

    let client = find_obj(&res, "Client");
    assert_eq!(group_members(&res.tree, client, "create"), vec!["name", "site"]);
    assert_eq!(group_members(&res.tree, client, "update"), vec!["name", "site"]);
    assert_eq!(group_members(&res.tree, client, "view"), vec!["name", "site", "notes"]);
    assert_eq!(group_members(&res.tree, client, "list"), vec!["name", "site"]);
    assert_eq!(group_members(&res.tree, client, "stamps"), vec!["id", "createdAt"]);
    assert!(group_members(&res.tree, client, "choice").is_empty());

    let plain = find_obj(&res, "Plain");
    assert_eq!(group_members(&res.tree, plain, "create"), vec!["title"]);
    assert_eq!(group_members(&res.tree, plain, "update"), vec!["title"]);
    assert_eq!(
        group_members(&res.tree, plain, "view"),
        vec!["id", "createdAt", "updatedAt", "title", "secretToken", "hidden"]
    );
    assert_eq!(
        group_members(&res.tree, plain, "list"),
        vec!["id", "createdAt", "updatedAt", "title", "secretToken", "hidden"]
    );
}

#[test]
fn load_checks_refuse_invalid_groups() {
    let unresolved = load(
        r#"{
          "metadata.root": {
            "package": "demo",
            "children": [{
              "object.entity": {
                "name": "Client",
                "children": [
                  { "field.string": { "name": "name" } },
                  { "group.members": { "name": "create", "children": [{ "member.field": { "name": "nmae" } }] } }
                ]
              }
            }]
          }
        }"#,
    );
    assert_eq!(
        unresolved.errors.iter().map(|e| e.code).collect::<Vec<_>>(),
        vec![ERR_GROUP_MEMBER_UNRESOLVED]
    );

    let not_group = load(
        r#"{
          "metadata.root": {
            "package": "demo",
            "children": [
              { "object.entity": { "name": "Base", "children": [{ "field.string": { "name": "id" } }] } },
              {
                "object.entity": {
                  "name": "Client",
                  "children": [
                    { "field.string": { "name": "name" } },
                    { "group.members": { "name": "create", "extends": "Base" } }
                  ]
                }
              }
            ]
          }
        }"#,
    );
    assert_eq!(
        not_group.errors.iter().map(|e| e.code).collect::<Vec<_>>(),
        vec![ERR_GROUP_EXTENDS_NOT_GROUP]
    );

    let cycle = load(
        r#"{
          "metadata.root": {
            "package": "demo",
            "children": [{
              "object.entity": {
                "name": "Client",
                "children": [
                  { "field.string": { "name": "name" } },
                  { "group.members": { "name": "a", "extends": "Client.b" } },
                  { "group.members": { "name": "b", "extends": "Client.a" } }
                ]
              }
            }]
          }
        }"#,
    );
    assert_eq!(
        cycle.errors.iter().map(|e| e.code).collect::<Vec<_>>(),
        vec![ERR_GROUP_EXTENDS_CYCLE]
    );

    let form_excluded = load(
        r#"{
          "metadata.root": {
            "package": "demo",
            "children": [{
              "object.entity": {
                "name": "Client",
                "children": [
                  { "field.string": { "name": "secret", "@formExclude": true } },
                  { "group.members": { "name": "create", "children": [{ "member.field": { "name": "secret" } }] } }
                ]
              }
            }]
          }
        }"#,
    );
    assert_eq!(
        form_excluded.errors.iter().map(|e| e.code).collect::<Vec<_>>(),
        vec![ERR_GROUP_MEMBER_FORM_EXCLUDED]
    );
}
