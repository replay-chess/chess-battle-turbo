// The member's question (phase-07 plan §4.2.2): right-aligned, plain text. The question is rendered as a React text
// node only (never HTML), whatever was typed.
export function UserBubble({ text }: { text: string }) {
  return (
    <div className="co-user co-fade" data-testid="coach-user-bubble">
      <span className="co-vh">You asked: </span>
      {text}
    </div>
  );
}
