/**
 * A copy button's label. It keeps the width of its resting words while it says
 * "Copied", so the button holds still, and the new word fades up.
 */
export function HoldWords(props: { said: boolean; rest: string }) {
  return (
    <span class='hold-words' classList={{ 'is-said': props.said }} data-rest={props.rest}>
      {props.said ? 'Copied' : props.rest}
    </span>
  );
}
