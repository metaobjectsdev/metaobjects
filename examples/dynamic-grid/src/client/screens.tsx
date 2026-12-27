/**
 * The shared screen file (`defineScreens<ScreensModel>`) for the workshop example.
 *
 * Binds the hand-written `today` page, keeps `/clients` as a custom address for
 * `Customer.list`, and defines the two demo permission personas used to verify
 * `canOpen(place)` in the browser and tests.
 */
import {
  browserAddress,
  defineScreens,
  webOpen,
  type AddressAdapter,
  type EntityFetcher,
  type ScreensConfig,
} from "@metaobjectsdev/runtime-web";
import type { AppPermission, RoutePlace, ScreensModel } from "../generated/screens.routes";
import { TodayPage } from "./today-page";

export type DemoRole = "manager" | "parts";

const PARTS_CLERK_PERMISSIONS: ReadonlySet<AppPermission> = new Set<AppPermission>([
  "demo::workshop.Part.list",
  "demo::workshop.Part.get",
  "demo::workshop.Technician.list",
  "demo::workshop.Technician.get",
]);

/** Permission predicate for the chosen demo role. Client-side UI gate only; the server stays the real guard. */
export function roleCan(role: DemoRole): (permission: AppPermission) => boolean {
  if (role === "manager") return () => true;
  return (permission) => PARTS_CLERK_PERMISSIONS.has(permission);
}

/** Build the typed shared screens config for `App`. */
export function buildWorkshopScreens(options: {
  readonly fetcher: EntityFetcher;
  readonly baseUrl: string;
  readonly role: DemoRole;
  readonly address?: AddressAdapter | undefined;
}): ScreensConfig<ScreensModel> {
  return defineScreens<ScreensModel>({
    fetcher: options.fetcher,
    baseUrl: options.baseUrl,
    can: roleCan(options.role),
    open: webOpen<RoutePlace>({
      address: options.address ?? browserAddress(),
      record: "page",
      create: "page",
      update: "page",
    }),
    pages: {
      today: { path: "/today", component: TodayPage },
      "Customer.list": { path: "/clients" },
    },
    words: {
      "today.title": "Today",
    },
  });
}
