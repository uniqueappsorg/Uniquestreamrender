require('esbuild').buildSync({
  entryPoints: ['../admin/app.jsx'],
  nodePaths: [require('node:path').join(__dirname, 'node_modules')],
  bundle: true,
  minify: true,
  outfile: '../admin/app.js',
});
