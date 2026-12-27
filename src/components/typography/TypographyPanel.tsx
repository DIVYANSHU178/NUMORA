import { PanelSection } from '../ui/PanelSection';
import { CharacterSourceSelector } from './CharacterSourceSelector';
import { FontSelector } from './FontSelector';
import { GlyphSizeControl } from './GlyphSizeControl';

export function TypographyPanel() {
  return (
    <>
      <PanelSection title="Character Source" badge="Unicode Ready">
        <CharacterSourceSelector />
      </PanelSection>
      <PanelSection title="Local Typography" badge="Self-Hosted OFL">
        <FontSelector />
      </PanelSection>
      <PanelSection title="Glyph Geometry & Packing">
        <GlyphSizeControl />
      </PanelSection>
    </>
  );
}
