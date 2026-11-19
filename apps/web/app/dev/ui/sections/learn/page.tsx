import type { Metadata } from "next";
import { GalleryFrame } from "../../_components/Specimen";
import { LearnSection } from "../../_sections/learn";

export const metadata: Metadata = { title: "UI Gallery · Learn", robots: { index: false, follow: false } };

export default function Page() {
  return (
    <GalleryFrame title="UI Gallery · Learn">
      <LearnSection />
    </GalleryFrame>
  );
}
