import './globals.css';
import localFont from 'next/font/local';
import type { Metadata } from 'next';
import { localeInfo } from '@ai-support/shared/locales';
import { requestLocale } from '@/lib/locale-server';
import { LocaleProvider } from '@/lib/localization';
import { loadCatalog } from '@/lib/catalog';

// Inter 4.1 from inter-ui 4.1.1, distributed under /fonts/Inter-OFL.txt.
const inter = localFont({
  src: './fonts/InterVariable.woff2',
  weight: '400 800',
  style: 'normal',
  display: 'swap',
  variable: '--font-inter',
});

export async function generateMetadata(): Promise<Metadata> {
  const messages = await loadCatalog(await requestLocale());
  const title = 'Support AI | AI Customer Support for SaaS and Digital Products';
  const description = 'Scale customer support with answers tailored to each account, right inside your product. Get started free with Support AI.';
  return { title: messages[title] ?? title, description: messages[description] ?? description };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = localeInfo(await requestLocale());
  const messages = await loadCatalog(locale.locale);
  return (
    <html lang={locale.locale} dir={locale.dir} className={inter.variable}>
      <body className="bg-surface-0 text-surface-900 antialiased"><LocaleProvider initial={locale.locale} initialMessages={messages}>{children}</LocaleProvider></body>
    </html>
  );
}
