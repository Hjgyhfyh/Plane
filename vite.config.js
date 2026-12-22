import { defineConfig } from "vite";

// jsconfig keeps "jsx": "preserve" for the full-project typecheck; the web dev server and build
// still need an automatic JSX runtime because the sources do not import a JSX factory.
export default defineConfig({
  oxc: { jsx: { runtime: "automatic" } },
});
