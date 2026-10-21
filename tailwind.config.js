/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/**/*.{html,tsx,ts,jsx,js}'],
  darkMode: 'class',
  theme: {
    extend: {
      // 补齐代码里用到的非默认透明度刻度：
      // Tailwind v3 默认只有 0/5/10/20/25/30/40/50/60/70/75/80/90/95/100，
      // 缺刻度时 bg-primary/8、text-primary/55 这类修饰符会静默失效（不生成 CSS）
      opacity: {
        8: '0.08',
        12: '0.12',
        15: '0.15',
        35: '0.35',
        45: '0.45',
        55: '0.55',
        85: '0.85'
      },
      colors: {
        /*
         * 语义色（唯一正式出口）：值全部来自 globals.css 的 CSS 变量。
         * 浅色/暗色只改 :root 与 html.dark 里的变量，组件不写 dark: 变体。
         * 新增 UI 一律使用这些类；text-gray-*/bg-white 等由 lint 拦截。
         */
        canvas: 'rgb(var(--app-bg) / <alpha-value>)',
        surface: {
          DEFAULT: 'rgb(var(--app-surface) / <alpha-value>)',
          raised: 'rgb(var(--app-surface-raised) / <alpha-value>)',
          muted: 'rgb(var(--app-surface-muted) / <alpha-value>)'
        },
        fg: {
          DEFAULT: 'rgb(var(--app-fg) / <alpha-value>)',
          muted: 'rgb(var(--app-fg-muted) / <alpha-value>)',
          subtle: 'rgb(var(--app-fg-subtle) / <alpha-value>)'
        },
        line: {
          DEFAULT: 'rgb(var(--app-line) / <alpha-value>)',
          strong: 'rgb(var(--app-line-strong) / <alpha-value>)'
        },
        // 反色浮层：选中文本工具栏、Tooltip、代码块、截屏遮罩——浅色暗色下都保持对比
        inverse: {
          DEFAULT: 'rgb(var(--app-inverse) / <alpha-value>)',
          fg: 'rgb(var(--app-inverse-fg) / <alpha-value>)'
        },
        // 主色：由 CSS 变量驱动（设置 → 主题色，默认太古蓝 #4F6EF7）
        // --primary-rgb 等在 :root / App 里写入
        primary: {
          DEFAULT: 'rgb(var(--primary-rgb) / <alpha-value>)',
          50: 'rgb(var(--primary-rgb) / 0.06)',
          100: 'rgb(var(--primary-rgb) / 0.12)',
          200: 'rgb(var(--primary-rgb) / 0.25)',
          300: 'rgb(var(--primary-300-rgb) / <alpha-value>)',
          400: 'rgb(var(--primary-rgb) / 0.75)',
          500: 'rgb(var(--primary-rgb) / <alpha-value>)',
          600: 'rgb(var(--primary-600-rgb) / <alpha-value>)',
          700: 'rgb(var(--primary-700-rgb) / <alpha-value>)'
        },
        highlight: '#FEF3C7',
        'sentence-hover': '#F3F4F6',
        /*
         * @deprecated 旧暗色实色键，仅为迁移期灰度保留。
         * 新代码禁止使用：暗色已由 canvas/surface/fg/line 的变量覆盖自动生效。
         * 迁移完成后（全库无引用）连同 lint 规则一起删除。
         */
        'dark-bg': '#1C1F28',
        'dark-surface': '#262A35',
        'dark-raised': '#2F3442',
        'dark-border': '#3E4556',
        'dark-muted': '#2A2F3C'
      },
      fontFamily: {
        sans: [
          '"Segoe UI"',
          '"PingFang SC"',
          '"Microsoft YaHei UI"',
          '"Microsoft YaHei"',
          'system-ui',
          'sans-serif'
        ]
      },
      boxShadow: {
        soft: '0 1px 2px rgba(15, 23, 42, 0.04), 0 4px 12px rgba(15, 23, 42, 0.04)',
        card: '0 1px 3px rgba(15, 23, 42, 0.06), 0 8px 24px rgba(15, 23, 42, 0.06)',
        glow: '0 0 0 1px rgb(var(--primary-rgb) / 0.12), 0 8px 24px rgb(var(--primary-rgb) / 0.18)',
        nav: '1px 0 0 rgba(15, 23, 42, 0.04)'
      },
      borderRadius: {
        xl: '0.875rem',
        '2xl': '1rem'
      },
      keyframes: {
        'capture-pulse': {
          '0%, 100%': { boxShadow: '0 0 0 0 rgb(var(--primary-rgb) / 0.45)' },
          '50%': { boxShadow: '0 0 0 7px rgb(var(--primary-rgb) / 0)' }
        },
        'fade-up': {
          from: { opacity: '0', transform: 'translateY(6px)' },
          to: { opacity: '1', transform: 'translateY(0)' }
        }
      },
      animation: {
        capture: 'capture-pulse 1.4s ease-in-out infinite',
        'fade-up': 'fade-up 0.25s ease-out'
      },
      zIndex: {
        dropdown: '100',
        overlay: '200',
        modal: '300',
        toast: '400',
        osd: '500'
      }
    }
  },
  plugins: []
}
