/** @type {import('tailwindcss').Config} */
export default {
  content: ['./src/renderer/index.html', './src/renderer/src/**/*.{js,ts,jsx,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      // macOS-inspired AMOLED palette. Token names are kept from the previous
      // theme so every page restyles at once: ink = pure black canvas,
      // brass/primary = systemMint (bright, for text on black), accent = deeper
      // mint/teal for filled buttons & selection; ivory/fog/ash = label hierarchy.
      colors: {
        ink: '#000000',
        obsidian: '#0A0A0C',
        sidebarStart: '#131315',
        sidebarEnd: '#0A0A0C',
        slate: '#171719',
        slateRaised: '#1E1E20',
        hairline: 'rgba(255,255,255,0.09)',
        brass: '#3CD1C6',
        accent: '#0B8F84',
        brassDim: 'rgba(60, 209, 198,0.15)',
        ivory: '#F5F5F7',
        fog: '#A1A1A6',
        ash: '#7D7D82',
        gain: '#30D158',
        loss: '#FF453A',
        surface: '#0A0A0C',
        'on-surface': '#F5F5F7',
        'on-surface-variant': '#A1A1A6',
        'on-background': '#F5F5F7',
        background: '#000000',
        primary: '#3CD1C6',
        'primary-container': '#3CD1C6',
        'on-primary': '#FFFFFF',
        'on-primary-container': '#FFFFFF',
        error: '#FF453A',
        'on-error': '#FFFFFF',
        outline: '#7D7D82',
        'outline-variant': 'rgba(255,255,255,0.09)',
      },
      borderRadius: {
        DEFAULT: '6px',
        sm: '4px',
        md: '6px',
        lg: '8px',
        xl: '10px',
        full: '9999px',
      },
      fontFamily: {
        display: ['-apple-system', 'BlinkMacSystemFont', "'SF Pro Display'", "'Helvetica Neue'", 'Arial', 'sans-serif'],
        body: ['-apple-system', 'BlinkMacSystemFont', "'SF Pro Text'", "'Helvetica Neue'", 'Arial', 'sans-serif'],
        mono: ['ui-monospace', "'SF Mono'", 'Menlo', 'Consolas', 'monospace'],
      },
      boxShadow: {
        resting: '0 1px 2px rgba(0,0,0,0.35)',
        hover: '0 4px 16px rgba(0,0,0,0.45)',
        popover: '0 12px 40px rgba(0,0,0,0.55), 0 0 0 0.5px rgba(255,255,255,0.09)',
      },
    },
  },
  plugins: [],
}
