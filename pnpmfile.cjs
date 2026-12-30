// typescript-eslint 8.71.1 loads require("typescript") and rejects 7.x.
// The app compiler stays typescript@7.0.2. These lint packages get their own
// typescript@6.0.3 dependency so that import does not see the root compiler.

const TOOLING = new Set([
  "typescript-eslint",
  "@typescript-eslint/eslint-plugin",
  "@typescript-eslint/parser",
  "@typescript-eslint/project-service",
  "@typescript-eslint/tsconfig-utils",
  "@typescript-eslint/type-utils",
  "@typescript-eslint/typescript-estree",
  "@typescript-eslint/utils",
  "ts-api-utils",
  "eslint-import-resolver-typescript",
]);

function readPackage(pkg) {
  // Eve can select just-bash by default. OpenWaka always declares its own sandbox.
  if (pkg.name === "eve" && pkg.peerDependencies?.["just-bash"]) {
    delete pkg.peerDependencies["just-bash"];
    delete pkg.peerDependenciesMeta?.["just-bash"];
  }
  if (!TOOLING.has(pkg.name) || pkg.peerDependencies?.typescript == null) {
    return pkg;
  }
  pkg.dependencies = pkg.dependencies ?? {};
  pkg.dependencies.typescript = "6.0.3";
  delete pkg.peerDependencies.typescript;
  return pkg;
}

module.exports = {
  hooks: {
    readPackage,
  },
};
