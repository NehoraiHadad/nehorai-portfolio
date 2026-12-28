// The landing uses plain CSS. Without this file Vite walks up to the root
// config and fails on @tailwindcss/postcss, which is not installed here.
const config = {
  plugins: {},
};

export default config;
