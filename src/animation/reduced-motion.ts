const query = window.matchMedia('(prefers-reduced-motion: reduce)');

/** Read when motion starts, so a change of the system setting applies right away. */
export function reducedMotion(): boolean {
  return query.matches;
}
