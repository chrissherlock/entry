import { dispatchSharedOutbox } from '../../packages/shared-outbox/index.js';

// These are the only Stock inventory event types currently backed by Books
// posting rules and production workflows. Cost revaluation remains staged.
export const STOCK_INVENTORY_SUPPORTED_EVENT_TYPES = Object.freeze([
  'STOCK_INVENTORY_PURCHASED',
  'STOCK_INVENTORY_SOLD',
  'STOCK_INVENTORY_COUNT_ADJUSTED',
  'STOCK_INVENTORY_MOVEMENT_REVERSED',
]);

export function dispatchStockInventoryOutbox(stockDb, options = {}) {
  return dispatchSharedOutbox(stockDb, {
    ...options,
    tableName: 'stock_inventory_outbox',
    sourceSystem: 'entry.stock',
    eligibleEventTypes: STOCK_INVENTORY_SUPPORTED_EVENT_TYPES,
  });
}
