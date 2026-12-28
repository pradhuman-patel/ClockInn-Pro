/** @type {import('tailwindcss').Config} */
const { zinc } = require('tailwindcss/colors')
module.exports = {
  darkMode: 'class',
  content: [
    './pages/**/*.{js,ts,jsx,tsx,mdx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
    './app/**/*.{js,ts,jsx,tsx,mdx}',
    './lib/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        slate: { ...zinc, 50: '#f6f6f4', 200: '#e5e7eb', 500: '#60636b', 900: '#202124', 950: '#161618' },
        gray: zinc,
        blue: { 500: '#3564cc', 600: '#2455c3', 700: '#1c439c' },
        page: 'rgb(var(--color-page) / <alpha-value>)',
        surface: {
          DEFAULT: 'rgb(var(--color-surface) / <alpha-value>)',
          elevated: 'rgb(var(--color-surface-elevated) / <alpha-value>)',
        },
        border: {
          DEFAULT: 'rgb(var(--color-border) / <alpha-value>)',
          subtle: 'rgb(var(--color-border-subtle) / <alpha-value>)',
        },
        foreground: {
          DEFAULT: 'rgb(var(--color-text) / <alpha-value>)',
          muted: 'rgb(var(--color-text-muted) / <alpha-value>)',
          subtle: 'rgb(var(--color-text-subtle) / <alpha-value>)',
        },
        accent: {
          DEFAULT: 'rgb(var(--color-accent) / <alpha-value>)',
          hover: 'rgb(var(--color-accent-hover) / <alpha-value>)',
        },
        danger: 'rgb(var(--color-danger) / <alpha-value>)',
        success: 'rgb(var(--color-success) / <alpha-value>)',
        warning: 'rgb(var(--color-warning) / <alpha-value>)',
        info: 'rgb(var(--color-info) / <alpha-value>)',
        /* Legacy primary scale — nav dot compatibility */
        primary: {
          50: '#f0f9ff',
          100: '#e0f2fe',
          500: '#0ea5e9',
          600: '#0284c7',
          700: '#0369a1',
        },
      },
      fontSize: {
        '2xs': ['0.6875rem', { lineHeight: '1rem' }],
      },
      borderRadius: {
        control: 'var(--radius-sm)',
        card: 'var(--radius-lg)',
      },
      boxShadow: {
        card: 'var(--shadow-subtle)',
        subtle: 'var(--shadow-subtle)',
        lifted: 'var(--shadow-lifted)',
      },
      transitionDuration: {
        fast: 'var(--motion-fast)',
        ui: 'var(--motion-normal)',
        panel: 'var(--motion-slow)',
      },
    },
  },
  plugins: [],
}
