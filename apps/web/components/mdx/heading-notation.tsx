// Serif headings with chess moves in them (regression blog-heading-digit-one): each move run (lib/blog-notation.ts)
// goes in a span in the body font at the heading's size, so "25...Nxd1" never reads "25...Nxdl". Only string children
// are split (elements such as links are left as they are); the text content, and so the heading ids and the table of
// contents, do not change. A heading without notation renders exactly as before.
import { Fragment, type ReactNode } from "react";
import { splitChessNotation } from "@/lib/blog-notation";

function splitString(text: string, key: string): ReactNode {
  const runs = splitChessNotation(text);
  if (!runs.some((r) => r.notation)) return text;
  return runs.map((r, i) =>
    r.notation ? (
      <span key={`${key}.${i}`} data-chess-notation="" className="font-sans">
        {r.text}
      </span>
    ) : (
      <Fragment key={`${key}.${i}`}>{r.text}</Fragment>
    ),
  );
}

/** Heading children with the chess moves of their strings wrapped in a body-font span. */
export function withChessNotation(children: ReactNode): ReactNode {
  if (typeof children === "string") return splitString(children, "n");
  if (Array.isArray(children)) {
    if (!children.some((c) => typeof c === "string" && splitChessNotation(c).some((r) => r.notation))) return children;
    // Keyed fragments: the returned array is a list to React, unlike the children MDX passed as arguments.
    return children.map((c, i) => <Fragment key={i}>{typeof c === "string" ? splitString(c, `n${i}`) : c}</Fragment>);
  }
  return children;
}
