// The queue card's rows (phase-09 plan §4.2; board V3Queue `dl`): Time ("Blitz 5+3 · rated", or "Blitz · 5+3 or
// similar" once presets merge), Position ("Paris Opera, 1858" or "Standard start") and Rating ("1084–1284 · ±100";
// blank until the join ack). Server compatible.

export type QueueRowsProps = { time: string; position: string; rating: string };

export function QueueRows({ time, position, rating }: QueueRowsProps) {
  return (
    <dl className="qu-dl" data-testid="queue-rows">
      <dt className="qu-lbl">Time</dt>
      <dd data-testid="queue-row-time">{time}</dd>
      <dt className="qu-lbl">Position</dt>
      <dd data-testid="queue-row-position">{position}</dd>
      <dt className="qu-lbl">Rating</dt>
      <dd className="qu-mono" data-testid="queue-row-rating">
        {rating}
      </dd>
    </dl>
  );
}
