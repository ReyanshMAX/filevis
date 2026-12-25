/** True when a key press belongs to a form field, so global shortcuts must ignore it. */
export function isTyping(e: KeyboardEvent): boolean {
  const t = e.target;
  return (
    t instanceof HTMLElement &&
    (t.isContentEditable || t.matches('input:not([type=range]), textarea, select'))
  );
}
