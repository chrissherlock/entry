import { AsyncLocalStorage } from 'node:async_hooks';
const storage = new AsyncLocalStorage();
export function runWithBusinessActionId(businessActionId, fn) {
  return storage.run({ businessActionId: businessActionId || null }, fn);
}
export function getCurrentBusinessActionId() {
  return storage.getStore()?.businessActionId || null;
}
