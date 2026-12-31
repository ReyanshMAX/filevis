/** How names are drawn, shared by the labels and by the choice of a level's front view. */
export const MAX_NAMES = 30;
export const NAME_HEIGHT = 17;
/** How far below the middle of a node its name starts, in scene units. */
export const NAME_BELOW = 0.5;
export const CENTRE_NAME_BELOW = 0.75;
const MAX_CHARS = 28;
const CHAR_WIDTH = 7.3;

export function clipName(label: string): string {
  return label.length > MAX_CHARS ? `${label.slice(0, MAX_CHARS - 1)}…` : label;
}

/** Estimated, because measuring text every frame is slow. */
export function nameWidth(label: string): number {
  return Math.min(label.length, MAX_CHARS) * CHAR_WIDTH + 8;
}
