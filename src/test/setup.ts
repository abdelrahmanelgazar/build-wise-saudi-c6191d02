import "@testing-library/jest-dom/vitest";

// Provide isolated placeholder env vars only in Vitest when .env is absent (e.g. CI without secrets)
if (typeof process !== "undefined" && process.env["VITEST"]) {
  if (!process.env["VITE_SUPABASE_URL"]) {
    process.env["VITE_SUPABASE_URL"] = "https://vitest-placeholder.supabase.co";
  }
  if (!process.env["VITE_SUPABASE_PUBLISHABLE_KEY"]) {
    process.env["VITE_SUPABASE_PUBLISHABLE_KEY"] = "sb_publishable_vitest_placeholder";
  }
}

Object.defineProperty(window, "scrollTo", {
  writable: true,
  value: () => {},
});

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
  }),
});

if (typeof globalThis.crypto?.subtle?.digest === "function" && typeof Buffer !== "undefined") {
  const originalDigest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
  globalThis.crypto.subtle.digest = (algorithm: AlgorithmIdentifier, data: BufferSource) => {
    const normalized = ArrayBuffer.isView(data)
      ? Buffer.from(data.buffer, data.byteOffset, data.byteLength)
      : Buffer.from(new Uint8Array(data));
    return originalDigest(algorithm, normalized);
  };
}
