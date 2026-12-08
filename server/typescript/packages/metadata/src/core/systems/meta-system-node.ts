// The node class behind the systems vocabulary (ADR-0070): `organization.*`,
// `system.*`, `app.*`, `build.*`, `resource.*` and `role.*`. No subtype carries
// behaviour of its own; attributes are read with the resolving accessors (ADR-0039).

import { MetaData } from "../../shared/meta-data.js";

/** A node of the systems vocabulary. */
export class MetaSystemsNode extends MetaData {}
