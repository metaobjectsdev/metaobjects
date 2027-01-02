/**
 * Minimal neutral models A–E (plus latest-row over a self-reference) for verifying
 * single-owner view path step resolution against real rows in SQLite and PostgreSQL.
 */
import { InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";

const pk = { "identity.primary": { name: "pk", "@fields": ["id"] } };
const id = { "field.long": { name: "id" } };
const table = (name: string) => ({ "source.rdb": { "@kind": "table", "@table": name } });
const replicaView = (name: string) => ({ "source.rdb": { "@kind": "view", "@role": "replica", "@view": name } });
const ref = (name: string, fk: string, target: string) => ({
  "identity.reference": { name, "@fields": [fk], "@references": target },
});

export async function loadModel(doc: unknown, fileId = "meta.model.json"): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader().load([
    new InMemoryStringSource(JSON.stringify(doc), { id: fileId }),
  ]);
  if (errors.length > 0) {
    throw new Error(`Expected model to load cleanly, got: ${errors.map((e) => e.message).join("; ")}`);
  }
  return root;
}

/** Model A: Node has a parent FK and counts its declared to-many `children`. */
export function modelA(): unknown {
  return {
    "metadata.root": {
      package: "acme::tree",
      children: [
        {
          "object.entity": {
            name: "Node",
            children: [
              table("nodes"),
              replicaView("v_node"),
              pk,
              id,
              { "field.long": { name: "parentId" } },
              { "field.string": { name: "label", "@required": true } },
              ref("parentRef", "parentId", "Node"),
              { "relationship.association": { name: "children", "@objectRef": "Node", "@cardinality": "many" } },
              {
                "field.long": {
                  name: "childCount",
                  children: [
                    { "origin.aggregate": { "@agg": "count", "@of": "Node.id", "@via": "Node.children" } },
                  ],
                },
              },
            ],
          },
        },
      ],
    },
  };
}

/** Model B: Order has a pinned note FK, Note has an order FK; Order counts declared to-many `notes`. */
export function modelB(): unknown {
  return {
    "metadata.root": {
      package: "acme::orders",
      children: [
        {
          "object.entity": {
            name: "Order",
            children: [
              table("orders"),
              replicaView("v_order"),
              pk,
              id,
              { "field.long": { name: "pinnedNoteId" } },
              ref("pinnedNoteRef", "pinnedNoteId", "Note"),
              { "relationship.association": { name: "notes", "@objectRef": "Note", "@cardinality": "many" } },
              {
                "field.long": {
                  name: "noteCount",
                  children: [
                    { "origin.aggregate": { "@agg": "count", "@of": "Note.id", "@via": "Order.notes" } },
                  ],
                },
              },
            ],
          },
        },
        {
          "object.entity": {
            name: "Note",
            children: [
              table("notes"),
              pk,
              id,
              { "field.long": { name: "orderId", "@required": true } },
              { "field.string": { name: "body", "@required": true } },
              ref("orderRef", "orderId", "Order"),
            ],
          },
        },
      ],
    },
  };
}

/** Model C: same mutual reference as B, latest note via declared relationship or reverse hop. */
export function modelC(mode: "declared" | "backwards"): unknown {
  return {
    "metadata.root": {
      package: "acme::orders",
      children: [
        {
          "object.entity": {
            name: "Order",
            children: [
              table("orders"),
              replicaView("v_order"),
              pk,
              id,
              { "field.long": { name: "pinnedNoteId" } },
              ref("pinnedNoteRef", "pinnedNoteId", "Note"),
              ...(mode === "declared"
                ? [{ "relationship.association": { name: "notes", "@objectRef": "Note", "@cardinality": "many" } }]
                : []),
              {
                "field.string": {
                  name: "latestNote",
                  children: [
                    {
                      "origin.first": {
                        "@of": "Note.body",
                        "@via": "Order.notes",
                        "@orderBy": ["recordedAt:desc"],
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
        {
          "object.entity": {
            name: "Note",
            children: [
              table("notes"),
              pk,
              id,
              { "field.long": { name: "orderId", "@required": true } },
              { "field.string": { name: "body", "@required": true } },
              { "field.timestamp": { name: "recordedAt", "@required": true } },
              ref("orderRef", "orderId", "Order"),
            ],
          },
        },
      ],
    },
  };
}

/** Latest row over a self-reference, declared (`Node.children`) or backwards (`Node.nodes`). */
export function modelSelfRefFirst(mode: "declared" | "backwards"): unknown {
  return {
    "metadata.root": {
      package: "acme::tree",
      children: [
        {
          "object.entity": {
            name: "Node",
            children: [
              table("nodes"),
              replicaView("v_node"),
              pk,
              id,
              { "field.long": { name: "parentId" } },
              { "field.string": { name: "label", "@required": true } },
              ref("parentRef", "parentId", "Node"),
              ...(mode === "declared"
                ? [{ "relationship.association": { name: "children", "@objectRef": "Node", "@cardinality": "many" } }]
                : []),
              {
                "field.string": {
                  name: "latestChild",
                  children: [
                    {
                      "origin.first": {
                        "@of": "Node.label",
                        "@via": mode === "declared" ? "Node.children" : "Node.nodes",
                        "@orderBy": ["id:desc"],
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      ],
    },
  };
}

/**
 * Model D: Gold extends Vip extends Account, one shared table; Account and Vip each count
 * `notes` backwards over different keys (accountRef vs vipRef).
 */
export function modelD(): unknown {
  return {
    "metadata.root": {
      package: "acme::accounts",
      children: [
        {
          "object.entity": {
            name: "Account",
            children: [
              table("accounts"),
              replicaView("v_account"),
              pk,
              id,
              {
                "field.long": {
                  name: "accountNoteCount",
                  children: [
                    { "origin.aggregate": { "@agg": "count", "@of": "Note.id", "@via": "Account.notes" } },
                  ],
                },
              },
            ],
          },
        },
        {
          "object.entity": {
            name: "Vip",
            extends: "Account",
            children: [
              replicaView("v_vip"),
              {
                "field.long": {
                  name: "vipNoteCount",
                  children: [
                    { "origin.aggregate": { "@agg": "count", "@of": "Note.id", "@via": "Vip.notes" } },
                  ],
                },
              },
            ],
          },
        },
        {
          "object.entity": {
            name: "Gold",
            extends: "Vip",
            children: [replicaView("v_gold")],
          },
        },
        {
          "object.entity": {
            name: "Note",
            children: [
              table("notes"),
              pk,
              id,
              { "field.long": { name: "accountId" } },
              { "field.long": { name: "vipId" } },
              ref("accountRef", "accountId", "Account"),
              ref("vipRef", "vipId", "Vip"),
            ],
          },
        },
      ],
    },
  };
}

/**
 * Model E: Note points at both Account and Vip on one shared table; Vip inherits Account's count.
 * Works for both declared relationship `Account.notes` and reverse hop `Account.notes`.
 */
export function modelE(mode: "declared" | "backwards"): unknown {
  return {
    "metadata.root": {
      package: "acme::accounts",
      children: [
        {
          "object.entity": {
            name: "Account",
            children: [
              table("accounts"),
              replicaView("v_account"),
              pk,
              id,
              ...(mode === "declared"
                ? [{ "relationship.association": { name: "notes", "@objectRef": "Note", "@cardinality": "many" } }]
                : []),
              {
                "field.long": {
                  name: "noteCount",
                  children: [
                    { "origin.aggregate": { "@agg": "count", "@of": "Note.id", "@via": "Account.notes" } },
                  ],
                },
              },
            ],
          },
        },
        {
          "object.entity": {
            name: "Vip",
            extends: "Account",
            children: [replicaView("v_vip")],
          },
        },
        {
          "object.entity": {
            name: "Note",
            children: [
              table("notes"),
              pk,
              id,
              { "field.long": { name: "accountId" } },
              { "field.long": { name: "vipId" } },
              ref("accountRef", "accountId", "Account"),
              ref("vipRef", "vipId", "Vip"),
            ],
          },
        },
      ],
    },
  };
}
