// Both runtime bindings implement the same finder API. The Node package ships
// NodeNext-compatible declarations, including explicit extensions on re-exports.
declare module '@ff-labs/fff-bun' {
  export { FileFinder } from '@ff-labs/fff-node';
}
