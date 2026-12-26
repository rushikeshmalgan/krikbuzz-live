import type { Metadata } from 'next';
import localFont from 'next/font/local';
import type { ReactNode } from 'react';
import './globals.css';

// Archivo is variable in weight and width: the score uses it expanded and heavy, the interface
// at normal width. The font-stretch range lets CSS `font-stretch` reach the width axis.
const archivo = localFont({
  src: './fonts/archivo-variable.woff2',
  weight: '100 900',
  declarations: [{ prop: 'font-stretch', value: '62% 125%' }],
  variable: '--font-archivo',
});
// Monospaced numbers (overs, rates, the ball strip) keep their width as they change.
const plexMono = localFont({
  src: [
    { path: './fonts/ibm-plex-mono-400.woff2', weight: '400' },
    { path: './fonts/ibm-plex-mono-600.woff2', weight: '600' },
  ],
  variable: '--font-plex-mono',
});

export const metadata: Metadata = {
  title: 'Krikbuzz Live',
  description: 'Real-time cricket match centre',
};

// Resolve the palette before first paint, including when storage is blocked.
const themeScript = `(() => {
  let mode;
  try { mode = localStorage.getItem('krikbuzz.theme'); } catch {}
  if (mode !== 'light' && mode !== 'dark') {
    mode = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.dataset.theme = mode;
})();`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${archivo.variable} ${plexMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
