import { defineConfig } from "oxfmt";

export default defineConfig({
  sortPackageJson: true,
  sortImports: true,
  ignorePatterns: [],
  sortTailwindcss: {
    stylesheet: "packages/ui/src/styles.css",
    functions: ["cn", "cva"],
  },
  proseWrap: "never",
});
