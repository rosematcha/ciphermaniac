/** A row's first line: where it was played, and how much. */
export function PlaceTitle(props: { name: string; line: string }) {
  return (
    <span class='hx-top'>
      <span class='hx-name'>{props.name}</span>
      <span class='hx-line'>{props.line}</span>
    </span>
  );
}
