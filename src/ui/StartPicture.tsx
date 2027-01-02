/** Folders and files around the centre. Shapes and colours are those of the scene. */
const FOLDERS = [
  { x: 74, y: 92, r: 15 },
  { x: 296, y: 52, r: 18 },
  { x: 86, y: 262, r: 21 },
  { x: 208, y: 34, r: 11 },
];
const FILES = [
  { x: 146, y: 130, s: 13 },
  { x: 346, y: 198, s: 14 },
  { x: 206, y: 312, s: 16 },
  { x: 32, y: 180, s: 12 },
];
const CENTRE = { x: 196, y: 184, r: 27 };
const EDITED = { x: 300, y: 262, r: 23 };
const PICKED = { x: 262, y: 132, s: 16 };

/** A faceted ball, as the scene draws a folder: a hexagon around one facet that faces you. */
function Ball({ x, y, r, tone }: { x: number; y: number; r: number; tone: string }) {
  const at = (i: number, k: number) => {
    const a = (i * Math.PI) / 3 + 0.3;
    return `${(x + Math.cos(a) * r * k).toFixed(1)},${(y + Math.sin(a) * r * k).toFixed(1)}`;
  };
  // Corners of the front facet point at every other corner of the rim.
  const facets = [0, 2, 4].flatMap((i) => [
    [at(i, 0.58), at(i, 1), at(i + 1, 1)],
    [at(i, 0.58), at(i - 1, 1), at(i, 1)],
    [at(i, 0.58), at(i + 1, 1), at(i + 2, 0.58)],
  ]);
  return (
    <g className={tone}>
      <polygon className="back" points={[0, 1, 2, 3, 4, 5].map((i) => at(i, 1)).join(' ')} />
      {facets.map((corners, i) => (
        <polygon
          key={i}
          points={corners.join(' ')}
          opacity={[0.5, 0.72, 0.6, 0.66, 0.44, 0.74, 0.96, 0.84, 0.88][i]}
        />
      ))}
      <polygon points={[0, 2, 4].map((i) => at(i, 0.58)).join(' ')} />
    </g>
  );
}

/** A cube from above, as the scene draws a file. */
function Cube({ x, y, s, tone }: { x: number; y: number; s: number; tone: string }) {
  const h = s * 0.55;
  return (
    <g className={tone}>
      <polygon
        className="back"
        points={`${x},${y - h * 1.6} ${x + s},${y - h * 0.6} ${x + s},${y + h * 1.2} ${x},${y + h * 2.2} ${x - s},${y + h * 1.2} ${x - s},${y - h * 0.6}`}
      />
      <polygon
        points={`${x},${y - h * 1.6} ${x + s},${y - h * 0.6} ${x},${y + h * 0.4} ${x - s},${y - h * 0.6}`}
      />
      <polygon
        opacity={0.62}
        points={`${x - s},${y - h * 0.6} ${x},${y + h * 0.4} ${x},${y + h * 2.2} ${x - s},${y + h * 1.2}`}
      />
      <polygon
        opacity={0.4}
        points={`${x + s},${y - h * 0.6} ${x},${y + h * 0.4} ${x},${y + h * 2.2} ${x + s},${y + h * 1.2}`}
      />
    </g>
  );
}

/** What the scene looks like, and what its four colours mean. */
export function StartPicture() {
  return (
    <figure className="picture">
      <svg viewBox="8 8 408 336" aria-hidden="true">
        <g className="links">
          {[...FOLDERS, ...FILES, EDITED, PICKED].map(({ x, y }) => (
            <line key={`${x} ${y}`} x1={CENTRE.x} y1={CENTRE.y} x2={x} y2={y} />
          ))}
        </g>
        <path className="trail" d="M206 312 Q 262 330 300 262" />
        <polyline className="picked-line" points={`${PICKED.x},${PICKED.y} 318,112 334,112`} />
        <g className="panel">
          <rect x="334" y="96" width="80" height="60" rx="6" />
          <path d="M346 112h34M346 126h54M346 140h44" />
          <line className="picked-line" x1="334" x2="334" y1="104" y2="120" />
        </g>
        {FILES.map((f) => (
          <Cube key={`${f.x} ${f.y}`} {...f} tone="file" />
        ))}
        {FOLDERS.map((f) => (
          <Ball key={`${f.x} ${f.y}`} {...f} tone="folder" />
        ))}
        <Ball {...CENTRE} tone="folder" />
        <Ball {...EDITED} tone="edited" />
        <Cube {...PICKED} tone="picked" />
      </svg>
      <figcaption>
        <ul>
          <li>
            <span className="mark folder" /> Folder
          </li>
          <li>
            <span className="mark" /> File
          </li>
          <li>
            <span className="mark edited" /> Changed by the agent
          </li>
          <li>
            <span className="mark picked" /> Selected by you
          </li>
        </ul>
      </figcaption>
    </figure>
  );
}
