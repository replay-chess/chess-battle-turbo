// The v3 article's table of contents (phase-11 plan S7): the `## ` headings of a post's MDX source, with the ids the
// MDX `h2` renders (components/mdx/mdx-shared.tsx `headingId`: lower case, everything but letters, digits, spaces and hyphens
// dropped, spaces to hyphens). Pure; lib/blog-headings.test.ts checks the ids against the posts in content/blog.

export function blogHeadingId(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-");
}

/** The `## ` headings of an MDX source (outside code fences), with their ids. */
export function headingsOfSource(source: string): { id: string; text: string }[] {
  const out: { id: string; text: string }[] = [];
  let fenced = false;
  for (const line of source.split("\n")) {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const m = /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (!m) continue;
    const text = m[1]!.replace(/[*_`]/g, "").trim();
    const id = blogHeadingId(text);
    if (text && id) out.push({ id, text });
  }
  return out;
}
