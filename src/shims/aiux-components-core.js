import { LitElement } from 'lit';
export class AIUXElement extends LitElement {
  static properties = { data: { type: Object }, loaderData: { type: Object } };
  createRenderRoot() { return this; }
}
export class AIUXWidgetElement extends AIUXElement {}
const noopDec = () => (target) => target;
export const decorators = {
  name: noopDec,
  description: noopDec,
  bestFor: noopDec,
  chatCompatible: noopDec,
  category: noopDec,
  server: noopDec,
  discoverable: noopDec,
  acl: noopDec,
  global: noopDec,
};
export const getSystemProperty = (_key, fallback = '') => fallback;
export const sp = {};
export const aiuxFetch = (...args) => fetch(...args);