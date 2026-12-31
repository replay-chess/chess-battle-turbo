// Maintenance responses are failures to the page cache (phase-11 plan §7.6 `./maintenance`, S20).
//
// During maintenance the middleware answers member documents with the maintenance page: status 503 and the header
// `x-rc-maintenance: 1`. For the offline allow-list (./pages.ts) such an answer must behave like a network failure:
// the member's cached page is served instead, and the maintenance HTML never overwrites it. `maintenanceAsFailure` is
// the same rule as a Workbox plugin (`fetchDidSucceed` throws), for any Workbox route that wants it.

export const MAINTENANCE_HEADER = "x-rc-maintenance";

export function isMaintenanceResponse(res: Pick<Response, "status" | "headers"> | null | undefined): boolean {
  return Boolean(res) && res!.status === 503 && res!.headers.get(MAINTENANCE_HEADER) === "1";
}

export class MaintenanceResponseError extends Error {
  constructor(readonly response: Response) {
    super("maintenance");
    this.name = "MaintenanceResponseError";
  }
}

/** Workbox plugin: a maintenance answer is thrown, so NetworkFirst falls back to its cache. */
export const maintenanceAsFailure = {
  fetchDidSucceed: async ({ response }: { response: Response }): Promise<Response> => {
    if (isMaintenanceResponse(response)) throw new MaintenanceResponseError(response);
    return response;
  },
};
