/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // Slate-based dark "ink" surfaces + teal accent (dark is the default).
        ink: {
          950: "#0b1120",
          900: "#0f172a",
          850: "#131c31",
          800: "#1e293b",
          700: "#334155",
          600: "#475569",
          500: "#64748b",
          400: "#94a3b8",
          300: "#cbd5e1",
        },
        teal: {
          400: "#2dd4bf",
          500: "#14b8a6",
          600: "#0d9488",
          700: "#0f766e",
        },
        // Semantic
        brand: {
          DEFAULT: "#14b8a6",
          soft: "#2dd4bf",
        },
      },
      fontFamily: {
        sans: ["Tajawal", "Cairo", "system-ui", "Segoe UI", "sans-serif"],
      },
      boxShadow: {
        glow: "0 0 0 1px rgba(45,212,191,0.25), 0 8px 30px -12px rgba(20,184,166,0.35)",
      },
    },
  },
  plugins: [],
};
