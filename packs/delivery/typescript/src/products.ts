// What each product can do, as the settings rules ask it (ADR-0070; round 2 design sections 3.5
// and 4.3, round 3 section 3.2). The model says what a provision needs; a setting names the
// product; this table says whether that product delivers it. A setup may refuse, and may never
// deliver less and stay quiet, so a product this table does not list is taken to offer nothing
// beyond keeping one copy: asking it for more is ERR_PRODUCT_CANNOT, naming the product as unknown.
//
// The rows are the designs' research results, not a catalogue. Each capability is one the rules
// ask for:
//
//   strongZones    multiWriter with strong consistency across the zones of one region
//   strongRegions  multiWriter with strong consistency across regions (with a witness or a third)
//   standbyRegions a standby copy in another region that can be promoted
//
// `protocols` is the wire a product speaks, against a binding.messaging @protocol pin.
// `limitation` is what a product gives up to offer what it offers: reported as an advisory
// whenever a resource is given that product, since passing quietly would hide it.

/** A capability the settings rules ask a product for. */
export type ProductCapability = "strongZones" | "strongRegions" | "standbyRegions";

export interface ProductFacts {
  readonly can: readonly ProductCapability[];
  readonly protocols?: readonly string[];
  readonly limitation?: string;
}

/** The products the designs researched, by the name a setting gives them. */
export const PRODUCTS: Readonly<Record<string, ProductFacts>> = {
  // Relational. Round 3, 3.2: only one researched product agrees strongly between writers.
  "aurora-postgresql": { can: ["standbyRegions"] },
  "aurora-dsql": {
    can: ["strongZones", "strongRegions"],
    limitation: "its PostgreSQL dialect drops triggers and limits a transaction to 3,000 rows",
  },
  postgres: { can: ["standbyRegions"] },
  "railway-postgres": { can: [] },
  // Key-value (the Redis protocol): no product agrees strongly between writers.
  "elasticache-valkey": { can: [] },
  valkey: { can: [] },
  "railway-redis": { can: [] },
  // Document and search: one primary writes.
  documentdb: { can: ["standbyRegions"] },
  mongodb: { can: ["standbyRegions"] },
  "opensearch-service": { can: [] },
  opensearch: { can: [] },
  // Object stores: Amazon's keeps every object in several zones; copies between regions are eventual.
  s3: { can: ["strongZones", "standbyRegions"] },
  seaweedfs: { can: ["standbyRegions"] },
  // Queues: no researched queue replicates to a standby region (round 2, 3.5).
  sqs: { can: ["strongZones"], protocols: ["sqs"] },
  rabbitmq: { can: ["strongZones"], protocols: ["amqp"] },
  "amazon-mq-rabbitmq": { can: [], protocols: ["amqp"] },
  // Streams.
  msk: { can: ["strongZones"], protocols: ["kafka"] },
  kafka: { can: ["strongZones", "strongRegions"], protocols: ["kafka"] },
};

/** What the table knows of `product`, or undefined when it does not list it. */
export function productFacts(product: string): ProductFacts | undefined {
  return Object.hasOwn(PRODUCTS, product) ? PRODUCTS[product] : undefined;
}

/** How a capability reads in a message. */
export const CAPABILITY_TEXT: Readonly<Record<ProductCapability, string>> = {
  strongZones: "strong agreement between writers across the zones of one region",
  strongRegions: "strong agreement between writers across regions",
  standbyRegions: "a standby copy in another region",
};
