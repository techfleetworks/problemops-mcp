// The compiled data/*.json is bundled into the Workers build at build time (ADR 0009):
// no filesystem read on the edge. Typed as `unknown` here so tsc does not parse the
// large data files to infer a literal type; src/worker-dataset.ts casts each import to
// its compiled Raw* shape, and buildDataset consumes that one shape for every runtime.
declare module "*.json" {
  const value: unknown;
  export default value;
}
