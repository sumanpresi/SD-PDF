// Tailwind settings for SD-PDF. The styles are built ahead of time into /styles/app.css
// (run: npx tailwindcss@3.4.17 -c tailwind.config.js -i styles/tailwind.src.css -o styles/app.css --minify)
// instead of being generated in the browser on every launch.
module.exports = {
  content: ['./index.html', './*.js', '!./tailwind.config.js', '!./sw.js'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        serif: ['Playfair Display', 'Georgia', 'serif'],
        script: ['Caveat', 'cursive']
      },
      colors: {
        acrobat: { 50: '#FFF1F0', 100: '#FFE0DE', 500: '#FA0F00', 600: '#E1251B', 700: '#C4160D' },
        surface: { 50: '#F8F9FA', 100: '#F1F3F5', 200: '#E5E7EB', 800: '#1E2024', 900: '#141518' }
      }
    }
  }
};
