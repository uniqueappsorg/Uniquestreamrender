const fs = require('node:fs/promises');
const postcss = require('postcss');
const tailwind = require('tailwindcss');
const autoprefixer = require('autoprefixer');
const { transform } = require('esbuild');

async function buildStyles() {
  const from = 'base.css';
  const to = '../admin/styles.css';
  const result = await postcss([
    tailwind({ content: ['../admin/app.jsx', '../admin/Usage.jsx', '../admin/Updates.jsx', '../admin/Resources.jsx', '../admin/index.html'] }),
    autoprefixer(),
  ]).process(await fs.readFile(from, 'utf8'), { from, to });
  for (const warning of result.warnings()) console.warn(warning.toString());
  const css = await transform(result.css, { loader: 'css', minify: true });
  for (const warning of css.warnings) console.warn(warning.text);
  await fs.writeFile(to, css.code);
}

buildStyles().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
