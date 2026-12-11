import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'SuiProcure — Verified procurement and delivery',
  description: 'Sui-native procurement, delivery evidence and commercial accountability.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <aside aria-label="Environment" style={{padding:'0.5rem 1rem',background:'#e8f3ff',color:'#163451',fontSize:'0.875rem',textAlign:'center'}}>
          Synthetic Sui Testnet demonstration · No real-world identity verification or real-value payments
        </aside>
        {children}
      </body>
    </html>
  );
}
