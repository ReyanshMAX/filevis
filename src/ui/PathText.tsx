/** A path that gives up its middle when there is little room. Its last name is always there. */
export function PathText({ path }: { path: string }) {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  if (cut <= 0) {
    return (
      <span className="path-text">
        <span>{path}</span>
      </span>
    );
  }
  return (
    <>
      {/* Two parts side by side would be read out as two words. */}
      <span className="unseen">{path}</span>
      <span className="path-text" aria-hidden="true">
        <span>{path.slice(0, cut)}</span>
        <span>{path.slice(cut)}</span>
      </span>
    </>
  );
}
