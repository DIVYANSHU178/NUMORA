import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from '../../src/app/App';
import { TimelineTrack } from '../../src/components/playback/TimelineTrack';
import { Toggle } from '../../src/components/ui/Toggle';

function srgbToLinear(channel8Bit: number): number {
  const s = channel8Bit / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function relativeLuminance(hex: string): number {
  const clean = hex.trim().replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`Invalid hex color: ${hex}`);
  }
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function wcagContrastRatio(foregroundHex: string, backgroundHex: string): number {
  const l1 = relativeLuminance(foregroundHex);
  const l2 = relativeLuminance(backgroundHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const TOKEN_MUTED_FG = '#8E96A4';
const TOKEN_PRIMARY_ACCENT_FILL = '#5B49E6';
const TOKEN_PRIMARY_ACCENT_HOVER = '#6857EE';
const TOKEN_PRIMARY_ACCENT_ACTIVE = '#4E3DD6';
const TOKEN_BG_PRIMARY = '#07080B';
const TOKEN_BG_CANVAS = '#090B10';
const TOKEN_BG_SECONDARY = '#0D0F14';
const TOKEN_BG_ELEVATED = '#12151C';
const TOKEN_TEXT_PRIMARY = '#F1F2F4';
const TOKEN_TEXT_SECONDARY = '#A0A5B0';
const TOKEN_FOCUS_ACCENT = '#7C6AF6';

describe('Phase 2 WCAG 2.2 AA color contrast verification (F-04)', () => {
  it('verifies rendered components actively emit passing contrast tokens and eliminate failing tokens', () => {
    const appHtml = renderToStaticMarkup(createElement(App));
    expect(appHtml).not.toContain('686E7A');
    expect(appHtml).not.toContain('555B66');
    expect(appHtml).not.toMatch(/bg-\[#7C6AF6\](?!\/)[^"]*text-white/);
    expect(appHtml).not.toMatch(/text-white[^"]*bg-\[#7C6AF6\](?!\/)/);
    // Primary button rest/hover/active rendered inside TopToolbar Export & GenerationSettings CTA
    expect(appHtml).toContain(`bg-[${TOKEN_PRIMARY_ACCENT_FILL}]`);
    expect(appHtml).toContain(`hover:bg-[${TOKEN_PRIMARY_ACCENT_HOVER}]`);
    expect(appHtml).toContain(`active:bg-[${TOKEN_PRIMARY_ACCENT_ACTIVE}]`);
    expect(appHtml).toContain(`text-[${TOKEN_MUTED_FG}]`);
    expect(appHtml).toContain(`disabled:text-[${TOKEN_MUTED_FG}]`);

    const timelineHtml = renderToStaticMarkup(createElement(TimelineTrack, { available: false }));
    expect(timelineHtml).toContain(`bg-[${TOKEN_BG_CANVAS}]`);
    expect(timelineHtml).toContain(`text-[${TOKEN_MUTED_FG}]`);

    const toggleHtml = renderToStaticMarkup(
      createElement(Toggle, { label: 'Edges', checked: true, onChange: () => {} }),
    );
    expect(toggleHtml).toContain(`bg-[${TOKEN_PRIMARY_ACCENT_FILL}]`);
  });

  it('ensures every informative normal-text pair achieves >= 4.5:1 WCAG 2.2 AA', () => {
    const normalTextPairs: readonly {
      readonly name: string;
      readonly fg: string;
      readonly bg: string;
    }[] = [
      {
        name: 'Primary button rest (#FFFFFF on #5B49E6)',
        fg: '#FFFFFF',
        bg: TOKEN_PRIMARY_ACCENT_FILL,
      },
      {
        name: 'Primary button hover (#FFFFFF on #6857EE)',
        fg: '#FFFFFF',
        bg: TOKEN_PRIMARY_ACCENT_HOVER,
      },
      {
        name: 'Primary button active (#FFFFFF on #4E3DD6)',
        fg: '#FFFFFF',
        bg: TOKEN_PRIMARY_ACCENT_ACTIVE,
      },
      { name: 'Secondary button (#F1F2F4 on #141821)', fg: TOKEN_TEXT_PRIMARY, bg: '#141821' },
      { name: 'Danger button (#F7969C on #23161D)', fg: '#F7969C', bg: '#23161D' },
      {
        name: 'Panel heading (#A0A5B0 on #0D0F14)',
        fg: TOKEN_TEXT_SECONDARY,
        bg: TOKEN_BG_SECONDARY,
      },
      {
        name: 'Panel description (#8E96A4 on #0D0F14)',
        fg: TOKEN_MUTED_FG,
        bg: TOKEN_BG_SECONDARY,
      },
      {
        name: 'Muted metadata labels (#8E96A4 on #12151C)',
        fg: TOKEN_MUTED_FG,
        bg: TOKEN_BG_ELEVATED,
      },
      {
        name: 'Muted helper captions (#8E96A4 on #07080B)',
        fg: TOKEN_MUTED_FG,
        bg: TOKEN_BG_PRIMARY,
      },
      {
        name: 'Timeline stage labels (#8E96A4 on #090B10)',
        fg: TOKEN_MUTED_FG,
        bg: TOKEN_BG_CANVAS,
      },
      {
        name: 'Disabled primary informative text (#8E96A4 on #191D26)',
        fg: TOKEN_MUTED_FG,
        bg: '#191D26',
      },
      {
        name: 'Disabled secondary informative text (#8E96A4 on #10131A)',
        fg: TOKEN_MUTED_FG,
        bg: '#10131A',
      },
      {
        name: 'Disabled ghost informative text (#8A92A0 on #0D0F14)',
        fg: '#8A92A0',
        bg: TOKEN_BG_SECONDARY,
      },
      { name: 'Selected quality card (#F1F2F4 on #1B1B2E)', fg: TOKEN_TEXT_PRIMARY, bg: '#1B1B2E' },
      {
        name: 'Modal subtitle & Export hints (#A0A5B0 on #0D0F14)',
        fg: TOKEN_TEXT_SECONDARY,
        bg: TOKEN_BG_SECONDARY,
      },
      {
        name: 'Export settings numeric input (#F1F2F4 on #12151C)',
        fg: TOKEN_TEXT_PRIMARY,
        bg: TOKEN_BG_ELEVATED,
      },
      {
        name: 'Crop dialog preset labels (#F1F2F4 on #1B1B2E)',
        fg: TOKEN_TEXT_PRIMARY,
        bg: '#1B1B2E',
      },
      { name: 'Tooltip text (#D2D6DF on #161A23)', fg: '#D2D6DF', bg: '#161A23' },
      { name: 'Alert error message (#F7969C on #23171D)', fg: '#F7969C', bg: '#23171D' },
      { name: 'Warning banner (#F0CF95 on #231D18)', fg: '#F0CF95', bg: '#231D18' },
      { name: 'Boundary notice text (#E4E1FE on #1A182D)', fg: '#E4E1FE', bg: '#1A182D' },
    ];

    for (const pair of normalTextPairs) {
      const ratio = wcagContrastRatio(pair.fg, pair.bg);
      expect(
        ratio,
        `${pair.name}: ${pair.fg} on ${pair.bg} measured ${ratio.toFixed(2)}:1 (< 4.5:1)`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('ensures meaningful non-text UI indicators achieve >= 3.0:1', () => {
    const uiIndicatorPairs: readonly {
      readonly name: string;
      readonly fg: string;
      readonly bg: string;
    }[] = [
      { name: 'Focus ring (#7C6AF6 on #12151C)', fg: TOKEN_FOCUS_ACCENT, bg: TOKEN_BG_ELEVATED },
      { name: 'Focus ring (#7C6AF6 on #0D0F14)', fg: TOKEN_FOCUS_ACCENT, bg: TOKEN_BG_SECONDARY },
      { name: 'Toggle switch knob (#FFFFFF on #161A23)', fg: '#FFFFFF', bg: '#161A23' },
      {
        name: 'Toggle switch knob (#FFFFFF on #5B49E6)',
        fg: '#FFFFFF',
        bg: TOKEN_PRIMARY_ACCENT_FILL,
      },
      { name: 'Range slider thumb (#F1F2F4 on #252A36)', fg: TOKEN_TEXT_PRIMARY, bg: '#252A36' },
    ];

    for (const pair of uiIndicatorPairs) {
      const ratio = wcagContrastRatio(pair.fg, pair.bg);
      expect(
        ratio,
        `${pair.name}: ${pair.fg} on ${pair.bg} measured ${ratio.toFixed(2)}:1 (< 3.0:1)`,
      ).toBeGreaterThanOrEqual(3.0);
    }
  });
});
