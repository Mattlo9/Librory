import { localEngine, type LocalEngine } from '@embedpdf/engine';

let sharedPdfEngine: LocalEngine | null = null;

/**
 * Returns the lazy module-scoped singleton EmbedPDF `LocalEngine`.
 *
 * Pass this instance directly to `<Viewer engine={getSharedPdfEngine()}>`
 * (NOT as a thunk factory): `@embedpdf/react` treats a passed instance as
 * borrowed and skips `engine.destroy()` on unmount while still closing each
 * viewer's document handles via `kernel.destroy()`. This avoids re-spawning
 * the PDFium worker and re-compiling WASM across tab switches, split-pane
 * dual PDFs, and trips back to the library.
 *
 * `encoderWorker: 'inline'` spawns EmbedPDF's dependency-free OffscreenCanvas
 * encoder pool from a blob URL (permitted by CSP `worker-src 'self' blob:`)
 * with zero extra static worker asset files on Windows or Unix WebViews, and
 * gracefully degrades to main-thread encoding if workers cannot start.
 */
export function getSharedPdfEngine(): LocalEngine {
  if (sharedPdfEngine === null) {
    sharedPdfEngine = localEngine({
      defaultFallbackFonts: false,
      encoderWorker: 'inline',
    });
  }
  return sharedPdfEngine;
}

/**
 * Begins booting the shared PDFium worker and WASM module eagerly while the
 * lazy PDF reader chunk and document metadata are loading.
 */
export function warmupSharedPdfEngine(): void {
  if (typeof Worker === 'undefined') {
    return;
  }
  try {
    getSharedPdfEngine().warmup();
  } catch {
    // Allow Viewer's error boundary to surface any runtime boot failure.
  }
}

/**
 * Destroys and clears the shared singleton instance (intended for unit tests).
 */
export function resetSharedPdfEngineForTests(): void {
  if (sharedPdfEngine !== null) {
    const engine = sharedPdfEngine;
    sharedPdfEngine = null;
    void engine.destroy().catch(() => {});
  }
}
