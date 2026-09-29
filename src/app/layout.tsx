import type { Metadata } from 'next';
import '@/styles/omi.css';

export const metadata: Metadata = {
  title: 'OMI — One Mind Intelligence',
  description: 'Web-first personal AI agent created by Saksham Jha. Completes the task and shows its work.',
  authors: [{ name: 'Saksham Jha' }],
  creator: 'Saksham Jha',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <div className="background" />
        {children}
      </body>
    </html>
  );
}
