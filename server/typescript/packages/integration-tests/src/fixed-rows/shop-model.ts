// The invented shop the fixed-rows samples load. Order matters in one place: a delete checks the
// tables that use the row in the order the model has them.

type Node = Record<string, unknown>;

const field = (type: string, name: string, more: Node = {}): Node => ({ [`field.${type}`]: { name, "@required": true, ...more } });
const optional = (type: string, name: string): Node => ({ [`field.${type}`]: { name } });
const generatedKey: Node[] = [
  { "field.long": { name: "id" } },
  { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
];
const primary = (...fields: string[]): Node => ({ "identity.primary": { name: "pk", "@fields": fields } });
const unique = (name: string, ...fields: string[]): Node => ({ "identity.secondary": { name, "@fields": fields } });
const reference = (name: string, column: string, target: string): Node =>
  ({ "identity.reference": { name, "@fields": [column], "@references": target } });
/** What the database does to the rows that point at a deleted row. */
const onDelete = (name: string, target: string, using: string, action: string): Node =>
  ({ "relationship.association": { name, "@objectRef": target, "@cardinality": "one", "@sourceRefField": using, "@onDelete": action } });
const tableOf = (name: string): string => name.replace(/(?<=.)([A-Z])/g, "_$1").toLowerCase();
const entity = (name: string, ...children: Node[]): Node =>
  ({ "object.entity": { name, children: [{ "source.rdb": { "@table": tableOf(name) } }, ...children] } });

export type OrderReference = "restrict" | "cascade" | "set-null";

/** `orders` is what the database does to a customer order when its status is deleted. */
export function shopModel(orders: OrderReference = "restrict"): string {
  const children: Node[] = [
    entity("OrderStatus", ...generatedKey, field("string", "code"), field("string", "label"), unique("statusByCode", "code")),
    entity("ShippingRule", ...generatedKey, field("string", "name"), field("long", "statusId"), field("int", "days"),
      unique("ruleByName", "name"), reference("status", "statusId", "OrderStatus")),
    entity("CustomerOrder", ...generatedKey,
      orders === "set-null" ? optional("long", "statusId") : field("long", "statusId"),
      reference("status", "statusId", "OrderStatus"),
      ...(orders === "restrict" ? [] : [onDelete("orderStatus", "OrderStatus", "statusId", orders)])),
    entity("Category", ...generatedKey, field("string", "code"), optional("long", "parentId"),
      unique("categoryByCode", "code"), reference("parent", "parentId", "Category")),
    entity("Country", field("string", "code"), field("string", "name"), primary("code")),
    entity("Region", ...generatedKey, field("string", "countryCode"), field("string", "code"), field("string", "name"),
      unique("regionByCountryAndCode", "countryCode", "code"), reference("country", "countryCode", "Country")),
    entity("Warehouse", ...generatedKey, field("string", "code"), field("long", "regionId"),
      unique("warehouseByCode", "code"), reference("region", "regionId", "Region")),
    entity("PaymentMethod", ...generatedKey, field("string", "code"), field("string", "name"),
      unique("paymentByCode", "code"), unique("paymentByName", "name")),
    entity("CountryPayment", field("string", "countryCode"), field("long", "paymentMethodId"),
      primary("countryCode", "paymentMethodId"),
      reference("country", "countryCode", "Country"), reference("paymentMethod", "paymentMethodId", "PaymentMethod")),
    entity("DeliverySpeed", field("enum", "speed", { "@values": ["standard", "express", "overnight"] }), field("int", "maxDays"),
      primary("speed")),
    entity("Holiday", ...generatedKey, field("string", "name"), field("date", "day"), field("boolean", "closed"),
      optional("string", "note"), unique("holidayByName", "name")),
    entity("MessageTemplate", ...generatedKey, field("string", "code"), field("string", "subject"),
      unique("messageByCode", "code")),
  ];
  return JSON.stringify({ "metadata.root": { package: "shop", children } });
}
