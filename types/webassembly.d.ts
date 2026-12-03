/**
 * @license
 * Copyright 2026 Autohand AI LLC
 * SPDX-License-Identifier: Apache-2.0
 */

// The project compiles against lib ES2022 without lib.dom, which is where
// TypeScript declares WebAssembly. Node and Bun both provide the global; this
// declares only the surface the in-memory image codecs use.
declare namespace WebAssembly {
  interface Module {}
  function compile(bytes: Uint8Array): Promise<Module>;
}
