import { defineConfig } from "oxlint";

export default defineConfig({
  plugins: ["eslint", "typescript", "unicorn", "oxc", "react", "import"],
  env: {
    browser: true,
    node: true,
  },
  options: {
    typeAware: true,
    typeCheck: true,
  },
  rules: {
    "no-constant-condition": "off",
    "no-else-return": "error",
    "no-param-reassign": "error",
    "default-param-last": "error",
    "no-unused-vars": [
      "error",
      {
        args: "none",
        caughtErrors: "none",
        varsIgnorePattern: "^_",
        destructuredArrayIgnorePattern: "^_",
        fix: {
          imports: "safe-fix",
          variables: "off",
        },
      },
    ],
    "react/self-closing-comp": "error",
    "typescript/no-inferrable-types": "error",
    "typescript/no-non-null-assertion": "off",
    "typescript/prefer-as-const": "error",
    "typescript/prefer-enum-initializers": "error",
    "typescript/no-unnecessary-template-expression": "error",
    "typescript/ban-ts-comment": "off",
    "tailwindcss/no-unknown-classes": [
      "error",
      {
        ignorePrefixes: ["osmix-", "maplibregl-"],
      },
    ],
    "tailwindcss/no-duplicate-classes": "error",
    "tailwindcss/no-conflicting-classes": "error",
    "tailwindcss/no-deprecated-classes": "error",
    "tailwindcss/no-unnecessary-whitespace": "error",
    "tailwindcss/no-hardcoded-colors": "error",
    "tailwindcss/no-unnecessary-arbitrary-value": "error",
    "tailwindcss/prefer-theme-tokens": "error",
    "tailwindcss/enforce-canonical": "error",
  },
  overrides: [
    {
      files: ["packages/*/src/**/*.ts", "packages/*/src/**/*.tsx"],
      rules: {
        "import/extensions": [
          "error",
          "always",
          {
            ignorePackages: true,
          },
        ],
      },
    },
    {
      files: ["**/*.test.ts", "**/*.test.tsx"],
      env: {
        vitest: true,
      },
    },
    {
      files: [
        "apps/app/src/**/*.ts",
        "apps/app/src/**/*.tsx",
        "packages/app-components/src/**/*.ts",
        "packages/app-components/src/**/*.tsx",
        "packages/ui/src/**/*.ts",
        "packages/ui/src/**/*.tsx",
      ],
      rules: {
        "osmix/no-raw-color": "error",
        "osmix/no-ascii-ellipsis": "error",
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                group: ["lucide-react"],
                allowImportNamePattern: "Icon$",
                allowTypeImports: true,
                message:
                  "Import lucide icons by their *Icon name (ChevronDownIcon, not ChevronDown).",
              },
            ],
          },
        ],
        "osmix/no-breakpoint-variant": "error",
        "shadcn/no-inline-styles": [
          "error",
          {
            message:
              "Style with tokens and layout classes; pass dynamic values through CSS custom properties. MapLibre paint objects are not DOM style.",
          },
        ],
        "shadcn/no-restyle": [
          "error",
          {
            allow: [
              "layout",
              "spacing",
              "*-inset",
              "truncate",
              "text-foreground",
              "text-muted-foreground",
              "text-destructive",
              "text-success",
              "text-warning",
              "text-info",
              "font-mono",
              "font-semibold",
              "font-medium",
              "border",
              "border-t",
              "border-b",
              "border-l",
              "border-r",
              "border-x",
              "border-y",
              "bg-muted",
              "bg-info",
              "bg-success",
              "bg-warning",
              "bg-destructive",
            ],
            contracts: [
              {
                pattern: "^(Button|ActionButton|IconButton)$",
                allow: ["layout", "*-inset"],
                message: {
                  spacing:
                    "{{component}} sets its own padding. Use a size ({{sizes}}), or margin here or gap on the parent.",
                },
              },
            ],
          },
        ],
      },
    },
    {
      files: [
        "apps/app/src/**/*.ts",
        "apps/app/src/**/*.tsx",
        "packages/app-components/src/**/*.ts",
        "packages/app-components/src/**/*.tsx",
      ],
      rules: {
        "tailwindcss/no-restricted-classes": [
          "error",
          {
            patterns: [
              {
                pattern: "^(?:[^:]*:)*text-(?:xs|sm|base|lg|xl|\\dxl)$",
                message:
                  "Font size belongs to primitives: the body is text-xs; Step and DialogTitle use text-sm.",
              },
              {
                pattern: "^(?:[^:]*:)*(?:uppercase|lowercase|capitalize|normal-case)$",
                message:
                  "Letter case comes from SectionTitle, CardHeader or DetailsSummary; write copy in sentence case.",
              },
              {
                pattern: "^(?:[^:]*:)*tracking-",
                message: "Letter spacing belongs to SectionTitle, CardHeader and DetailsSummary.",
              },
              {
                pattern: "^(?:[^:]*:)*font-(?:thin|extralight|light|bold|extrabold|black)$",
                message: "Use font-semibold or font-medium for emphasis; titles use SectionTitle.",
              },
              {
                pattern: "^(?:[^:]*:)*shadow-(?!none$)",
                message:
                  "Elevation belongs to primitives: MapPanel and Nav are raised, dialogs and popovers are modal, cards are flat.",
              },
              {
                pattern: "^(?:[^:]*:)*shadow$",
                message:
                  "Elevation belongs to primitives: MapPanel and Nav are raised, dialogs and popovers are modal, cards are flat.",
              },
              {
                pattern: "^(?:[^:]*:)*rounded(?:-|$)",
                message: "Corner radius belongs to primitives.",
              },
              {
                pattern: "^(?:[^:]*:)*space-[xy]-",
                message: "Use flex or grid with gap-* instead of space-*.",
              },
              {
                pattern: "^(?:[^:]*:)*(?:ring|ring-offset)(?:-|$)",
                message:
                  "Focus styling comes from the focus-ring utility, which primitives already apply.",
              },
              {
                pattern: "^(?:[^:]*:)*outline-(?!none$)",
                message:
                  "Focus styling comes from the focus-ring utility, which primitives already apply.",
              },
              {
                pattern: "^dark:",
                message:
                  "The theme is light only; a dark theme will redefine tokens, not add dark: classes.",
              },
              {
                pattern:
                  "^(?:[^:]*:)*bg-(?!(?:muted/50|info/5|info/10|success/10|warning/10|destructive/10|brand|transparent|none)$)",
                message:
                  "Backgrounds belong to primitives. Call sites may use bg-muted/50 (inset panel), bg-info/5 or /10 (active selection), bg-success|warning|destructive/10 (diff rows), bg-brand (map marks).",
              },
              {
                pattern:
                  "^(?:[^:]*:)*text-(?!(?:muted-foreground|foreground|destructive|success|warning|info|brand|left|center|right|start|end|justify|ellipsis|clip|wrap|nowrap|balance|pretty|xs|sm|base|lg|xl|\\dxl)$)",
                message:
                  "Text color at call sites is limited to text-foreground, text-muted-foreground and the status colors (destructive, success, warning, info).",
              },
              {
                pattern:
                  "^(?:[^:]*:)*border-(?!(?:[trblxyse](?:-\\d+)?|\\d+|solid|dashed|dotted|double|none|hidden|collapse|separate|transparent|border|input|white|app|(?:info|destructive|warning|success|brand)(?:/\\d+)?)$)",
                message:
                  "Border colors at call sites are limited to the status colors; primitives own the rest.",
              },
              {
                pattern: "^(?:[^:]*:)*overflow-(?:[xy]-)?(?:auto|scroll)$",
                message: "Use ScrollArea from @osmix/ui for scrollable content.",
              },
            ],
          },
        ],
        "tailwindcss/no-arbitrary-value": [
          "error",
          {
            allow: ["grid-cols-"],
          },
        ],
        "osmix/no-native-radio": "error",
        "react/forbid-elements": [
          "error",
          {
            forbid: [
              {
                element: "select",
                message: "Use NativeSelect from @osmix/ui.",
              },
              {
                element: "textarea",
                message: "Add a themed primitive to @osmix/ui before using a textarea.",
              },
              {
                element: "details",
                message: "Use Details, DetailsSummary and DetailsContent from @osmix/ui.",
              },
              {
                element: "summary",
                message: "Use Details, DetailsSummary and DetailsContent from @osmix/ui.",
              },
            ],
          },
        ],
        "osmix/no-icon-size-button": "error",
        "shadcn/require-static-classes": "error",
      },
    },
    {
      files: ["packages/ui/src/components/**"],
      rules: {
        "shadcn/no-restyle": "off",
      },
    },
    {
      files: [
        "packages/app-components/src/components/map-overlay.tsx",
        "packages/app-components/src/components/map-panel-header.tsx",
        "packages/app-components/src/components/app-links.tsx",
      ],
      rules: {
        "tailwindcss/no-restricted-classes": "off",
        "shadcn/no-restyle": "off",
      },
    },
    {
      files: ["apps/bench/**"],
      rules: {
        "tailwindcss/no-unknown-classes": "off",
      },
    },
  ],
  jsPlugins: ["oxlint-tailwindcss", "@shadcn/lint", "./scripts/lint/osmix-design.ts"],
  settings: {
    tailwindcss: {
      entryPoint: "packages/ui/src/styles.css",
    },
    shadcn: {
      ui: "@osmix/ui",
    },
  },
});
