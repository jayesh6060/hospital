module.exports = {
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        'primary': '#89afff', 'on-primary': '#102144',
        'primary-deep': '#214ed8', 'on-primary-deep': '#FFFFFF',
        'soft-teal': '#c3d6ff', 'on-soft-teal': '#102144',
        'light-aqua': '#ebf1ff', 'on-light-aqua': '#102144',
        'surface': '#f6f8fd', 'on-surface': '#102144',
        'surface-card': '#FFFFFF', 'on-surface-card': '#102144',
        'surface-muted': '#F1F5F9', 'on-surface-muted': '#50607c',
        'text-secondary': '#5e6e89', 'text-muted': '#50607c',
        'border': '#dee5f2', 'border-strong': '#D5DDE5',
        'success': '#006E2D', 'on-success': '#FFFFFF', 'success-container': '#E6F7ED', 'on-success-container': '#005320',
        'error': '#BA1A1A', 'on-error': '#FFFFFF', 'error-container': '#FDECEC', 'on-error-container': '#93000A',
        'warning': '#904D00', 'on-warning': '#FFFFFF', 'warning-container': '#FEF5E7', 'on-warning-container': '#6E3900',
      },
      borderRadius: { 'sm': '4px', 'DEFAULT': '6px', 'md': '8px', 'lg': '10px', 'xl': '12px', 'full': '9999px' },
      fontFamily: { 'display': ['"Inter"', 'sans-serif'], 'headline': ['"Inter"', 'sans-serif'], 'title': ['"Inter"', 'sans-serif'], 'body': ['"Inter"', 'sans-serif'], 'label': ['"Inter"', 'sans-serif'] },
      fontSize: {
        'headline-lg': ['24px', { lineHeight: '32px', letterSpacing: '-0.4px', fontWeight: '600' }],
        'headline-md': ['20px', { lineHeight: '28px', letterSpacing: '-0.25px', fontWeight: '600' }],
        'title-lg': ['16px', { lineHeight: '24px', letterSpacing: '-0.1px', fontWeight: '600' }],
        'title-md': ['14px', { lineHeight: '20px', letterSpacing: '0px', fontWeight: '600' }],
        'body-md': ['14px', { lineHeight: '20px', letterSpacing: '0px', fontWeight: '400' }],
        'body-sm': ['13px', { lineHeight: '18px', letterSpacing: '0px', fontWeight: '400' }],
        'label-lg': ['13px', { lineHeight: '18px', letterSpacing: '0px', fontWeight: '500' }],
        'label-md': ['12px', { lineHeight: '16px', letterSpacing: '0.1px', fontWeight: '500' }],
        'label-sm': ['11px', { lineHeight: '14px', letterSpacing: '0.4px', fontWeight: '600' }],
      },
      transitionDuration: { 'state-change': '120ms', 'surface-enter': '180ms' },
      transitionTimingFunction: { 'state-change': 'ease-out', 'surface-enter': 'cubic-bezier(0.2, 0, 0, 1)' },
    },
  },
};

module.exports.content = ['./public/*.html','./public/js/*.js'];
module.exports.plugins = [require('@tailwindcss/forms'),require('@tailwindcss/container-queries')];
