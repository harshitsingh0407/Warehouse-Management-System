/**
 * Links into the inventory screens with filters pre-applied. Codes travel along with ids so the
 * target page can show "Bin: A-01-02" chips without an extra request.
 */
export function stockLink(
  filter: { locationId: string; locationCode: string } | { itemId: string; sku: string },
) {
  return `/inventory/stock?${new URLSearchParams(filter).toString()}`;
}

export function historyLink(b: {
  locationId: string;
  locationCode: string;
  itemId: string;
  sku: string;
}) {
  return `/inventory/ledger?${new URLSearchParams(b).toString()}`;
}
