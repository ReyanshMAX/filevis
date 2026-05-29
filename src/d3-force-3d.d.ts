declare module 'd3-force-3d' {
  // SPEC-DEFER: d3-force-3d has no official @types package — minimal ambient declaration
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function forceSimulation(nodes?: any[]): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function forceManyBody(): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function forceLink(links?: any[]): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function forceCollide(radius?: number): any;
}
