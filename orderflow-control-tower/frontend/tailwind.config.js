/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        'mist': '#F8FAFC',
        'paper': '#FFFFFF',
        'navy': '#0F172A',
        'royal': '#1E3A8A',
        'royal-soft': '#1D4ED8',
        'royal-border': '#2563EB',
        'indigo-brand': '#1D4ED8',
        'indigo-soft': '#EFF6FF',
        'slate-border': '#E2E8F0',
        'slate-muted': '#475569',
        'amber-dot': '#B45309',
        'rose-dot': '#B91C1C',
        'teal-dot': '#0F766E',
        'rose-soft': '#F1F5F9',
        'rose-ink': '#991B1B',
      },
      fontFamily: {
        'display': ['"Plus Jakarta Sans"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        'body': ['"Instrument Sans"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        'mono': ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
    },
  },
  plugins: [],
}
