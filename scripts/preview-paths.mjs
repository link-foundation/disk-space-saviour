// Keep the screenshot writer and both release checks on the same file list.
export const previewDirectory = 'docs/screenshots/example-app';
export const fallbackImage = 'example-app.png';
export const previewTiles = [
  { locale: 'en', contextLocale: 'en-US' },
  { locale: 'ru', contextLocale: 'ru-RU' },
].flatMap(({ locale, contextLocale }) =>
  ['light', 'dark'].map((theme) => ({
    locale,
    contextLocale,
    theme,
    filename: `example-app-${locale}-${theme}.png`,
  }))
);

const paths = new Set(
  [fallbackImage, ...previewTiles.map((tile) => tile.filename)].map(
    (file) => `${previewDirectory}/${file}`
  )
);

export function isPreviewPath(file) {
  return paths.has(file);
}
